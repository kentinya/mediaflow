"""Admit exact Files and Run once scopes and reconcile their original requests."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import replace
from datetime import datetime
from uuid import uuid4

from mediaflow.application.media_discovery_walk import (
    join_source_path,
)
from mediaflow.domain.automation import AutomationTaskDefinition
from mediaflow.domain.media_discovery import (
    MAX_DISCOVERY_PRIMARY_SOURCES,
    REASON_SOURCE_ALREADY_OWNED,
    DefinitionRunOnceOrigin,
    DiscoveryAdmissionOutcome,
    DiscoveryBudgets,
    DiscoveryConflict,
    DiscoveryCounters,
    DiscoveryEntryKind,
    DiscoveryError,
    DiscoveryIncompleteReason,
    DiscoveryProgress,
    DiscoveryRefusedEntry,
    DiscoveryScopeEntry,
    DiscoveryStatus,
    DiscoveryUnavailable,
    MediaDiscovery,
    bounded_path,
    canonical_refusals,
    canonical_scope,
    deduplicate_scope,
    discovery_scope_signature,
    owned_source_refusal,
    submitted_scope,
)
from mediaflow.domain.preview_analysis import PreviewAnalysisConflict
from mediaflow.domain.source_evidence import (
    OccurrenceState,
    SourceVersionEvidence,
    canonical_source_path,
    source_fingerprint,
    source_version_evidence,
)
from mediaflow.domain.task_persistence import (
    MANUAL_ORGANIZE_TASK_COMMAND,
    PersistentTask,
    PersistentTaskStatus,
    RunDisplayContext,
)
from mediaflow.domain.task_scheduling import (
    TaskMachineStage,
    TaskQueueFull,
    TaskQueueState,
    TaskSchedulingState,
    TaskTrigger,
)

_REASON_ALREADY_OWNED = REASON_SOURCE_ALREADY_OWNED


_REASON_ADMISSION_NOT_COMMITTED = "admission_not_committed"


def _durable_scope(discovery: MediaDiscovery) -> tuple[DiscoveryScopeEntry, ...]:
    """The exact scope entries this durable work really committed.

    A per-request ``admitted`` list is only a proposal until it is proved to be
    inside the committed scope.  Reading the committed record (the live projection
    the re-read repository returns) is what makes that proof possible without
    re-parsing a response.
    """

    return tuple(discovery.progress.scope_entries)


class MediaDiscoveryAdmissionMixin:
    """Admit exact Files and Run once scopes and reconcile their original requests."""

    def admit(
        self,
        *,
        resource_library_id: str,
        relative_paths: Sequence[str] | None,
        actor: str,
        admission_request_id: str | None = None,
        auto_prepare: bool = False,
    ) -> MediaDiscovery:
        """Validate the whole submitted scope and durably admit one discovery.

        This performs exactly one bounded ``stat`` per submitted path so the
        real entry type (folder vs ordinary file) is backend authority rather
        than a browser claim.  It never recurses, never enumerates a directory
        and never calls a Provider, so admission stays prompt.

        RO-2/AC-16: a refusal of one *selected item* is that item's own bounded
        outcome, never a veto on the rest of the request.  Structural, RBAC,
        root-confinement and budget validation still refuse the whole request
        (a partly invalid or oversized request must never silently become a
        different valid scope), but an explicitly excluded selected file or a
        folder outside the hard traversal bounds is recorded as a durable
        ``refusedEntries`` finding while every genuinely eligible sibling is
        admitted and organized.  When nothing at all is admissible the request
        is refused with the first item's reason instead of admitting empty work.

        ``admission_request_id`` is the caller's own identity for this exact
        request.  The immutable Active pin is resolved *here*, at admission
        time, so a browser that rendered an older pin cannot prove which
        admission its POST became.  A caller-supplied identifier can: it is
        durable, it is echoed back and it lets a lost response reconcile
        against the actual admission instead of a guessed binding.
        """

        actor = self._actor(actor)
        if not isinstance(auto_prepare, bool):
            raise DiscoveryError(
                "the preparation flag is invalid",
                code="invalid_request",
                next_action="refresh the creation workspace and start the preparation again",
            )
        admission_request_id = self._admission_request_id(admission_request_id)
        if not self._valid_scope_id(resource_library_id):
            raise DiscoveryError(
                "folder and mixed-selection discovery requires one enabled ResourceLibrary",
                code="malformed_selection",
                next_action="select one enabled ResourceLibrary and retry",
            )
        if not isinstance(relative_paths, (list, tuple)) or not relative_paths:
            raise DiscoveryError(
                "discovery requires at least one selected folder or file",
                code="selection_empty",
                next_action="select one or more folders or files and retry",
            )
        if len(relative_paths) > self._budgets.max_scope_paths:
            raise DiscoveryError(
                f"discovery accepts at most {self._budgets.max_scope_paths} selected scopes",
                code="selection_over_limit",
                next_action="select a smaller bounded scope and resubmit",
                details={"limit": self._budgets.max_scope_paths},
            )
        # Validate every raw value before deduplication: a partly invalid
        # request must never silently become a different valid scope.
        submitted: list[DiscoveryScopeEntry] = []
        for value in relative_paths:
            path = bounded_path(value, allow_empty=False)
            submitted.append(DiscoveryScopeEntry(path, DiscoveryEntryKind.FILE))
        submitted_paths = tuple(sorted({entry.path for entry in submitted}))
        # A caller-generated request identity proves only this immutable
        # ResourceLibrary selection. Resolve it before consulting the current
        # Active pin or Storage root so a genuine retry can still read back its
        # original admission after configuration changes.
        if admission_request_id is not None:
            requested = self._reconcile_admission_request(
                actor,
                admission_request_id,
                resource_library_id=resource_library_id,
                submitted_paths=submitted_paths,
                auto_prepare=auto_prepare,
            )
            if requested is not None:
                return requested
        snapshot_id, snapshot_digest = self._active_pin()
        runtime = self._load_runtime(snapshot_id, snapshot_digest)
        budgets = (
            replace(
                self._budgets,
                max_primary_sources=runtime.automation_maximum_files_per_run,
                cap_primary_sources=True,
            )
            if auto_prepare
            else self._budgets
        )
        library = self._runtime_library(runtime, resource_library_id)
        storage = self._guarded_storage(runtime, library.storage_id)
        resolved: list[DiscoveryScopeEntry] = []
        refused: list[DiscoveryRefusedEntry] = []
        for entry in submitted:
            outcome = self._resolve_entry_kind(storage, library, entry, automatic=False)
            if isinstance(outcome, DiscoveryRefusedEntry):
                refused.append(outcome)
                continue
            resolved.append(outcome)
        if not resolved:
            # Nothing in the submitted selection is admissible.  Refusing with
            # the first item's own reason keeps the truthful per-item
            # explanation the operator needs while creating no empty work.
            first = refused[0]
            raise DiscoveryError(
                first.message,
                code=first.code,
                status=409,
                next_action=first.next_action,
                details={
                    "relativePath": first.path,
                    "reason": first.reason,
                    **(
                        {"prunedAncestor": first.pruned_ancestor}
                        if first.pruned_ancestor is not None
                        else {}
                    ),
                },
            )
        deduplicated = deduplicate_scope(tuple(resolved))
        if not deduplicated:
            raise DiscoveryError(
                "the selected scope contains no distinct source",
                code="selection_empty",
                next_action="select one or more folders or files and retry",
            )
        # The persisted scope is *set-canonical*: submitting the same set of
        # exact paths in a different order is the same admitted selection, so
        # the durable record (and therefore the frozen manifest) is identical
        # whichever equivalent request won.  Names are never trimmed.
        deduplicated = canonical_scope(deduplicated)
        # A *directly selected file* can be checked against verified durable
        # source ownership here: its exact Storage path was resolved from live
        # Storage above, so a queued/running/paused/decision-pending organizing
        # work of that same concrete source is refused with the exact existing
        # work reference instead of starting it twice.  A folder is admitted as
        # outer work before traversal, so its discovered sources are checked
        # inside the task itself (no pre-task traversal, no Storage I/O inside a
        # database transaction).
        observed_fingerprints = self._observed_fingerprints(storage, library, deduplicated)
        observed_versions = self._observed_versions(storage, library, deduplicated)
        deduplicated, duplicate_refusals = self._refuse_owned_sources(
            deduplicated,
            library,
            actor=actor,
            storage=storage,
            observed_fingerprints=observed_fingerprints,
            observed_versions=observed_versions,
        )
        if not deduplicated:
            first = duplicate_refusals[0]
            raise DiscoveryError(
                first.message,
                code=first.code,
                status=409,
                next_action=first.next_action,
                details={
                    "relativePath": first.path,
                    "reason": first.reason,
                    **(
                        {"existingWorkId": first.existing_work_id}
                        if first.existing_work_id is not None
                        else {}
                    ),
                },
            )
        refused.extend(duplicate_refusals)
        refused_entries = canonical_refusals(tuple(refused))
        outcome = DiscoveryAdmissionOutcome(
            admission_request_id,
            submitted_scope(tuple(resolved) + tuple(refused)),
            deduplicated,
            (),
            refused_entries,
            self._clock(),
        )
        # An open organizing work of this exact library may already hold part of
        # this selection under a narrower scope.  Converging on that work is the
        # only way the same verified source cannot be organized twice; it still
        # keeps *this* request's own admitted/refused evidence.  A *complete*
        # overlap is not a partial one: the exact admission reconciliation below
        # answers it with the shared work's own evidence.
        overlapping = self._reconcile_library_work(
            actor,
            deduplicated,
            snapshot_id,
            snapshot_digest,
            resource_library_id,
            library.storage_id,
            auto_prepare=auto_prepare,
        )
        if overlapping is not None:
            record, already = overlapping
            return self._accept_onto_existing(
                record,
                replace(
                    outcome,
                    admitted=canonical_scope(
                        tuple(entry for entry in deduplicated if entry.path not in already)
                    ),
                    existing=canonical_scope(
                        tuple(entry for entry in deduplicated if entry.path in already)
                    ),
                ),
                admission_request_id=admission_request_id,
            )
        # Actor/scope/pin-bound admission identity: an identical open
        # ResourceLibrary/Storage binding, the same deduplicated scope and
        # the same immutable Active pin is reconciled to its durable record
        # instead of admitting a second duplicate walk.  A *terminal* record
        # is never reopened by resubmission — deliberate successor work is
        # always a new discovery.
        reconciliation = self._reconcile_admission(
            actor,
            deduplicated,
            snapshot_id,
            snapshot_digest,
            resource_library_id,
            library.storage_id,
            auto_prepare=auto_prepare,
        )
        if reconciliation is not None:
            # This new request identity converged on the already durable open
            # discovery, so it stays readable by its own ID *and* keeps its own
            # resolved selection outcome.  A different request against the same
            # work must never be answered with the first request's evidence
            # (B46.3-02): the admitted scope is shared, the per-request result
            # is not.
            return self._accept_onto_existing(
                reconciliation, outcome, admission_request_id=admission_request_id
            )
        now = self._clock()
        discovery_id = str(uuid4())
        # RO-2: the organizing Task is admitted *here*, before any folder
        # traversal, rule match, Provider call or target calculation exists.  It
        # is a real durable Task with the admitted scope, the immutable
        # configuration pin and execute authority, so the operator's progress,
        # four-type recovery and exact confirmation all belong to it.  Execution
        # still requires the existing exact summary and explicit confirmation.
        organize_task_id = str(uuid4())
        progress = DiscoveryProgress(
            "queued",
            deduplicated,
            DiscoveryCounters(),
            DiscoveryIncompleteReason.NONE,
            (),
            (),
            # An explicitly selected file is observed directly; an explicitly
            # selected folder is walked recursively.  Both are seeded here so
            # the first Worker pass covers the whole admitted scope.
            tuple(entry.path for entry in deduplicated if entry.kind is DiscoveryEntryKind.FILE),
            tuple(
                entry.path for entry in deduplicated if entry.kind is DiscoveryEntryKind.DIRECTORY
            ),
            None,
            None,
            (),
            "queued for bounded discovery by the resident Processing Worker",
            (),
            refused_entries,
            True,
        )
        discovery = MediaDiscovery(
            discovery_id,
            actor,
            library.library_id,
            library.storage_id,
            snapshot_id,
            snapshot_digest,
            DiscoveryStatus.QUEUED,
            1,
            budgets,
            progress,
            now,
            now,
            (),
            None,
            None,
            None,
            None,
            None,
            0,
            False,
            error=None,
            next_observation_at=None,
            admission_request_id=admission_request_id,
            auto_prepare=auto_prepare,
            organize_task_id=organize_task_id,
            storage_scope=self._storage_scope(library, deduplicated),
        )
        organize_task = PersistentTask(
            organize_task_id,
            MANUAL_ORGANIZE_TASK_COMMAND,
            PersistentTaskStatus.PENDING,
            True,
            now,
            now,
            None,
            None,
            0,
            0,
            0,
            None,
            library.root_path,
            budgets.max_primary_sources,
            snapshot_id,
            snapshot_digest,
        )
        reserve_sources = self._reserve_sources_callback(library, observed_versions)
        creator = self._organize_work_boundary()
        scheduling = self._task_admission_state(
            organize_task,
            actor=actor,
            admission_request_id=admission_request_id,
            now=now,
        )
        try:
            created = self._create_work(
                creator,
                discovery,
                organize_task,
                library=library,
                scope=deduplicated,
                reserve_sources=reserve_sources,
                scheduling=scheduling,
                capacity=self._shared_capacity(runtime),
            )
        except TaskQueueFull as full:
            raise DiscoveryError(
                str(full),
                code="capacity_full",
                status=409,
                next_action=(
                    "wait for another organizing Task to finish or wait for a human decision, "
                    "then explicitly submit this selection again"
                ),
            ) from full
        except DiscoveryConflict as conflict:
            # A concurrent admission won the durable identity race.  The two
            # shapes of that race are answered differently, because they mean
            # different things to the operator:
            #
            # * the durable boundary named a *source* it refused (B46.3-04) —
            #   another unfinished organizing work really holds that concrete
            #   Storage path, so this request's honest answer is a per-item
            #   refusal with that work's exact reference.  Eligible siblings are
            #   then admitted as their own durable work (B46.3-02) instead of
            #   being silently acknowledged as part of a scope nobody holds.
            # * the boundary named an equivalent open *admission* — this request
            #   is the same deliberate submission, so it converges on that one
            #   durable record and keeps its own per-item evidence.
            # Anything else is reported rather than guessed away.
            refused_sources = tuple(
                entry
                for entry in (conflict.details or {}).get("refusedSources", ())
                if isinstance(entry, DiscoveryScopeEntry)
            )
            if refused_sources:
                return self._admit_remaining_sources(
                    actor,
                    deduplicated,
                    refused_sources,
                    outcome,
                    library=library,
                    resource_library_id=resource_library_id,
                    snapshot_id=snapshot_id,
                    snapshot_digest=snapshot_digest,
                    auto_prepare=auto_prepare,
                    admission_request_id=admission_request_id,
                    budgets=budgets,
                )
            if admission_request_id is not None:
                requested = self._reconcile_admission_request(
                    actor,
                    admission_request_id,
                    resource_library_id=resource_library_id,
                    submitted_paths=submitted_paths,
                    auto_prepare=auto_prepare,
                )
                if requested is not None:
                    return requested
            winner = self._reconcile_admission(
                actor,
                deduplicated,
                snapshot_id,
                snapshot_digest,
                resource_library_id,
                library.storage_id,
                auto_prepare=auto_prepare,
            )
            if winner is None:
                overlapping = self._reconcile_library_work(
                    actor,
                    deduplicated,
                    snapshot_id,
                    snapshot_digest,
                    resource_library_id,
                    library.storage_id,
                    auto_prepare=auto_prepare,
                )
                if overlapping is not None:
                    record, already = overlapping
                    return self._accept_onto_existing(
                        record,
                        replace(
                            outcome,
                            admitted=canonical_scope(
                                tuple(entry for entry in deduplicated if entry.path not in already)
                            ),
                            existing=canonical_scope(
                                tuple(entry for entry in deduplicated if entry.path in already)
                            ),
                        ),
                        admission_request_id=admission_request_id,
                    )
                raise
            # The winner was admitted by a concurrent equivalent request
            # with its own identity.  This request was accepted onto that
            # same durable record, so its identity must stay readable too;
            # otherwise its lost-response lookup reports a bounded absence
            # for work that was actually accepted (B43.2-R4-2).
            return self._accept_onto_existing(
                winner, outcome, admission_request_id=admission_request_id
            )
        return self._record_outcome(created, outcome)

    def _admit_remaining_sources(
        self,
        actor: str,
        scope: tuple[DiscoveryScopeEntry, ...],
        refused_sources: tuple[DiscoveryScopeEntry, ...],
        outcome: DiscoveryAdmissionOutcome,
        *,
        library,
        resource_library_id: str,
        snapshot_id: str,
        snapshot_digest: str,
        auto_prepare: bool,
        admission_request_id: str | None,
        budgets: DiscoveryBudgets,
    ) -> MediaDiscovery:
        """Admit the siblings one lost source reservation left genuinely free.

        B46.3-02: no successful admission may refer to a file no durable work
        actually holds.  A reservation that failed is therefore never answered
        with a blanket 202: the refused source keeps its own bounded refusal
        (with the reference of the work that really owns it), and the still-free
        siblings are admitted through the ordinary durable boundary as their own
        bounded work.  Nothing is truncated — a remaining set that cannot be
        admitted is reported per item, and an empty remaining set is answered
        with nothing but those refusals.
        """

        refused_keys = {(entry.path, entry.kind.value) for entry in refused_sources}
        remaining = tuple(
            entry for entry in scope if (entry.path, entry.kind.value) not in refused_keys
        )
        refusals: list[DiscoveryRefusedEntry] = list(outcome.refused)
        known = {(item.path, item.kind.value) for item in refusals}
        for entry in refused_sources:
            if (entry.path, entry.kind.value) in known:
                continue
            owned = self._owned_source_work(library, entry)
            if owned is None:
                # The reservation was held at the boundary but is already free
                # again (its work settled in between).  That source is not
                # refused: admit it with its siblings instead of inventing a
                # permanent failure.
                remaining = (*remaining, entry)
                continue
            refusals.append(owned_source_refusal(entry, owned, actor=actor))
            known.add((entry.path, entry.kind.value))
        # B46.3-04: a *same-library* open work that already holds one of these
        # sources is the owner this request converges on, exactly like the
        # pre-commit library reconciliation.  Admitting a second work for the free
        # siblings would leave one library with two overlapping organizing works,
        # which is the duplicate ownership this Task exists to prevent.  The
        # convergence adds the still-free siblings to that work's committed scope
        # and reports its own per-item evidence; a frozen or settled record is never
        # widened and keeps the truthful per-item refusal instead.
        converged = self._converge_owned_sources(
            actor,
            scope,
            refusals,
            remaining,
            outcome,
            library=library,
            resource_library_id=resource_library_id,
            snapshot_id=snapshot_id,
            snapshot_digest=snapshot_digest,
            auto_prepare=auto_prepare,
            admission_request_id=admission_request_id,
        )
        if converged is not None:
            return converged
        if not remaining:
            first = refusals[0]
            raise DiscoveryError(
                first.message,
                code=first.code,
                status=409,
                next_action=first.next_action,
                details={
                    "relativePath": first.path,
                    "reason": first.reason,
                    **(
                        {"existingWorkId": first.existing_work_id}
                        if first.existing_work_id is not None
                        else {}
                    ),
                },
            )
        now = self._clock()
        organize_task_id = str(uuid4())
        discovery_id = str(uuid4())
        progress = DiscoveryProgress(
            "queued",
            remaining,
            DiscoveryCounters(),
            DiscoveryIncompleteReason.NONE,
            (),
            (),
            tuple(entry.path for entry in remaining if entry.kind is DiscoveryEntryKind.FILE),
            tuple(entry.path for entry in remaining if entry.kind is DiscoveryEntryKind.DIRECTORY),
            None,
            None,
            (),
            "queued for bounded discovery by the resident Processing Worker",
            (),
            canonical_refusals(tuple(refusals)),
            True,
        )
        discovery = MediaDiscovery(
            discovery_id,
            actor,
            library.library_id,
            library.storage_id,
            snapshot_id,
            snapshot_digest,
            DiscoveryStatus.QUEUED,
            1,
            budgets,
            progress,
            now,
            now,
            (),
            None,
            None,
            None,
            None,
            None,
            0,
            False,
            error=None,
            next_observation_at=None,
            admission_request_id=admission_request_id,
            auto_prepare=auto_prepare,
            organize_task_id=organize_task_id,
            storage_scope=self._storage_scope(library, remaining),
        )
        organize_task = PersistentTask(
            organize_task_id,
            MANUAL_ORGANIZE_TASK_COMMAND,
            PersistentTaskStatus.PENDING,
            True,
            now,
            now,
            None,
            None,
            0,
            0,
            0,
            None,
            library.root_path,
            budgets.max_primary_sources,
            snapshot_id,
            snapshot_digest,
        )
        boundary = self._organize_work_boundary()
        if not callable(boundary):
            raise DiscoveryUnavailable("durable media discovery storage is unavailable")
        settled_outcome = replace(
            outcome,
            admitted=canonical_scope(remaining),
            refused=canonical_refusals(tuple(refusals)),
        )
        scheduling = self._task_admission_state(
            organize_task,
            actor=actor,
            admission_request_id=admission_request_id,
            now=now,
        )
        try:
            created = self._create_work(
                boundary,
                discovery,
                organize_task,
                library=library,
                scope=remaining,
                scheduling=scheduling,
                capacity=self._shared_capacity(self._active_runtime()),
            )
        except TaskQueueFull as full:
            raise DiscoveryError(
                str(full),
                code="capacity_full",
                status=409,
                next_action=(
                    "wait for another organizing Task to finish or wait for a human decision, "
                    "then explicitly submit this selection again"
                ),
            ) from full
        except DiscoveryConflict as conflict:
            # A second concurrent claim on this remaining set: converge on the
            # durable record the boundary names, or report the bounded refusal.
            refused_here = tuple(
                entry
                for entry in (conflict.details or {}).get("refusedSources", ())
                if isinstance(entry, DiscoveryScopeEntry)
            )
            if refused_here:
                owner = self._owned_source_work(library, refused_here[0])
                raise MediaDiscoveryAdmissionMixin._scope_owned_error(
                    refused_here,
                    refusal=(
                        owned_source_refusal(refused_here[0], owner, actor=actor)
                        if owner is not None
                        else None
                    ),
                ) from conflict
            winner = self._reconcile_admission(
                actor,
                remaining,
                snapshot_id,
                snapshot_digest,
                resource_library_id,
                library.storage_id,
                auto_prepare=auto_prepare,
            )
            if winner is None:
                raise
            return self._accept_onto_existing(
                winner, settled_outcome, admission_request_id=admission_request_id
            )
        self._bind_request(admission_request_id, created)
        return self._record_outcome(created, settled_outcome)

    def _converge_owned_sources(
        self,
        actor: str,
        scope: tuple[DiscoveryScopeEntry, ...],
        refusals: list[DiscoveryRefusedEntry],
        remaining: tuple[DiscoveryScopeEntry, ...],
        outcome: DiscoveryAdmissionOutcome,
        *,
        library,
        resource_library_id: str,
        snapshot_id: str,
        snapshot_digest: str,
        auto_prepare: bool,
        admission_request_id: str | None,
    ) -> MediaDiscovery | None:
        """Converge a partly/fully competed selection onto the work that holds it.

        B46.3-04: when a source of this request is already owned, the honest answer
        may still be the *shared* work rather than a second overlapping work — but
        only when that owner is one open work of this same library/Storage binding
        under this request's immutable pin.  The convergence publishes this
        request's own admitted/existing/refused evidence and never widens a frozen
        or settled manifest, so no reviewed scope changes behind the operator.
        """

        owned_ids = {
            item.existing_work_id
            for item in refusals
            if item.reason == _REASON_ALREADY_OWNED and item.existing_work_kind == "discovery"
        }
        if len(owned_ids) != 1:
            return None
        reader = getattr(self._repository, "get_media_discovery", None)
        if not callable(reader):
            return None
        record = reader(next(iter(owned_ids)))
        if (
            record is None
            or record.terminal
            or record.frozen
            # B46.3-04: a *foreign principal's* open work is never the work this
            # request converges on.  Merging the still-free siblings into it would
            # put this operator's new files inside another operator's Task, and
            # binding this request identity to that record would then answer the
            # submitting principal with a bounded absence while the other principal
            # holds the work.  Matching principal, library/Storage, pin and admission
            # kind is the complete convergence identity; the same library is not a
            # reason to skip it.
            or record.actor != actor
            or record.resource_library_id != resource_library_id
            or record.storage_id != library.storage_id
            or record.snapshot_id != snapshot_id
            or record.snapshot_digest != snapshot_digest
            or record.auto_prepare != auto_prepare
        ):
            return None
        held = {entry.path for entry in _durable_scope(record)}
        existing = canonical_scope(tuple(entry for entry in scope if entry.path in held))
        existing_keys = {(entry.path, entry.kind.value) for entry in existing}
        return self._accept_onto_existing(
            record,
            replace(
                outcome,
                admitted=canonical_scope(remaining),
                existing=existing,
                refused=canonical_refusals(
                    tuple(
                        item
                        for item in refusals
                        if (item.path, item.kind.value) not in existing_keys
                    )
                ),
            ),
            admission_request_id=admission_request_id,
        )

    def _organize_work_boundary(self):
        boundary = getattr(self._repository, "create_files_organize_work", None)
        if not callable(boundary):
            raise DiscoveryUnavailable("the Task scheduling kernel cannot admit an organizing Task")
        return boundary

    def _owned_source_work(self, library, entry: DiscoveryScopeEntry):
        """The unfinished work a durable boundary proves it holds for one source."""

        finder = getattr(self._repository, "find_owned_source_work", None)
        if not callable(finder):
            return None
        return finder(
            storage_id=library.storage_id,
            source_path=entry.path,
            storage_path=canonical_source_path(library.root_path, entry.path),
            resource_library_id=library.library_id,
        )

    @staticmethod
    def _scope_owned_error(
        refused: tuple[DiscoveryScopeEntry, ...],
        *,
        refusal: DiscoveryRefusedEntry | None = None,
    ) -> DiscoveryError:
        first = refused[0]
        # When the owner was already resolved, answer with that exact refusal: a
        # source another principal holds must not be reported as an openable work
        # of this operator's own (B46.3-04).
        resolved = refusal if refusal is not None else owned_source_refusal(first, {})
        return DiscoveryError(
            resolved.message,
            code=resolved.code,
            status=409,
            next_action=resolved.next_action,
            details={
                "relativePath": first.path,
                "reason": resolved.reason,
                **(
                    {"existingWorkId": resolved.existing_work_id}
                    if resolved.existing_work_id is not None
                    else {}
                ),
            },
        )

    def _create_work(
        self,
        creator,
        discovery: MediaDiscovery,
        organize_task,
        *,
        library,
        scope: tuple[DiscoveryScopeEntry, ...],
        reserve_sources=None,
        scheduling: TaskSchedulingState | None = None,
        capacity: int | None = None,
    ) -> MediaDiscovery:
        """Commit the Task-owned discovery through the Task scheduling boundary."""

        options = {"display": self._organize_display(library, scope)}
        if reserve_sources is not None:
            options["reserve_sources"] = reserve_sources
        if scheduling is not None:
            options["scheduling"] = scheduling
            options["capacity"] = capacity
        return creator(discovery, organize_task, **options)

    @staticmethod
    def _storage_scope(
        library, scope: tuple[DiscoveryScopeEntry, ...]
    ) -> tuple[tuple[str, str], ...]:
        """The exact confined Storage-relative path of every admitted entry.

        Recorded at admission so verified source ownership compares the concrete
        file inside its Storage rather than a library-relative string: two valid
        bindings of the same Storage (a nested root and the whole root) then agree
        on one source, and genuinely distinct roots still never collide.  Nothing
        here reads Storage, mutates anything or grants authority.
        """

        return tuple(
            (entry.path, canonical_source_path(library.root_path, entry.path)) for entry in scope
        )

    def _task_admission_state(
        self,
        organize_task: PersistentTask,
        *,
        actor: str,
        admission_request_id: str | None,
        now: datetime,
    ) -> TaskSchedulingState:
        """The Task-owned admission facts committed with one Files discovery.

        Manual Files work is admitted before business readiness.  The exact
        principal/request identity is the kernel's dedupe key, the immutable pin
        is the Task's own pin, and the machine stage starts at discovery.
        Nothing here grants a new execution authority: the Task keeps the same
        explicit ``execute_authorized`` fact the discovery admission already
        recorded.
        """

        return TaskSchedulingState(
            task_id=organize_task.task_id,
            queue_state=TaskQueueState.QUEUED,
            admission_trigger=TaskTrigger.MANUAL,
            admission_principal=actor,
            admission_request_id=admission_request_id,
            created_at=now,
            updated_at=now,
            machine_stage=TaskMachineStage.DISCOVERY,
        )

    def _shared_capacity(self, runtime) -> int:
        value = getattr(runtime, "automation_maximum_active_jobs", 100)
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            return 100
        return value

    def _active_runtime(self):
        snapshot_id, snapshot_digest = self._active_pin()
        return self._load_runtime(snapshot_id, snapshot_digest)

    def _organize_display(
        self, library, scope: tuple[DiscoveryScopeEntry, ...]
    ) -> RunDisplayContext | None:
        """The bounded business identity recorded with one admitted organizing Task.

        Display/search evidence only: the pinned library display name and the
        admitted relative scope.  It grants no authority and is never derived at
        read time from a later Active configuration.
        """

        name = getattr(library, "name", None)
        label = name if isinstance(name, str) and name else None
        paths = [entry.path for entry in scope]
        relative: str | None = None
        if len(paths) == 1 and scope[0].kind is DiscoveryEntryKind.DIRECTORY:
            relative = scope[0].path
        elif paths:
            common = paths[0]
            while common and not all(
                path == common or path.startswith(common.rstrip("/") + "/") for path in paths
            ):
                common = common.rsplit("/", 1)[0] if "/" in common else ""
            relative = common or None
        if label is not None:
            source_scope = f"{label}/{relative}" if relative else label
        else:
            source_scope = relative
        if source_scope is None and label is None:
            return None
        return RunDisplayContext(source_scope=source_scope, labels=(label,) if label else ())

    def _accept_onto_existing(
        self,
        discovery: MediaDiscovery,
        outcome: DiscoveryAdmissionOutcome,
        *,
        admission_request_id: str | None,
    ) -> MediaDiscovery:
        """Keep this request's own identity and its own resolved outcome.

        The shared durable work stays exactly what it was; only this request's answer
        is added.  A terminal record is returned as its honest outcome and never
        re-opened, and an outcome publication that loses a race is settled by
        re-reading the durable record instead of overwriting another writer.
        """

        # A converging request may legitimately carry siblings the open work does
        # not hold yet.  Reporting them as admitted while leaving them out of the
        # discoverable scope would be a lost admission (B46.3-02), so the still-free
        # entries are added to that work's real scope atomically.  A frozen or
        # settled record is never widened; the caller then receives the honest
        # per-item refusal instead.  A failed extension admits nothing, so its
        # entries are reported as non-admitted with their real reason rather than
        # being acknowledged for a scope no durable work holds.
        if outcome.admitted:
            discovery, refused, _unpublished = self._extend_scope(discovery, outcome.admitted)
            admitted, not_admitted = self._split_admitted(
                discovery,
                outcome.admitted,
                refused=refused,
            )
            if not_admitted or refused:
                # B46.3-02: this request may have already resolved *its own*
                # refusals at admission (an explicitly excluded temporary
                # suffix, a configured extension exclusion).  A sibling whose
                # extension lost its write must never overwrite them: the
                # request's complete outcome is the union of the refusals it
                # resolved itself and the ones this convergence discovered, one
                # truthful conclusion per exact ``(path, kind)``.
                outcome = replace(
                    outcome,
                    admitted=canonical_scope(admitted),
                    refused=canonical_refusals(tuple(outcome.refused) + tuple(not_admitted)),
                )
        self._bind_request(admission_request_id, discovery)
        return self._record_outcome(discovery, outcome)

    def _split_admitted(
        self,
        discovery: MediaDiscovery,
        proposed: tuple[DiscoveryScopeEntry, ...],
        *,
        refused: tuple[DiscoveryScopeEntry, ...],
    ) -> tuple[tuple[DiscoveryScopeEntry, ...], tuple[DiscoveryRefusedEntry, ...]]:
        """Split proposed entries into the ones durable work really holds and not.

        An entry is admitted only when its exact ``(path, kind)`` is inside the
        committed durable scope of this work.  A source another unfinished work
        owns keeps that work's exact reference; an extension that never committed
        is reported as an unpublished admission with an explicit next action.  No
        entry becomes ``admitted`` on the strength of a proposed list.
        """

        durable = {(entry.path, entry.kind.value): entry for entry in _durable_scope(discovery)}
        refused_by_key = {(entry.path, entry.kind.value): entry for entry in refused}
        admitted: list[DiscoveryScopeEntry] = []
        not_admitted: list[DiscoveryRefusedEntry] = []
        library = None
        runtime_resolved = False
        for entry in proposed:
            key = (entry.path, entry.kind.value)
            if key in durable:
                # The committed scope really holds this source, so this request's
                # own admission of it is truthful.
                admitted.append(entry)
                continue
            owned = None
            if key in refused_by_key:
                if not runtime_resolved:
                    runtime_resolved = True
                    try:
                        runtime = self._load_runtime(
                            discovery.snapshot_id, discovery.snapshot_digest
                        )
                        library = self._runtime_library(runtime, discovery.resource_library_id)
                    except Exception:  # noqa: BLE001 - the entry keeps its own bounded refusal
                        library = None
                owned = self._owned_source_work(library, entry) if library is not None else None
            if owned is not None:
                not_admitted.append(owned_source_refusal(entry, owned, actor=discovery.actor))
                continue
            # Nothing durable holds this entry: the extension never committed, the
            # boundary refused a source that is free again, or another writer
            # settled the work first.  Either way it is reported as not admitted
            # with its own next action instead of being acknowledged for work
            # nobody holds.
            not_admitted.append(self._unpublished_admission_refusal(entry))
        return tuple(admitted), canonical_refusals(tuple(not_admitted))

    @staticmethod
    def _unpublished_admission_refusal(entry: DiscoveryScopeEntry) -> DiscoveryRefusedEntry:
        """One proposed source whose admission was never proved by durable scope."""

        return DiscoveryRefusedEntry(
            entry.path,
            entry.kind,
            "admission_not_committed",
            _REASON_ADMISSION_NOT_COMMITTED,
            (
                "this source was not added to an organizing work: the admitted scope changed "
                "before it could be committed"
            ),
            "refresh the selection and submit these sources again with the same deliberate intent",
        )

    def _extend_scope(
        self,
        discovery: MediaDiscovery,
        entries: tuple[DiscoveryScopeEntry, ...],
    ) -> tuple[MediaDiscovery, tuple[DiscoveryScopeEntry, ...], bool]:
        """Add still-free siblings to this open work, or report them refused.

        Returns ``(durable work, refused entries, unpublished)``.  ``unpublished``
        is the third truthful outcome B46.3-02 requires: the extension was
        attempted but the durable write could not be performed (an unresolvable
        binding, a missing boundary or a version race), so *none* of the proposed
        entries joined this work.  The caller must then report those entries as
        non-admitted with their real reason instead of acknowledging work no
        durable scope holds.
        """

        extender = getattr(self._repository, "extend_media_discovery_scope", None)
        if not callable(extender):
            return discovery, (), True
        try:
            runtime = self._load_runtime(discovery.snapshot_id, discovery.snapshot_digest)
            library = self._runtime_library(runtime, discovery.resource_library_id)
        except Exception:  # noqa: BLE001 - an unresolvable binding admits nothing
            return discovery, (), True
        canonical = {
            entry.path: canonical_source_path(library.root_path, entry.path) for entry in entries
        }
        try:
            current, refused = extender(
                discovery,
                canonical_scope(entries),
                tuple(canonical.items()),
                expected_version=discovery.version,
            )
        except DiscoveryConflict:
            # Another writer extended or settled this work first, so none of this
            # request's entries are proved to be inside a durable scope.  The
            # durable readback is the honest answer; nothing is guessed, widened
            # or re-played.
            current = self._progress.read(discovery.discovery_id) or discovery
            return current, (), True
        return current, refused, False

    def _record_outcome(
        self, discovery: MediaDiscovery, outcome: DiscoveryAdmissionOutcome
    ) -> MediaDiscovery:
        """Persist one request's resolved outcome beside the shared work."""

        if outcome.request_id is None:
            # Without a caller identity there is no request outcome to associate;
            # the admitted work itself is the complete answer.
            return discovery
        recorder = getattr(self._repository, "record_media_discovery_admission_outcome", None)
        if not callable(recorder):
            return discovery
        try:
            recorder(
                discovery_id=discovery.discovery_id,
                actor=discovery.actor,
                outcome=outcome,
            )
        except DiscoveryConflict:
            # Another writer settled this request identity or the shared row first.
            # The durable readback is the honest answer, never an overwrite of the
            # winning evidence.
            current = self._progress.read(discovery.discovery_id)
            if current is not None:
                return current
            raise
        return discovery

    def _refuse_owned_sources(
        self,
        scope: tuple[DiscoveryScopeEntry, ...],
        library,
        *,
        actor: str | None = None,
        storage=None,
        observed_fingerprints: Mapping[str, str | None] | None = None,
        observed_versions: Mapping[str, SourceVersionEvidence | None] | None = None,
    ) -> tuple[tuple[DiscoveryScopeEntry, ...], list[DiscoveryRefusedEntry]]:
        """Split one selection into still-admissible items and owned refusals.

        Only *directly selected files* are judged here: their exact Storage path was
        resolved from live Storage, so the durable TaskItem identity
        ``(storage_id, ResourceLibrary-root-relative path)`` is verified evidence of
        the same concrete source.  Folders are admitted as outer work and their
        discovered sources are checked inside the task, so no pre-task traversal and
        no Storage I/O inside a database transaction is needed.

        An open *discovery* that already holds this exact path is not a conflict
        here: the library-wide reconciliation converges this request onto that same
        durable work and reports the item as ``existing``.  A real unfinished Task is
        the ownership fact this check exists for.
        """

        finder = getattr(self._repository, "find_owned_source_work", None)
        if not callable(finder):
            return scope, []
        kept: list[DiscoveryScopeEntry] = []
        refusals: list[DiscoveryRefusedEntry] = []
        for entry in scope:
            if entry.kind is not DiscoveryEntryKind.FILE:
                kept.append(entry)
                continue
            # The *observed* fingerprint of this exact selection is part of the
            # identity: a replaced file at the same path is a different concrete
            # source, so it is admitted instead of being refused for the previous
            # occurrence.  Only a metadata stat is used — never a read.
            observed = (
                observed_fingerprints.get(entry.path)
                if observed_fingerprints is not None
                else self._observed_fingerprint(storage, library, entry.path)
            )
            owned = finder(
                storage_id=library.storage_id,
                source_path=entry.path,
                storage_path=canonical_source_path(library.root_path, entry.path),
                resource_library_id=library.library_id,
                source_fingerprint=observed,
                source_version=(
                    observed_versions.get(entry.path) if observed_versions is not None else None
                ),
            )
            if owned is None:
                kept.append(entry)
                continue
            same_library = owned.get("resourceLibraryId") == library.library_id
            same_principal = actor is not None and owned.get("actor") == actor
            if owned.get("kind") == "discovery" and same_library and same_principal:
                # An open admission of *this* principal's work in this library that
                # already holds the exact source is not a conflict: the
                # library-wide reconciliation below converges this request onto that
                # same durable work and reports the item as ``existing``.  Another
                # principal's admission is never merged into (B46.3-04), so it is a
                # real refusal here and its identity is not published.
                kept.append(entry)
                continue
            refusals.append(owned_source_refusal(entry, owned, actor=actor))
        return tuple(kept), refusals

    def _reserve_sources_callback(
        self, library, observed: Mapping[str, SourceVersionEvidence | None]
    ):
        """The per-source reservation the atomic admission re-checks under its lock.

        The observed *comparable content version* is part of the verified identity,
        so a file that was really replaced at the same path since admission is a
        different concrete source and is not reported as a duplicate of the earlier
        occurrence (B46.3-04).  It is deliberately not the ResourceLibrary-scoped
        fingerprint: two valid bindings of one Storage expose one physical file and
        must agree about it.  The callback carries exactly the bounded evidence this
        request observed; the repository performs the ownership read inside its own
        write transaction.
        """

        def reserve(
            storage_id: str,
            source_path: str,
            storage_path: str | None,
            resource_library_id: str,
        ):
            finder = getattr(self._repository, "find_owned_source_work", None)
            if not callable(finder):
                return None
            return finder(
                storage_id=storage_id,
                source_path=source_path,
                storage_path=storage_path,
                resource_library_id=resource_library_id,
                source_version=observed.get(source_path),
            )

        return reserve

    def _observed_fingerprints(
        self, storage, library, scope: tuple[DiscoveryScopeEntry, ...]
    ) -> dict[str, str | None]:
        """One bounded ``stat`` per directly selected file, never a read."""

        return {
            entry.path: self._observed_fingerprint(storage, library, entry.path)
            for entry in scope
            if entry.kind is DiscoveryEntryKind.FILE
        }

    def _observed_versions(
        self, storage, library, scope: tuple[DiscoveryScopeEntry, ...]
    ) -> dict[str, SourceVersionEvidence | None]:
        """The comparable content version of each directly selected file.

        One bounded ``stat`` per file (the same observation the fingerprint uses),
        never a read and never a Provider call.  This is the evidence ownership
        compares: it carries no ResourceLibrary, principal or pin context, so two
        valid bindings of one Storage agree about one physical file.
        """

        versions: dict[str, SourceVersionEvidence | None] = {}
        for entry in scope:
            if entry.kind is not DiscoveryEntryKind.FILE:
                continue
            if storage is None:
                versions[entry.path] = None
                continue
            try:
                observed_entry = storage.stat(join_source_path(library.root_path, entry.path))
            except Exception:  # noqa: BLE001 - an unprovable version is not a refusal
                versions[entry.path] = None
                continue
            versions[entry.path] = source_version_evidence(observed_entry)
        return versions

    def _observed_fingerprint(self, storage, library, relative: str) -> str | None:
        """The verified fingerprint of one selected source, or ``None``.

        A bounded ``stat`` only: no read, no Provider, no traversal.  ``None``
        means the identity could not be proven from this observation, in which
        case ownership falls back to path identity — the conservative answer.
        """

        if storage is None:
            return None
        try:
            entry = storage.stat(join_source_path(library.root_path, relative))
        except Exception:  # noqa: BLE001 - an unprovable identity is not a refusal
            return None
        observed = source_fingerprint(library.storage_id, library.library_id, entry)
        if observed.state is not OccurrenceState.VERIFIED:
            return None
        return observed.value

    @staticmethod
    def _refusal_for_owned_source(
        entry: DiscoveryScopeEntry, owned: Mapping[str, object], *, actor: str | None = None
    ) -> DiscoveryRefusedEntry:
        """The bounded refusal of one source an unfinished work already owns."""

        return owned_source_refusal(entry, owned, actor=actor)

    def _reconcile_library_work(
        self,
        actor: str,
        scope: tuple[DiscoveryScopeEntry, ...],
        snapshot_id: str,
        snapshot_digest: str,
        resource_library_id: str,
        storage_id: str,
        *,
        auto_prepare: bool = False,
    ) -> tuple[MediaDiscovery, frozenset[str]] | None:
        """One already durable open work of this library that holds part of this scope.

        A selection is not only identical or unrelated: a second request can resubmit
        one file of a wider folder walk, or add a sibling to a file that is already
        queued.  Both requests are the *same* organizing work for the overlapping
        source, so admitting a second walk would let one verified concrete source be
        executed twice.

        The returned set names this library's exact already-admitted paths, so the
        caller can report which items of *this* request already have work and which
        are newly admitted to it.  The match is bound to the principal, the exact
        library/Storage binding, the immutable pin and the admission kind, so a
        different library, a different pin or a definition Run once is never
        reused for an ordinary Files selection.

        A *complete* overlap is not reported here: that is an exact admission
        reconciliation, which the exact-scope path answers with the shared work's own
        evidence.  Nothing here traverses Storage or resolves a folder.
        """

        finder = getattr(self._repository, "find_open_media_discovery", None)
        if callable(finder):
            candidates: tuple[MediaDiscovery, ...] = ()
            for path in scope:
                found = finder(
                    actor=actor,
                    resource_library_id=resource_library_id,
                    storage_id=storage_id,
                    snapshot_id=snapshot_id,
                    snapshot_digest=snapshot_digest,
                    scope_signature=discovery_scope_signature((path,)),
                    auto_prepare=auto_prepare,
                )
                if found is not None:
                    candidates = (found,)
                    break
            if not candidates:
                return None
        else:
            lister = getattr(self._repository, "list_media_discoveries", None)
            if not callable(lister):
                return None
            candidates = tuple(
                value
                for value in lister(actor=actor, limit=50)
                if not value.terminal
                and not value.frozen
                and value.auto_prepare == auto_prepare
                and value.definition_origin is None
                and value.resource_library_id == resource_library_id
                and value.storage_id == storage_id
                and value.snapshot_id == snapshot_id
                and value.snapshot_digest == snapshot_digest
            )
        wanted = {entry.path for entry in scope}
        existing: set[str] = set()
        winner: MediaDiscovery | None = None
        for candidate in candidates:
            shared = wanted & {entry.path for entry in candidate.progress.scope_entries}
            if not shared:
                continue
            existing |= shared
            if winner is None:
                winner = candidate
        if winner is None or not existing or existing == wanted:
            return None
        return winner, frozenset(existing)

    def admit_definition_run_once(
        self,
        *,
        definition_id: str,
        actor: str,
        admission_request_id: str | None = None,
        expected_definition_fingerprint: str | None = None,
        expected_revision_id: str | None = None,
        expected_revision_version: int | None = None,
        expected_revision_digest: str | None = None,
    ) -> MediaDiscovery:
        """Admit one definition-bound Run once without a file picker.

        The saved published definition already identifies its ResourceLibrary and
        source sub-scope, so the backend derives the complete admitted scope from
        that definition instead of a browser selection.  The immutable Active pin
        is resolved *here*, so a stale rendered definition cannot silently
        re-pin today's Active.

        The whole scope is the ResourceLibrary root or the definition's safe
        relative sub-scope; the manifest bound is the smaller of the definition
        item ceiling and the existing manual primary bound.  A ceiling above
        that bound is a *legal* definition: the effective bound is applied to
        the actual manifest, so a scope holding fewer eligible sources than the
        bound is discovered and frozen completely.  Only a walk that actually
        reaches the bound without proving exhaustion is refused, because a
        first-N prefix is never a complete manifest.

        The caller may also submit the exact published definition/configuration
        it observed.  That is a *fence*, not a hint: a changed definition
        fingerprint or a repinned Active revision refuses the new admission
        instead of silently binding today's Active to a stale operator intent.
        A reconciled original request is unaffected by a later publication,
        because it reads back the admission it actually created.
        """

        actor = self._actor(actor)
        admission_request_id = self._admission_request_id(admission_request_id)
        if not isinstance(definition_id, str) or not definition_id.strip():
            raise DiscoveryError(
                "Run once requires one published Automation definition",
                code="malformed_selection",
                next_action="open an existing published definition and choose Run once",
            )
        expected_fingerprint = self._expected_fingerprint(expected_definition_fingerprint)
        expected_revision = self._expected_revision(
            expected_revision_id,
            expected_revision_version,
            expected_revision_digest,
        )
        if admission_request_id is not None:
            requested = self._reconcile_admission_request(
                actor,
                admission_request_id,
                resource_library_id=None,
                submitted_paths=None,
                definition_id=definition_id,
            )
            if requested is not None:
                # The request identity proves the *original* admission.  A
                # repeated call that submits a different binding is not a
                # reconciliation but a changed intent reusing another request's
                # identity, so it refuses instead of silently returning the
                # original (which would misreport what the caller asked for).
                self._assert_reconciliation_binding(
                    requested,
                    expected_fingerprint=expected_fingerprint,
                    expected_revision=expected_revision,
                    definition_id=definition_id,
                )
                return requested
        snapshot_id, snapshot_digest = self._active_pin()
        if expected_revision is not None:
            self._assert_expected_revision(snapshot_id, snapshot_digest, expected_revision)
        runtime = self._load_runtime(snapshot_id, snapshot_digest)
        definition = self._runtime_definition(runtime, definition_id)
        if not definition.mode.is_runnable:
            raise DiscoveryError(
                "this definition records a removed Automation mode and cannot be run once",
                code="unsupported_definition_mode",
                status=409,
                next_action=(
                    "remove or correct the unsupported definition configuration; recorded "
                    "history and completed outcomes are preserved"
                ),
            )
        if expected_fingerprint is not None and definition.definition_fingerprint != (
            expected_fingerprint
        ):
            raise DiscoveryError(
                "the published definition changed since this Run once was observed, so the "
                "stale request was not admitted",
                code="definition_stale",
                status=409,
                next_action=(
                    "reload the definition, review its current scope and bounds, then start "
                    "Run once again"
                ),
                details={"definitionChanged": True},
            )
        bound = min(definition.item_limit, MAX_DISCOVERY_PRIMARY_SOURCES)
        library = self._runtime_library(runtime, definition.resource_library_id)
        storage = self._guarded_storage(runtime, library.storage_id)
        scope_entry = DiscoveryScopeEntry(
            definition.source_scope or "", DiscoveryEntryKind.DIRECTORY
        )
        resolved = self._resolve_entry_kind(storage, library, scope_entry)
        if isinstance(resolved, DiscoveryRefusedEntry):
            # A definition-bound Run once keeps the unchanged automatic policy,
            # so a scope the pinned configuration excludes is a request-level
            # refusal with its exact bounded reason (never a silently empty run).
            raise DiscoveryError(
                resolved.message,
                code=resolved.code,
                status=409,
                next_action=resolved.next_action,
                details={"relativePath": resolved.path, "reason": resolved.reason},
            )
        deduplicated = canonical_scope((resolved,))
        origin = DefinitionRunOnceOrigin(
            definition.definition_id,
            definition.name,
            definition.definition_fingerprint,
            snapshot_id,
            self._runtime_snapshot_version(runtime, snapshot_id),
            snapshot_digest,
            library.library_id,
            definition.source_scope,
            definition.item_limit,
            bound,
            definition.mode.value,
            admission_request_id,
        )
        reconciliation = self._reconcile_definition_admission(
            actor,
            definition.definition_id,
            definition.definition_fingerprint,
            snapshot_id,
            snapshot_digest,
        )
        if reconciliation is not None:
            # This new request identity converged on the already durable open
            # Run once, so it stays readable by its own ID for reconciliation.
            self._bind_request(admission_request_id, reconciliation)
            return reconciliation
        now = self._clock()
        progress = DiscoveryProgress(
            "queued",
            deduplicated,
            DiscoveryCounters(),
            DiscoveryIncompleteReason.NONE,
            (),
            (),
            (),
            tuple(entry.path for entry in deduplicated),
            None,
            None,
            (),
            "queued for bounded Run-once discovery by the resident Processing Worker",
        )
        discovery = MediaDiscovery(
            str(uuid4()),
            actor,
            library.library_id,
            library.storage_id,
            snapshot_id,
            snapshot_digest,
            DiscoveryStatus.QUEUED,
            1,
            self._definition_budgets(bound),
            progress,
            now,
            now,
            (),
            None,
            None,
            None,
            None,
            None,
            0,
            False,
            error=None,
            next_observation_at=None,
            admission_request_id=admission_request_id,
            definition_origin=origin,
        )
        creator = getattr(self._repository, "create_media_discovery", None)
        if not callable(creator):
            raise DiscoveryUnavailable("durable media discovery storage is unavailable")
        try:
            return creator(discovery)
        except DiscoveryConflict:
            if admission_request_id is not None:
                requested = self._reconcile_admission_request(
                    actor,
                    admission_request_id,
                    resource_library_id=None,
                    submitted_paths=None,
                    definition_id=definition_id,
                )
                if requested is not None:
                    return requested
            winner = self._reconcile_definition_admission(
                actor,
                definition.definition_id,
                definition.definition_fingerprint,
                snapshot_id,
                snapshot_digest,
            )
            if winner is not None:
                # The concurrent equivalent Run once was admitted under its own
                # request identity; this request converged on the same durable
                # run, so its identity is bound too and its own reconciliation
                # read cannot report a bounded absence (B43.2-R4-2).
                self._bind_request(admission_request_id, winner)
                return winner
            raise

    def _definition_budgets(self, primary_bound: int) -> DiscoveryBudgets:
        """The persisted budgets of one definition-bound Run once.

        Only the primary bound differs from the ordinary discovery budgets, and
        it is the exact effective bound so a later read proves what the run was
        allowed to freeze.
        """

        if primary_bound == self._budgets.max_primary_sources:
            return self._budgets
        return replace(self._budgets, max_primary_sources=primary_bound)

    def _assert_reconciliation_binding(
        self,
        requested: MediaDiscovery,
        *,
        expected_fingerprint: str | None,
        expected_revision: tuple[str, int, str] | None,
        definition_id: str,
    ) -> None:
        """Refuse a repeated request identity that submits a *different* binding.

        The request identity is the caller's proof of the admission it actually
        created.  Reusing it with a changed definition fingerprint or a changed
        observed Active revision is a changed intent wearing another request's
        identity, so the honest outcome is a bounded refusal rather than
        returning the original admission as if it matched the new request.
        """

        origin = requested.definition_origin
        if origin is None or origin.definition_id != definition_id:
            raise DiscoveryError(
                "this admission request identity is already bound to a different Run once",
                code="admission_request_conflict",
                status=409,
                next_action=(
                    "keep this request identity for its original Run once, or start a new "
                    "Run once with a new request identity"
                ),
                details={"requestIdReuse": True},
            )
        if (
            expected_fingerprint is not None
            and origin.definition_fingerprint != expected_fingerprint
        ):
            raise DiscoveryError(
                "this admission request identity already proved a different published "
                "definition, so the changed binding was not admitted",
                code="definition_stale",
                status=409,
                next_action=(
                    "start a new Run once with a new request identity for the changed definition"
                ),
                details={"requestIdReuse": True},
            )
        if expected_revision is not None:
            revision_id, _version, revision_digest = expected_revision
            if (
                origin.configuration_revision_id != revision_id
                or origin.configuration_revision_digest != revision_digest
            ):
                raise DiscoveryError(
                    "this admission request identity already proved a different Active "
                    "configuration, so the changed binding was not admitted",
                    code="configuration_stale",
                    status=409,
                    next_action=(
                        "start a new Run once with a new request identity for the current "
                        "Active configuration"
                    ),
                    details={"requestIdReuse": True},
                )

    def _expected_fingerprint(self, value: object) -> str | None:
        """The optional observed definition fingerprint submitted as a fence."""

        if value is None:
            return None
        if (
            not isinstance(value, str)
            or len(value) != 64
            or any(character not in "0123456789abcdef" for character in value)
        ):
            raise DiscoveryError(
                "the observed definition fingerprint is malformed",
                code="malformed_selection",
                next_action="reload the definition and start Run once again",
            )
        return value

    def _expected_revision(
        self,
        revision_id: object,
        revision_version: object,
        revision_digest: object,
    ) -> tuple[str, int, str] | None:
        """The optional observed Active revision submitted as a fence.

        All three parts are required together: a partial binding could not
        prove which published revision the operator observed, so it is refused
        rather than treated as a weaker hint.
        """

        if revision_id is None and revision_version is None and revision_digest is None:
            return None
        if (
            not isinstance(revision_id, str)
            or not revision_id.strip()
            or isinstance(revision_version, bool)
            or not isinstance(revision_version, int)
            or revision_version < 1
            or not isinstance(revision_digest, str)
            or not revision_digest.strip()
        ):
            raise DiscoveryError(
                "the observed Active revision fence is incomplete or malformed",
                code="malformed_selection",
                next_action="reload the definition and start Run once again",
            )
        return revision_id, revision_version, revision_digest

    def _assert_expected_revision(
        self,
        snapshot_id: str,
        snapshot_digest: str,
        expected: tuple[str, int, str],
    ) -> None:
        """Refuse a stale admission whose observed Active is no longer published."""

        revision_id, _version, revision_digest = expected
        if snapshot_id != revision_id or snapshot_digest != revision_digest:
            raise DiscoveryError(
                "the Active configuration changed since this Run once was observed, so the "
                "stale request was not admitted",
                code="configuration_stale",
                status=409,
                next_action=(
                    "reload the definition and the current Active configuration, then start "
                    "Run once again"
                ),
                details={"configurationChanged": True},
            )

    def _runtime_definition(self, runtime, definition_id: str) -> AutomationTaskDefinition:
        matches = tuple(
            value
            for value in getattr(runtime, "automation_task_definitions", ())
            if getattr(value, "definition_id", getattr(value, "id", None)) == definition_id
        )
        if len(matches) != 1:
            raise DiscoveryError(
                "the requested Automation definition is not in the pinned Active configuration",
                code="definition_not_found",
                status=404,
                next_action=(
                    "publish the definition in the current Active configuration, then run once"
                ),
            )
        definition = matches[0]
        if not isinstance(definition, AutomationTaskDefinition):
            try:
                definition = AutomationTaskDefinition.from_document(definition)
            except (TypeError, ValueError) as error:
                raise DiscoveryError(
                    "the pinned Automation definition cannot be consumed safely",
                    code="definition_invalid",
                    status=409,
                    next_action="validate and publish a corrected definition, then run once",
                ) from error
        if not definition.enabled:
            # A *disabled* schedule is explicitly runnable once: only the
            # schedule is off, not the definition.  The check exists so a
            # definition that is not published at all is distinguished from one
            # whose schedule is merely disabled.
            pass
        return definition

    def _runtime_snapshot_version(self, runtime, snapshot_id: str) -> int:
        """The immutable Active revision version of one Run once.

        The normalized runtime carries the version when the resolver supplied
        it; otherwise it is read from the same managed authority that produced
        the pin, so a resident Worker or a harness resolver that only returns
        the runtime never fabricates a version.  A genuinely unprovable version
        still fails closed.
        """

        version = getattr(runtime, "configuration_snapshot_version", None)
        if isinstance(version, int) and not isinstance(version, bool) and version >= 1:
            return version
        service = self._configuration_service
        if service is not None:
            try:
                revision = service.require(snapshot_id)
            except Exception:
                revision = None
            revision_version = getattr(revision, "version", None)
            if (
                isinstance(revision_version, int)
                and not isinstance(revision_version, bool)
                and revision_version >= 1
            ):
                return revision_version
        raise DiscoveryUnavailable(
            "the pinned Active configuration version is unavailable for Run once"
        )

    def _reconcile_definition_admission(
        self,
        actor: str,
        definition_id: str,
        definition_fingerprint: str,
        snapshot_id: str,
        snapshot_digest: str,
    ) -> MediaDiscovery | None:
        """One already durable *open* Run once for this exact definition pin."""

        finder = getattr(self._repository, "find_open_definition_run_once", None)
        if not callable(finder):
            return None
        return finder(
            actor=actor,
            definition_id=definition_id,
            definition_fingerprint=definition_fingerprint,
            snapshot_id=snapshot_id,
            snapshot_digest=snapshot_digest,
        )

    def _bind_request(self, admission_request_id: str | None, discovery: MediaDiscovery) -> None:
        """Keep every accepted request identity durably readable.

        When a request *converges* on already-open work (its equivalent
        admission exists), the request identity is bound to that same durable
        record, so a lost response for this request reconciles to the run it
        actually created instead of a bounded absence that reads as "no work
        exists".  A request that created its own row is already readable
        through the record's own column.

        The binder enforces the complete principal/request invariant
        (B43.2-R5-1): when another writer has already durably claimed this
        identity for different work, the bind refuses and so must this
        admission — the convergence outcome is a bounded, actionable refusal,
        never a second ``accepted`` answer for one request identity.
        """

        if admission_request_id is None:
            return
        binder = getattr(self._repository, "bind_admission_request", None)
        if not callable(binder):
            return
        try:
            binder(
                actor=discovery.actor,
                admission_request_id=admission_request_id,
                kind="media-discovery",
                target_id=discovery.discovery_id,
                created_at=self._clock(),
            )
        except PreviewAnalysisConflict as error:
            raise DiscoveryError(
                "this discovery request identity is already bound to different "
                "durable work, so this admission was not accepted; reconcile the "
                "original request by its ID or start with a new request identity",
                code="admission_request_conflict",
                status=409,
                next_action=(
                    "keep this request ID for its original admission, or start "
                    "this one with a new request ID"
                ),
                details={"requestIdReuse": True},
            ) from error

    def _reconcile_admission_request(
        self,
        actor: str,
        admission_request_id: str,
        *,
        resource_library_id: str | None,
        submitted_paths: tuple[str, ...] | None,
        auto_prepare: bool = False,
        definition_id: str | None = None,
    ) -> MediaDiscovery | None:
        """The durable admission this exact client request identity created.

        This is proof of the *actual* admission rather than of a rendered
        binding, so a retried request reconciles to its own record even when the
        Active pin or Storage root changed while the response was lost.  A
        repository without the durable lookup (an in-memory test double) simply
        has no proof and reports the honest unknown outcome.

        A request identity is bound to exactly one kind of admission: a Files
        folder/mixed selection or a definition-bound Run once.  Reusing it for
        the other kind, another library, another definition or another selection
        is refused rather than guessed away.
        """

        finder = getattr(self._repository, "find_media_discovery_by_request_id", None)
        if not callable(finder):
            return None
        requested = finder(actor=actor, admission_request_id=admission_request_id)
        if requested is None:
            return None
        origin = requested.definition_origin
        if definition_id is not None:
            if origin is None or origin.definition_id != definition_id:
                raise DiscoveryError(
                    "this Run-once request ID is already bound to a different definition",
                    code="admission_request_conflict",
                    status=409,
                    next_action=(
                        "keep this request ID for its original definition, or start this "
                        "Run once with a new request ID"
                    ),
                    details={"requestIdReuse": True},
                )
            return requested
        if origin is not None:
            raise DiscoveryError(
                "this discovery request ID is already bound to a definition Run once",
                code="admission_request_conflict",
                status=409,
                next_action=(
                    "keep this request ID for its original Run once, or start this selection "
                    "with a new request ID"
                ),
                details={"requestIdReuse": True},
            )
        stored_paths = {entry.path for entry in requested.progress.scope_entries}
        # RO-2/AC-16: a refused member of the original request is still part of
        # the selection that identity names.  It never became a source, so it
        # appears in ``refused_entries`` rather than in the admitted scope; a
        # lost-response retry of the same selection must therefore reconcile on
        # the union of both instead of being reported as a different selection.
        stored_paths |= {entry.path for entry in requested.progress.refused_entries}
        # B46.3-02: a request that *converged* on already-open work created no row
        # of its own, so its complete submitted selection lives only in its own
        # durable outcome.  Comparing this request against the shared work's
        # admitted scope would report a genuinely different selection (a refused
        # sibling, an overlapping folder) as request-identity reuse, so the
        # request's own recorded selection is the authority whenever it exists.
        reader = getattr(self._repository, "find_media_discovery_admission_outcome", None)
        recorded = (
            reader(actor=actor, admission_request_id=admission_request_id)
            if callable(reader)
            else None
        )
        if recorded is not None:
            stored_paths = {entry.path for entry in recorded.scope}
        selected_paths = set(submitted_paths or ())
        if recorded is not None:
            # A converged request keeps its own exact selection: no directory
            # subsumption is needed because the outcome already recorded it.
            selected_paths = set(submitted_paths or ())
        # A selected directory canonically subsumes any explicitly selected
        # descendants. Use the old persisted entry kinds for that comparison:
        # the current root may have changed or disappeared, and is not proof of
        # what the original request selected.
        stored_directories = tuple(
            entry.path
            for entry in requested.progress.scope_entries
            if entry.kind is DiscoveryEntryKind.DIRECTORY
        )
        selected_paths = {
            path
            for path in selected_paths
            if not any(
                path != directory and path.startswith(directory.rstrip("/") + "/")
                for directory in stored_directories
            )
        }
        if requested.resource_library_id != resource_library_id or selected_paths != stored_paths:
            raise DiscoveryError(
                "this discovery request ID is already bound to a different "
                "ResourceLibrary selection",
                code="admission_request_conflict",
                status=409,
                next_action=(
                    "keep this request ID for its original selection, or start this selection "
                    "with a new request ID"
                ),
                details={"requestIdReuse": True},
            )
        if requested.auto_prepare != auto_prepare:
            raise DiscoveryError(
                "this discovery request ID is already bound to a different creation mode",
                code="admission_request_conflict",
                status=409,
                next_action=(
                    "keep this request ID for its original creation mode, or start this "
                    "selection with a new request ID"
                ),
                details={"requestIdReuse": True},
            )
        return requested

    def _reconcile_admission(
        self,
        actor: str,
        scope: tuple[DiscoveryScopeEntry, ...],
        snapshot_id: str,
        snapshot_digest: str,
        resource_library_id: str,
        storage_id: str,
        *,
        auto_prepare: bool = False,
        definition_origin: DefinitionRunOnceOrigin | None = None,
    ) -> MediaDiscovery | None:
        """Find one already durable open discovery for this exact admission.

        The match is bound to the actor, the *exact ResourceLibrary binding*
        (library identity plus its pinned Storage/root context), the canonical
        deduplicated scope signature, the admitted configuration pin and the
        definition origin.  A lost admission response therefore reconciles to
        the original durable record instead of admitting a duplicate walk, while
        a different scope, a different principal, a different library/Storage
        binding, a different definition or a repinned Active configuration is
        always a new admission.  Two enabled ResourceLibraries with the same
        relative path can never answer for each other: the relative path alone
        is not the source identity.

        The durable identity the writer stores is the identity read here.
        """

        lister = getattr(self._repository, "list_media_discoveries", None)
        signature = discovery_scope_signature(scope)
        # The durable identity lookup is the authority: an equivalent open
        # admission reconciles even after it left every bounded recent-list
        # window, which a window scan can never guarantee.
        finder = getattr(self._repository, "find_open_media_discovery", None)
        if callable(finder):
            return finder(
                actor=actor,
                resource_library_id=resource_library_id,
                storage_id=storage_id,
                snapshot_id=snapshot_id,
                snapshot_digest=snapshot_digest,
                scope_signature=signature,
                auto_prepare=auto_prepare,
                definition_id=getattr(definition_origin, "definition_id", None),
                definition_fingerprint=getattr(definition_origin, "definition_fingerprint", None),
            )
        if not callable(lister):
            return None
        # A repository without the durable lookup (an in-memory test double)
        # falls back to the bounded recent window with the same exact match.
        for candidate in lister(actor=actor, limit=50):
            if candidate.terminal or candidate.frozen:
                continue
            if candidate.auto_prepare != auto_prepare:
                continue
            if (
                candidate.definition_origin.definition_id
                if candidate.definition_origin is not None
                else None
            ) != getattr(definition_origin, "definition_id", None):
                continue
            if (
                candidate.resource_library_id != resource_library_id
                or candidate.storage_id != storage_id
            ):
                # A different ResourceLibrary (or a different Storage/root
                # binding for the same relative path) is a different source
                # selection, never the same admitted scope.
                continue
            if candidate.snapshot_id != snapshot_id or candidate.snapshot_digest != snapshot_digest:
                continue
            if discovery_scope_signature(candidate.progress.scope_entries) != signature:
                continue
            return candidate
        return None
