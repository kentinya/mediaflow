"""Bounded, durable, metadata-only discovery of a selected ResourceLibrary scope.

This is the Slice 44 RO-6 application boundary.  The Web submits only an enabled
ResourceLibrary identity plus exact ResourceLibrary-relative folder/file paths;
this service resolves the real entry types, the pinned immutable Active
configuration, the Storage adapter, the concrete budgets and every eligible
primary source from live Storage observations.

Safety invariants:

* the whole stage is **metadata only** -- ``stat``/``list_page`` through the
  existing read-only Storage guard; no content read, no hash, no Provider call,
  no per-file catalog lookup and no mutation;
* discovery creates **no execution authority**.  Finalizing only freezes an
  ordinary deduplicated ``ManualSourceIdentity`` list and hands it to the
  existing ``create_from_sources`` admission, which still requires a separate
  exact Preview and an explicitly confirmed execution;
* budgets are persisted with the exact admitted scope and are never reset by
  pause, restart or continue; a limit produces an honest incomplete state and
  never a silently executable first-N prefix.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import replace
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID, uuid4

from mediaflow.application.media_discovery_admission import MediaDiscoveryAdmissionMixin
from mediaflow.application.media_discovery_progress import DiscoveryProgressStore
from mediaflow.application.media_discovery_walk import (
    _REASON_DEPTH,
    _REASON_EXCLUDED_RULE,
    _REASON_NOT_INCLUDED,
    DiscoveryReadOnlyStorage,
    DiscoveryWalk,
    join_source_path,
    source_exclusion_reason,
)
from mediaflow.application.media_discovery_worker import MediaDiscoveryWorkerMixin
from mediaflow.application.scan_filters import (
    ManualEntryVerdict,
    PrunedAncestorReason,
    ScanEntryVerdict,
    classify_entry,
    classify_manual_file_selection,
    directory_may_match,
    excluded_directory,
    pruned_ancestor,
)
from mediaflow.domain.manual_organize import (
    ManualIntentError,
    ManualIntentUnavailable,
    ManualSourceIdentity,
)
from mediaflow.domain.media_discovery import (
    BUDGET_LIMITED_REASONS,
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
    deduplicate_sources,
    discovery_manifest_incomplete,
    discovery_material_refusal,
    owned_source_refusal,
)
from mediaflow.domain.security import ApiPermission
from mediaflow.domain.source_evidence import (
    stored_source_version_evidence,
)
from mediaflow.domain.storage import (
    Storage,
    StorageEntry,
    StorageEntryType,
    StorageError,
)
from mediaflow.domain.task_persistence import (
    MANUAL_ORGANIZE_TASK_COMMAND,
    SETTLED_TASK_FLOW_STATUSES,
    PersistentTask,
    PersistentTaskStatus,
)
from mediaflow.domain.task_scheduling import (
    TaskControl,
    TaskControlRejected,
    TaskMachineStage,
    TaskQueueFull,
    TaskQueueState,
    TaskSchedulingState,
    TaskTrigger,
)

DEFAULT_DISCOVERY_LEASE_SECONDS = 300.0

#: successor's ownership.


class _RemainingScopeProbe(StrEnum):
    """The three truthful outcomes of the bounded pre-admission existence probe.

    Only :attr:`NONE` proves the admitted scope is empty of candidates; it is the
    single state that may answer ``no_remaining_scope`` at admission.
    :attr:`INCOMPLETE` means the probe stopped inside a real budget, safety or
    provider boundary without proving emptiness, so the request is admitted as an
    ordinary durable preparation and the bounded Worker records the real,
    explainable reason instead.
    """

    REMAINING = "remaining"
    NONE = "none"
    INCOMPLETE = "incomplete"


class MediaDiscoveryService(MediaDiscoveryAdmissionMixin, MediaDiscoveryWorkerMixin):
    """Admit, run, control and finalize one bounded selected-scope discovery."""

    def __init__(
        self,
        repository,
        intent_service,
        *,
        configuration_service=None,
        preview_service=None,
        runtime_resolver: Callable[..., object] | None = None,
        configuration: object | None = None,
        storages: Mapping[str, Storage] | None = None,
        storage_factory: Callable[..., Mapping[str, Storage]] | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        monotonic: Callable[[], float] = time.monotonic,
        lease_seconds: float = DEFAULT_DISCOVERY_LEASE_SECONDS,
        budgets: DiscoveryBudgets | None = None,
    ) -> None:
        if (
            isinstance(lease_seconds, bool)
            or not isinstance(lease_seconds, int | float)
            or not 0 < float(lease_seconds) <= 86_400
        ):
            raise ValueError("discovery worker lease must be between 1 second and 1 day")
        self._repository = repository
        self._intent_service = intent_service
        self._preview_service = preview_service
        self._configuration_service = configuration_service or getattr(
            intent_service, "_configuration_service", None
        )
        self._runtime_resolver = runtime_resolver
        self._configuration = configuration
        self._storages = dict(storages or {})
        self._storage_factory = storage_factory
        self._clock = clock
        self._lease_seconds = float(lease_seconds)
        self._budgets = budgets or DiscoveryBudgets()
        self._progress = DiscoveryProgressStore(repository, clock)
        self._walk = DiscoveryWalk(
            repository,
            intent_service,
            self._progress,
            budgets=self._budgets,
            clock=clock,
            monotonic=monotonic,
            begin_preparation_analysis=self._begin_preparation_analysis,
        )

    @property
    def repository(self):
        return self._repository

    @property
    def budgets(self) -> DiscoveryBudgets:
        return self._budgets

    # ------------------------------------------------------------------
    # Readback
    # ------------------------------------------------------------------

    def get(self, discovery_id: str) -> MediaDiscovery:
        discovery = self._progress.read(discovery_id)
        if discovery is None:
            raise DiscoveryError(
                "the requested discovery was not found",
                code="discovery_not_found",
                status=404,
                next_action="reload the Operations task center and start a new bounded discovery",
            )
        return discovery

    def list(self, *, actor: str | None = None, limit: int = 100) -> tuple[MediaDiscovery, ...]:
        lister = getattr(self._repository, "list_media_discoveries", None)
        if not callable(lister):
            return ()
        return tuple(lister(actor=actor, limit=limit))

    def list_files_work(
        self,
        *,
        actor: str,
        resource_library_id: str,
        limit: int = 25,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[MediaDiscovery, ...]:
        """This principal's durable Files organizing work for one library.

        Library-scoped, principal-scoped and cursor-paged over real persisted rows,
        so Files reopens multiple known runs (and their exact context) after a
        reload, a re-login or a service restart without any recent-N window, a
        guessed latest run or a page visit that creates work.
        """

        actor = self._actor(actor)
        if not self._valid_scope_id(resource_library_id):
            raise DiscoveryError(
                "Files organize work requires one enabled ResourceLibrary",
                code="malformed_selection",
                status=400,
                next_action="refresh Files and choose an enabled ResourceLibrary",
            )
        reader = getattr(self._repository, "list_files_organize_work", None)
        if not callable(reader):
            return ()
        return tuple(
            reader(
                actor=actor,
                resource_library_id=resource_library_id,
                limit=limit,
                before=before,
            )
        )

    def find_by_request_id(self, *, actor: str, admission_request_id: str) -> MediaDiscovery | None:
        """The durable admission one exact client request identity created.

        This is the reconciliation read a lost admission response needs: the
        request identity is generated before the POST, so it proves the *actual*
        admission even when the Active pin or Storage root changed while the
        response was in flight.  A proved absence returns ``None`` (an honest
        unknown outcome), never a guessed binding from a recent-list window.
        """

        finder = getattr(self._repository, "find_media_discovery_by_request_id", None)
        if not callable(finder):
            return None
        return finder(actor=self._actor(actor), admission_request_id=admission_request_id)

    def discovery_for_intent(self, intent_id: str) -> MediaDiscovery | None:
        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        if not callable(finder):
            return None
        return finder(intent_id)

    # ------------------------------------------------------------------
    # Cooperative control
    # ------------------------------------------------------------------

    def request_cancel(
        self, discovery_id: str, *, actor: str, expected_version: int
    ) -> MediaDiscovery:
        return self._request_control(discovery_id, actor=actor, expected_version=expected_version)

    def request_analysis(
        self,
        discovery_id: str,
        *,
        actor: str,
        expected_version: int,
        api_token_id: str | None = None,
        additional_token_permissions: tuple[ApiPermission, ...] = (),
    ) -> MediaDiscovery:
        """Re-enter the durable analysis stage after an operator correction.

        A preparation that already linked a read-only plan summary can be
        re-analyzed once the operator has saved a legal correction (for example
        a RecognitionType choice) on its linked intent.  This records one
        versioned request only: the resident Worker re-runs the complete
        production analysis chain under the same pinned configuration and links
        the new exact Preview.  It grants no execution authority and never
        creates a second queue.
        """

        actor = self._actor(actor)
        discovery = self._require_version(discovery_id, expected_version)
        available, code, next_action, pending = self.analysis_availability(discovery)
        if not available and not pending:
            raise DiscoveryError(
                next_action or "this preparation cannot be re-analyzed in its current state",
                code=code or "discovery_not_preparation",
                status=409,
                next_action=next_action or "start a new preparation if the same scope is wanted",
            )
        if pending:
            if self._kernel_task_id(discovery) is not None:
                # A repeated request converges on the analysis already queued:
                # the Worker re-runs the analysis under the same immutable intent.
                return discovery
            return self._adopt_prechange_analysis(discovery, actor=actor)
        return self._enter_analysis(
            discovery,
            actor=actor,
            api_token_id=api_token_id,
            additional_token_permissions=additional_token_permissions,
            message=(
                "the resident Worker is re-running the complete zero-mutation analysis "
                "under the same pinned configuration"
            ),
        )

    def begin_intent_analysis(
        self,
        intent_id: str,
        *,
        actor: str,
        expected_intent_version: int | None = None,
        api_token_id: str | None = None,
    ) -> MediaDiscovery:
        """Enter the durable analysis stage through one intent's own organize run.

        This is the intent-page analysis entry: the request only records one
        versioned durable stage; the resident Processing Worker runs the
        complete zero-mutation production analysis chain and links the exact
        plan.  A slow Provider or a large manifest never blocks the HTTP
        request, and the plan rows, the run link and the claim release always
        travel through the same atomic publication boundary as every other
        analysis.  No execution authority is created here.

        An intent that already has a durable organize run (a Files preparation,
        an explicit discovery, a definition-bound Run once or a recovery
        preparation) re-enters the analysis stage on that same run.  A supported
        intent admitted without one (the single-file Files admission) receives
        its own durable run record pinned to the intent's exact configuration
        snapshot, observed and analyzed by the same Worker boundary — never a
        second queue and never an inline HTTP analysis.
        """

        actor = self._actor(actor)
        intent = self._intent_for_analysis(intent_id)
        if expected_intent_version is not None and intent.version != expected_intent_version:
            raise DiscoveryConflict(
                "the intent changed before the analysis was requested; no analysis started",
                details={"intentId": intent.intent_id, "currentVersion": intent.version},
            )
        discovery = self._find_intent_run(intent_id)
        if discovery is None:
            return self._admit_intent_analysis(intent, actor)
        available, code, next_action, pending = self.analysis_availability(discovery)
        if pending:
            if self._kernel_task_id(discovery) is not None:
                # A repeated or lost-response request converges on the analysis
                # already queued for this exact run and intent.
                return discovery
            # A record admitted before the standalone discovery Worker retired
            # has no Task owner.  The same continuation links it to the current
            # kernel instead of answering with work no Worker can ever claim.
            return self._adopt_prechange_analysis(discovery, actor=actor)
        if not available:
            raise DiscoveryError(
                next_action or "this intent's run cannot start an analysis in its current state",
                code=code or "discovery_not_preparation",
                status=409,
                next_action=next_action or "start a new organize run if the same scope is wanted",
            )
        return self._enter_analysis(
            discovery,
            actor=actor,
            api_token_id=api_token_id,
            additional_token_permissions=(ApiPermission.MANAGE_MANUAL_ORGANIZE,),
            message=(
                "the frozen source list is durable; the resident Worker is running the "
                "complete zero-mutation analysis to build the exact plan"
            ),
        )

    def _find_intent_run(self, intent_id: str) -> MediaDiscovery | None:
        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        if not callable(finder):
            return None
        return finder(intent_id)

    def _intent_for_analysis(self, intent_id: str):
        try:
            return self._intent_service.get(intent_id)
        except ManualIntentUnavailable:
            raise
        except ManualIntentError as error:
            raise DiscoveryError(
                str(error),
                code=getattr(error, "code", None) or "intent_not_found",
                status=int(getattr(error, "status", 404) or 404),
                next_action=getattr(error, "next_action", None)
                or "reload the organize intent and retry",
            ) from error

    def _admit_intent_analysis(self, intent, actor: str) -> MediaDiscovery:
        """Admit one durable analysis Task pinned to an intent without a run.

        The intent's own server-resolved sources are admitted as one organizing
        Task through the same kernel boundary a Files selection uses: the Task
        carries the intent's exact configuration pin, the admitted scope and the
        source reservation, so the resident Task engine claims it and runs the
        complete zero-mutation analysis.  No independent discovery worker and no
        inline HTTP analysis exists for this journey.  A pause or cancel is
        acknowledged at the same safe boundary as every other run, and a lost
        publication race leaves no plan row at all.
        """

        sources = tuple(item.source for item in intent.items)
        if not sources:
            raise DiscoveryError(
                "the organize intent holds no source to analyze",
                code="selection_empty",
                status=409,
                next_action="create a new organize intent from the current Files selection",
            )
        libraries = {(value.resource_library_id, value.storage_id) for value in sources}
        if len(libraries) != 1:
            raise DiscoveryError(
                "the durable analysis requires one enabled ResourceLibrary scope",
                code="malformed_selection",
                status=409,
                next_action=("organize each ResourceLibrary's sources in its own bounded run"),
            )
        resource_library_id, storage_id = libraries.pop()
        runtime = self._pinned_runtime(intent.snapshot_id, intent.snapshot_digest)
        library = self._runtime_library(runtime, resource_library_id)
        if library.storage_id != storage_id:
            raise DiscoveryError(
                "the intent's pinned ResourceLibrary/Storage binding changed",
                code="source_stale",
                status=409,
                next_action="create a new organize intent from the current Files selection",
            )
        now = self._clock()
        scope = tuple(DiscoveryScopeEntry(value.path, DiscoveryEntryKind.FILE) for value in sources)
        organize_task_id = str(uuid4())
        record = MediaDiscovery(
            discovery_id=str(uuid4()),
            actor=actor,
            resource_library_id=library.library_id,
            storage_id=library.storage_id,
            snapshot_id=intent.snapshot_id,
            snapshot_digest=intent.snapshot_digest,
            status=DiscoveryStatus.ANALYZING,
            version=1,
            budgets=DiscoveryBudgets(),
            progress=DiscoveryProgress(
                "analyzing",
                scope,
                DiscoveryCounters(),
                DiscoveryIncompleteReason.NONE,
                message=(
                    "the intent's sources are durable; the resident Worker is running the "
                    "complete zero-mutation analysis to build the exact plan"
                ),
            ),
            created_at=now,
            updated_at=now,
            sources=tuple(value.document() for value in sources),
            intent_id=intent.intent_id,
            frozen_at=now,
            auto_prepare=True,
            organize_task_id=organize_task_id,
            storage_scope=self._storage_scope(library, scope),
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
            self._budgets.max_primary_sources,
            intent.snapshot_id,
            intent.snapshot_digest,
        )
        scheduling = self._task_admission_state(
            organize_task,
            actor=actor,
            admission_request_id=None,
            now=now,
        )
        creator = self._organize_work_boundary()
        # The reservation re-checks, inside the admission transaction, that no
        # other unfinished work already holds one of these exact sources.  The
        # intent's own observed identity is the comparable evidence, so a file
        # really replaced since admission is not reported as another work's.
        reserve_sources = self._intent_source_reservation(sources)
        for _attempt in range(2):
            try:
                return self._create_work(
                    creator,
                    record,
                    organize_task,
                    library=library,
                    scope=scope,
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
                        "wait for another organizing Task to finish or wait for a human "
                        "decision, then explicitly request this analysis again"
                    ),
                ) from full
            except DiscoveryConflict as error:
                # A concurrent request for the same intent may have committed the
                # run first; that accepted work is the honest convergence target
                # of a repeated or lost-response request.
                existing = self._find_intent_run(intent.intent_id)
                if existing is not None:
                    return existing
                refused = tuple(
                    entry
                    for entry in (error.details or {}).get("refusedSources", ())
                    if isinstance(entry, DiscoveryScopeEntry)
                )
                owned = (
                    (refused[0], self._owned_source_work(library, refused[0])) if refused else None
                )
                if owned is None or owned[1] is None:
                    # The conflicting work settled between the reservation read
                    # and this answer, so the same admission is genuinely free
                    # again; one retry proves it instead of reporting a phantom
                    # owner.  A real owner is reported below.
                    continue
                entry, owner = owned
                refusal = owned_source_refusal(entry, owner, actor=actor)
                raise DiscoveryError(
                    refusal.message,
                    code=refusal.code,
                    status=409,
                    next_action=refusal.next_action,
                    details={
                        "relativePath": refusal.path,
                        "reason": refusal.reason,
                        **(
                            {"existingWorkId": refusal.existing_work_id}
                            if refusal.existing_work_id is not None
                            else {}
                        ),
                    },
                ) from error
        raise DiscoveryError(
            "the intent analysis could not be admitted; no analysis was started",
            code="analysis_not_admitted",
            status=409,
            next_action="refresh the intent and request the analysis again",
            details={"intentId": intent.intent_id},
        )

    def _pinned_runtime(self, snapshot_id: str, snapshot_digest: str):
        """The exact pinned runtime of one organizing analysis.

        The discovery service may not carry the pinned runtime authority itself
        (a composed assembly where the exact-analysis service owns it).  The
        preview service is the analysis's own runtime authority, so reuse it
        instead of refusing a legal intent's analysis.
        """

        try:
            return self._load_runtime(snapshot_id, snapshot_digest)
        except DiscoveryError:
            loader = getattr(self._preview_service, "_load_runtime", None)
            if not callable(loader):
                raise
            try:
                return loader(snapshot_id, snapshot_digest)
            except Exception as error:  # noqa: BLE001 - one bounded unavailable reason
                raise DiscoveryUnavailable(
                    "the pinned configuration snapshot is unavailable or unreadable",
                    details={"reason": type(error).__name__},
                ) from error
        except Exception as error:  # noqa: BLE001 - one bounded unavailable reason
            raise DiscoveryUnavailable(
                "the pinned configuration snapshot is unavailable or unreadable",
                details={"reason": type(error).__name__},
            ) from error

    def _intent_source_reservation(self, sources):
        """The per-source reservation of one intent's own admitted identities."""

        observed = {value.path: value for value in sources}

        def reserve(
            storage_id: str,
            source_path: str,
            storage_path: str | None,
            resource_library_id: str,
        ):
            finder = getattr(self._repository, "find_owned_source_work", None)
            if not callable(finder):
                return None
            source = observed.get(source_path)
            return finder(
                storage_id=storage_id,
                source_path=source_path,
                storage_path=storage_path,
                resource_library_id=resource_library_id,
                source_fingerprint=getattr(source, "fingerprint", None),
                source_version=stored_source_version_evidence(
                    getattr(source, "fingerprint_evidence", None)
                ),
            )

        return reserve

    def begin_frozen_analysis(
        self, discovery_id: str, *, actor: str, expected_version: int
    ) -> MediaDiscovery:
        """Enter the durable analysis stage of one frozen manifest.

        The exact fixed plan over the frozen intent is produced by the resident
        Processing Worker through the same zero-mutation production analysis
        chain the preparation journey uses — never inline inside the HTTP
        request.  The request records one versioned durable stage only; a slow
        Provider or a large manifest never blocks it, the operator keeps one
        durable run identity with pause/cancel control, and the resulting plan
        is linked to the same run when the Worker completes.
        """

        self._actor(actor)
        discovery = self._require_version(discovery_id, expected_version)
        if discovery.status is DiscoveryStatus.ANALYZING:
            # A repeated or lost-response request converges on the analysis
            # already queued under the same immutable frozen intent.
            return discovery
        if discovery.status in {DiscoveryStatus.FAILED, DiscoveryStatus.CANCELLED}:
            raise DiscoveryError(
                "a finished run cannot start its analysis again",
                code="discovery_already_finished",
                status=409,
                next_action="start a new Run once if the same scope is still wanted",
                details={"status": discovery.status.value},
            )
        if discovery.cancel_requested:
            raise DiscoveryError(
                "a pending cancellation is acknowledged first",
                code="discovery_control_pending",
                status=409,
                next_action=(
                    "refresh the run until its cancellation is acknowledged, then start the "
                    "analysis again"
                ),
            )
        if not discovery.frozen or discovery.intent_id is None:
            raise DiscoveryError(
                "only a frozen manifest with its linked intent can be analysed",
                code="discovery_not_frozen",
                status=409,
                next_action="finalize the completed bounded walk, then the analysis starts",
            )
        return self._enter_analysis(
            discovery,
            actor=actor,
            message=(
                "the frozen source list is durable; the resident Worker is running the "
                "complete zero-mutation analysis to build the exact plan"
            ),
        )

    def _enter_analysis(
        self,
        discovery: MediaDiscovery,
        *,
        actor: str,
        message: str,
        api_token_id: str | None = None,
        additional_token_permissions: tuple[ApiPermission, ...] = (),
    ) -> MediaDiscovery:
        """Publish one versioned ANALYZING stage for a frozen preparation."""

        now = self._clock()
        updated = replace(
            discovery,
            status=DiscoveryStatus.ANALYZING,
            version=discovery.version + 1,
            # The earlier plan summary is historical once a new analysis is
            # requested: clearing the link keeps the workspace from presenting
            # a superseded plan as the current one.
            preview_id=None,
            updated_at=now,
            error=None,
            progress=replace(
                discovery.progress,
                phase="analyzing",
                message=message,
            ),
        )
        if self._kernel_task_id(discovery) is not None:
            return self._requeue_kernel_discovery(
                discovery,
                updated,
                stage=TaskMachineStage.ANALYSIS,
                api_token_id=api_token_id,
                additional_token_permissions=additional_token_permissions,
            )
        return self._adopt_prechange_analysis(
            discovery,
            updated=updated,
            actor=actor,
            message=message,
        )

    def _adopt_prechange_analysis(
        self,
        discovery: MediaDiscovery,
        *,
        actor: str,
        updated: MediaDiscovery | None = None,
        message: str | None = None,
    ) -> MediaDiscovery:
        """Give a pre-change admitted analysis its current Task owner.

        The retired standalone discovery Worker admitted intent analyses without
        an organizing Task.  That work is still legitimate durable V2 work: its
        intent, discovery, pinned configuration, observed sources and saved
        decisions stay exactly as they were, but there is no current owner to
        claim it.  The continuation therefore commits one kernel Task and its
        scheduling row together with the exact discovery projection the same
        request would have published, so the current engine claims the original
        discovery identity.  A concurrent or repeated continuation converges on
        the Task that won; no second discovery and no second Task is minted.
        """

        if discovery.intent_id is None:
            # Only a frozen intent run can be re-entered from the analysis
            # surface; everything else keeps its ordinary persistence path.
            current = updated or discovery
            return self._progress.persist(current, expected_version=discovery.version)
        runtime = self._pinned_runtime(discovery.snapshot_id, discovery.snapshot_digest)
        library = self._runtime_library(runtime, discovery.resource_library_id)
        if library.storage_id != discovery.storage_id:
            raise DiscoveryError(
                "the intent's pinned ResourceLibrary/Storage binding changed",
                code="source_stale",
                status=409,
                next_action="create a new organize intent from the current Files selection",
            )
        now = self._clock()
        task_id = str(uuid4())
        task = PersistentTask(
            task_id,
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
            discovery.budgets.max_primary_sources,
            discovery.snapshot_id,
            discovery.snapshot_digest,
        )
        scheduling = TaskSchedulingState(
            task_id=task_id,
            queue_state=TaskQueueState.QUEUED,
            admission_trigger=TaskTrigger.MANUAL,
            admission_principal=actor,
            admission_request_id=None,
            created_at=now,
            updated_at=now,
            machine_stage=(
                TaskMachineStage.ANALYSIS
                if discovery.frozen and discovery.intent_id is not None
                else TaskMachineStage.DISCOVERY
            ),
        )
        projection = replace(
            updated or discovery,
            organize_task_id=task_id,
            updated_at=now,
        )
        adopter = getattr(self._repository, "adopt_files_organize_work", None)
        if not callable(adopter):
            raise DiscoveryUnavailable(
                "the Task scheduling kernel cannot adopt this pre-change analysis"
            )
        try:
            return adopter(
                projection,
                task,
                expected_version=discovery.version,
                scheduling=scheduling,
                capacity=self._shared_capacity(runtime),
                display=self._organize_display(library, discovery.progress.scope_entries),
            )
        except TaskQueueFull as full:
            raise DiscoveryError(
                str(full),
                code="capacity_full",
                status=409,
                next_action=(
                    "wait for another organizing Task to finish or wait for a human decision, "
                    "then explicitly request this analysis again"
                ),
            ) from full
        except DiscoveryConflict as conflict:
            current = self._progress.read(discovery.discovery_id)
            if current is not None and self._kernel_task_id(current) is not None:
                if updated is None or current.status is DiscoveryStatus.ANALYZING:
                    # Another continuation of the same run won the link; a
                    # repeat or lost response reads that exact work back.
                    return current
                return self._enter_analysis(
                    current,
                    actor=actor,
                    message=message or current.progress.message,
                )
            raise conflict

    def _kernel_task_id(self, discovery: MediaDiscovery) -> str | None:
        """The Task engine identity of this discovery, when it has one."""

        if discovery.organize_task_id is None:
            return None
        reader = getattr(self._repository, "get_task_scheduling", None)
        if not callable(reader):
            return None
        return (
            discovery.organize_task_id if reader(discovery.organize_task_id) is not None else None
        )

    def _requeue_kernel_discovery(
        self,
        discovery: MediaDiscovery,
        updated: MediaDiscovery,
        *,
        stage: TaskMachineStage,
        api_token_id: str | None,
        additional_token_permissions: tuple[ApiPermission, ...],
    ) -> MediaDiscovery:
        """Atomically re-register the same Task's bounded machine stage."""

        requeue = getattr(self._repository, "requeue_scheduled_analysis", None)
        if not callable(requeue):
            raise DiscoveryUnavailable(
                "the Task scheduling kernel cannot re-register this machine stage"
            )
        runtime = self._pinned_runtime(discovery.snapshot_id, discovery.snapshot_digest)
        try:
            return requeue(
                discovery.organize_task_id,
                updated,
                expected_version=discovery.version,
                capacity=self._shared_capacity(runtime),
                now=self._clock(),
                stage=stage,
                api_token_id=api_token_id,
                additional_token_permissions=additional_token_permissions,
            )
        except TaskQueueFull as full:
            raise DiscoveryError(
                str(full),
                code="capacity_full",
                status=409,
                next_action=(
                    "wait for another organizing Task to finish or wait for a human decision, "
                    "then explicitly request this analysis again"
                ),
            ) from full
        except TaskControlRejected as rejected:
            raise DiscoveryError(
                str(rejected),
                code="analysis_rejected",
                status=409,
                next_action="reload the organizing work and inspect its current state",
            ) from rejected

    def _organize_flow_settled(self, discovery: MediaDiscovery) -> bool:
        """Whether this record's linked organizing Task flow has already ended.

        PATCH-20261109-3: ``completed``/``failed``/``cancelled`` (and the legacy
        ``partial_success``) are one settled fact shared with the repository's
        source-ownership read and the in-transaction admission fence.  A missing
        Task row is not proof of an end nor of a live flow, so it answers
        ``False`` and the ordinary admission fence keeps its own authority; a
        real read failure still raises to the caller instead of being hidden.

        Like ``_kernel_task_id``, this only judges runs the Task scheduling
        kernel actually governs; every current composition admits through it.
        """

        task_id = discovery.organize_task_id
        if not isinstance(task_id, str) or not task_id:
            return False
        reader = getattr(self._repository, "get_task", None)
        if not callable(reader):
            return False
        task = reader(task_id)
        if task is None:
            return False
        return task.status in SETTLED_TASK_FLOW_STATUSES

    def analysis_availability(
        self, discovery: MediaDiscovery
    ) -> tuple[bool, str | None, str | None, bool]:
        """Whether one frozen run may (re-)run its zero-mutation analysis.

        This is the single predicate the API publishes and both the discovery
        ``prepare`` action and the intent-page analysis entry enforce, so an
        advertised action can never disagree with the real admission.  Returns
        ``(available, refusal_code, next_action, pending)``.  ``pending`` marks
        a request that is already queued and simply converges on the same work
        rather than being refused.
        """

        if discovery.intent_id is None:
            return (
                False,
                "discovery_not_frozen",
                "wait for the bounded discovery to finish, then request the analysis",
                False,
            )
        # PATCH-20261109-3: whose flow already ended as a whole may not re-enter
        # its analysis through this record.  The durable Task flow status is the
        # same eligibility fact the repository's source ownership, the execution
        # admission fence and the summary confirmation consume, so the advertised
        # ``prepare`` action and this real admission can never disagree: the
        # ended work keeps its read-only summary, and a new organize for the same
        # files starts from Files instead of resurrecting this record.  A record
        # without a linked Task (or one whose Task row is gone) keeps its
        # ordinary legacy semantics unchanged.
        if self._organize_flow_settled(discovery):
            return (
                False,
                "organize_flow_ended",
                "this organizing flow has already ended; its read-only summary "
                "stays available, so start a fresh organize from Files if these "
                "files still need organizing",
                False,
            )
        # An explicit-Finalize discovery and a single-file intent's own durable
        # run re-enter the same analysis stage as a full preparation: the
        # frozen manifest is the durable source list, so the frozen identity,
        # not the original admission flag, decides whether an analysis may run.
        if discovery.status in {DiscoveryStatus.FAILED, DiscoveryStatus.CANCELLED}:
            return (
                False,
                "discovery_already_finished",
                "start a new preparation if the same scope is still wanted",
                False,
            )
        if discovery.cancel_requested:
            return (
                False,
                "discovery_control_pending",
                "refresh the preparation until its cancellation is acknowledged, then request "
                "the analysis again",
                False,
            )
        if discovery.status is DiscoveryStatus.ANALYZING:
            return (False, None, None, True)
        # A kernel-owned preparation can only re-enter its analysis from the
        # exact human-waiting scheduling boundary that ``requeue_scheduled_analysis``
        # accepts.  While the resident Worker still owns the Task stage (a
        # finalize committed before the analysis publication, for example), the
        # request converges on that already-running work instead of being
        # advertised as an operator action the backend would refuse.
        scheduling = self._analysis_scheduling(discovery)
        if scheduling is not None:
            if scheduling.queue_state is not TaskQueueState.WAITING_HUMAN:
                if scheduling.machine_stage is TaskMachineStage.EXECUTION:
                    return (
                        False,
                        "analysis_not_waiting",
                        "wait for the confirmed subset to finish, then request analysis again",
                        False,
                    )
                if scheduling.queue_state in {
                    TaskQueueState.QUEUED,
                    TaskQueueState.CLAIMED,
                }:
                    return (False, None, None, True)
                return (
                    False,
                    "analysis_not_waiting",
                    "wait for the current Task stage to finish, then read this preparation "
                    "and request the analysis again",
                    False,
                )
            if scheduling.mutation_state is not None:
                return (
                    False,
                    "analysis_mutation_in_flight",
                    "verify this Task's unverified in-flight file effect before any new analysis",
                    False,
                )
            if scheduling.control_request is TaskControl.CANCEL:
                return (
                    False,
                    "analysis_cancel_requested",
                    "a cancellation was accepted for this Task; start a new preparation if "
                    "the scope is still wanted",
                    False,
                )
        return (True, None, None, False)

    def _analysis_scheduling(self, discovery: MediaDiscovery) -> TaskSchedulingState | None:
        """The exact Task scheduling row which accepts this run's re-analysis.

        ``None`` means this is a record without one current kernel owner (a
        legacy or pre-change discovery): its existing adoption path keeps its
        own semantics.  The read is the same row ``_requeue_kernel_analysis``
        later fences against, so the published availability and the real
        admission cannot disagree about the Task's stage.
        """

        task_id = discovery.organize_task_id
        if not isinstance(task_id, str) or not task_id:
            return None
        reader = getattr(self._repository, "get_task_scheduling", None)
        if not callable(reader):
            return None
        return reader(task_id)

    def finalize(self, discovery_id: str, *, actor: str, expected_version: int) -> MediaDiscovery:
        """Freeze the discovered source list under an explicit operator action.

        The operator's own finalize is the deliberate human step that turns a
        completed observation into the immutable reviewed source list.  It
        creates a durable manual intent only; it grants no execution authority
        and mutates nothing.
        """

        actor = self._actor(actor)
        discovery = self._require_version(discovery_id, expected_version)
        if discovery.frozen:
            return discovery
        if discovery.status not in {
            DiscoveryStatus.COMPLETED,
            DiscoveryStatus.PARTIAL_SUCCESS,
        }:
            raise DiscoveryError(
                "only a finished bounded discovery can be finalized",
                code="discovery_not_complete",
                status=409,
                next_action="wait for the resident Worker to finish, then finalize the findings",
                details={"status": discovery.status.value},
            )
        material_refusal = discovery_material_refusal(discovery.progress)
        if material_refusal is not None or (
            discovery.progress.incomplete_reason in BUDGET_LIMITED_REASONS
        ):
            # A budget/safety/cursor/unsafe-entry-limited walk recorded a
            # truncated or unconfined prefix, never a complete scope: freezing
            # it would silently admit a first-N subset as ordinary executable
            # work.  The refusal is durable and monotonic, so an ordinary read
            # failure in another subtree can never re-enable Finalize.  It is
            # reported before the empty-source case because the root cause is
            # the exhausted bound or unsafe entry, not a genuinely empty scope.
            # The honest recovery is a narrowed scope and a new bounded
            # discovery; an ordinary read-failure-only subset is unaffected and
            # keeps its own explicit-review path.
            reason = (material_refusal or discovery.progress.incomplete_reason).value
            raise DiscoveryError(
                "this discovery stopped at a budget or safety limit, so its findings are "
                "an incomplete subset and cannot be frozen",
                code="discovery_budget_limited",
                status=409,
                next_action=(
                    "narrow the selected scope to fit the limit and start a new bounded "
                    "discovery; the recorded findings are not an executable subset"
                ),
                details={"incompleteReason": reason},
            )
        if discovery.definition_origin is not None:
            # A *definition-derived* Run once must prove a complete manifest of
            # the saved definition scope.  An ordinary read failure (an
            # unreadable subtree or an unobservable named file) leaves the
            # recorded sources a partial subset, so freezing it here would
            # advertise a truncated Automation prefix as executable work.  The
            # strict rule lives at this shared authority boundary, so a direct
            # generic finalize of a definition-origin record is refused exactly
            # like the Run-once route.  The accepted standalone Files selection
            # (no definition origin) keeps its explicit-subset review path.
            strict_refusal = discovery_manifest_incomplete(discovery.progress)
            if strict_refusal is not None:
                raise DiscoveryError(
                    "this Run once did not prove a complete manifest of the definition scope, "
                    "so its findings cannot be frozen",
                    code="discovery_incomplete_manifest",
                    status=409,
                    next_action=(
                        "narrow the definition sourceScope or correct the unreadable source, "
                        "publish it, then start a fresh Run once and discover again"
                    ),
                    details={
                        "incompleteReason": strict_refusal.value,
                        "definitionItemLimit": (
                            discovery.definition_origin.definition_item_limit
                            if discovery.definition_origin
                            else None
                        ),
                        "effectivePrimaryLimit": (
                            discovery.definition_origin.effective_primary_limit
                            if discovery.definition_origin
                            else None
                        ),
                    },
                )
        if not discovery.sources:
            raise DiscoveryError(
                "this discovery found no eligible primary source to freeze",
                code="selection_empty",
                status=409,
                next_action="narrow the selected scope or correct the configured filters",
            )
        return self._finalize(discovery, None)

    # ------------------------------------------------------------------
    # Preparation analysis
    # ------------------------------------------------------------------

    def preparation_preview_id(self, discovery_id: str) -> str | None:
        """The exact read-only Preview linked by a completed preparation, if any."""

        discovery = self._progress.read(discovery_id)
        return discovery.preview_id if discovery is not None else None

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    def _active_pin(self) -> tuple[str, str]:
        resolver = getattr(self._intent_service, "_active_snapshot", None)
        if callable(resolver):
            snapshot = resolver()
            return snapshot.snapshot_id, snapshot.digest
        raise DiscoveryUnavailable("the pinned Active configuration is unavailable")

    def _load_runtime(self, snapshot_id: str, snapshot_digest: str):
        if self._runtime_resolver is not None:
            try:
                try:
                    runtime = self._runtime_resolver(snapshot_id, snapshot_digest)
                except TypeError:
                    runtime = self._runtime_resolver()
            except DiscoveryError:
                raise
            except Exception as error:
                raise DiscoveryUnavailable(
                    "the pinned Active configuration snapshot is unavailable or unreadable",
                    details={"reason": type(error).__name__},
                ) from error
        elif self._configuration_service is not None:
            try:
                self._configuration_service.validate_runtime_snapshot(snapshot_id, snapshot_digest)
                revision = self._configuration_service.require(snapshot_id)
                self._configuration_service.verify_integrity(revision)
                from mediaflow.infrastructure.runtime_configuration import (
                    with_managed_snapshot,
                )

                runtime = with_managed_snapshot(
                    self._configuration_service.load_published_runtime(revision.document),
                    snapshot_id=snapshot_id,
                    digest=snapshot_digest,
                )
            except DiscoveryError:
                raise
            except Exception as error:
                raise DiscoveryUnavailable(
                    "the pinned Active configuration snapshot is unavailable or unreadable",
                    details={"reason": type(error).__name__},
                ) from error
        elif self._configuration is not None:
            runtime = self._configuration
        else:
            raise DiscoveryUnavailable("media discovery runtime configuration is unavailable")
        if isinstance(runtime, Mapping) or not hasattr(runtime, "strategy"):
            raise DiscoveryUnavailable("media discovery requires a normalized managed snapshot")
        authority = getattr(runtime, "configuration_authority", "MANAGED")
        if (
            authority != "MANAGED"
            or getattr(runtime, "configuration_snapshot_id", None) != snapshot_id
            or getattr(runtime, "configuration_snapshot_digest", None) != snapshot_digest
        ):
            raise DiscoveryUnavailable(
                "media discovery cannot use a draft, JSON bootstrap, or later Active configuration",
                details={"authority": authority},
            )
        return runtime

    def _runtime_library(self, runtime, resource_library_id: str):
        matches = tuple(
            value
            for value in getattr(runtime, "resource_libraries", ())
            if getattr(value, "library_id", None) == resource_library_id
        )
        if len(matches) != 1 or not getattr(matches[0], "enabled", False):
            raise DiscoveryError(
                "the selected ResourceLibrary is unavailable in the pinned configuration",
                code="resource_library_not_found",
                status=404,
                next_action="refresh Files and choose an enabled ResourceLibrary",
            )
        library = matches[0]
        storage = next(
            (
                item
                for item in getattr(runtime, "storage_definitions", ())
                if getattr(item, "storage_id", None) == library.storage_id
            ),
            None,
        )
        if storage is None or getattr(storage, "enabled", True) is False:
            raise DiscoveryUnavailable(
                "the selected ResourceLibrary Storage is unavailable",
                details={"storageId": library.storage_id},
            )
        return library

    def _guarded_storage(self, runtime, storage_id: str):
        if self._storage_factory is not None:
            try:
                values = self._storage_factory(runtime, {storage_id})
            except TypeError:
                values = self._storage_factory({storage_id})
            result = dict(values)
        elif callable(getattr(runtime, "create_storages", None)):
            result = dict(
                runtime.create_storages(external=self._storages, storage_ids={storage_id})
            )
        else:
            result = dict(self._storages)
        storage = result.get(storage_id)
        if storage is None:
            raise DiscoveryUnavailable(
                "a configured Storage required by this discovery is unavailable",
                details={"storageId": storage_id},
            )
        if getattr(storage, "storage_id", storage_id) != storage_id:
            raise DiscoveryUnavailable("the selected Storage adapter does not match the pin")
        return DiscoveryReadOnlyStorage(storage)

    def _resolve_entry_kind(
        self, storage: Storage, library, entry: DiscoveryScopeEntry, *, automatic: bool = True
    ) -> DiscoveryScopeEntry | DiscoveryRefusedEntry:
        """Resolve one submitted selection to its real kind *or* its own refusal.

        ``automatic`` keeps the pre-amendment semantics for a walk the operator
        did not select by hand: a definition-bound Run once keeps the unchanged
        automatic include/exclude/extension gates, so this Task never weakens
        Scanner or definition-bound filtering.  A deliberate Files selection
        (``automatic=False``) instead
        receives a :class:`DiscoveryRefusedEntry` for an item the pinned policy
        explicitly excludes, so ``admit`` can keep the eligible siblings of the
        same request.

        Structural and technical conditions still raise in both modes: a
        missing source, an unavailable Storage, a symlink and an unsupported
        entry type are request-level facts, never a business decision about one
        item.
        """

        path = join_source_path(library.root_path, entry.path)
        try:
            observed = storage.stat(path)
        except StorageError as error:
            code = getattr(getattr(error, "code", None), "value", "unknown")
            if code == "not_found":
                raise DiscoveryError(
                    "a selected source no longer exists",
                    code="source_missing",
                    status=404,
                    next_action="refresh Files and select the current scope again",
                    details={"relativePath": entry.path},
                ) from error
            raise DiscoveryUnavailable(
                "the selected source Storage is unavailable",
                details={"relativePath": entry.path, "reason": code},
            ) from error
        except (OSError, ValueError, KeyError) as error:
            raise DiscoveryUnavailable(
                "the selected source Storage is unavailable",
                details={"relativePath": entry.path, "reason": type(error).__name__},
            ) from error
        if not isinstance(observed, StorageEntry):
            raise DiscoveryError(
                "the selected source has an unsupported entry type",
                code="source_unsupported",
                status=409,
                next_action="select a folder or an ordinary file inside the ResourceLibrary",
                details={"relativePath": entry.path},
            )
        if observed.entry_type is StorageEntryType.SYMLINK:
            raise DiscoveryError(
                "a symbolic link is never organized",
                code="source_symlink",
                status=409,
                next_action="select the real folder or file inside the ResourceLibrary",
                details={"relativePath": entry.path},
            )
        if observed.entry_type is StorageEntryType.DIRECTORY:
            if automatic:
                self._refuse_automatic_directory(library, entry.path, observed)
                return DiscoveryScopeEntry(entry.path, DiscoveryEntryKind.DIRECTORY)
            refusal = self._directory_refusal(library, entry.path, observed)
            if refusal is not None:
                return refusal
            return DiscoveryScopeEntry(entry.path, DiscoveryEntryKind.DIRECTORY)
        if observed.entry_type is StorageEntryType.FILE:
            if automatic:
                self._refuse_automatic_file(library, entry.path, observed)
                return DiscoveryScopeEntry(entry.path, DiscoveryEntryKind.FILE)
            refusal = self._file_refusal(library, entry.path, observed)
            if refusal is not None:
                return refusal
            return DiscoveryScopeEntry(entry.path, DiscoveryEntryKind.FILE)
        raise DiscoveryError(
            "the selected source has an unsupported entry type",
            code="source_unsupported",
            status=409,
            next_action="select a folder or an ordinary file inside the ResourceLibrary",
            details={"relativePath": entry.path},
        )

    def _refuse_automatic_directory(self, library, relative: str, observed: StorageEntry) -> None:
        """Refuse an *automatically* selected folder under the unchanged policy.

        A definition-bound Run once and a recovery preparation walk a scope the
        operator did not select by hand, so the same include/exclude/depth gates
        a library walk applies still decide whether that scope is a legal entry
        point.  Nothing here changed in Task46.3: the deliberate Files selection
        is the only entrance whose business vetoes were removed.
        """

        pruned = pruned_ancestor(library, relative)
        if pruned is not None:
            ancestor, reason = pruned
            raise DiscoveryError(
                "the selected source is inside a folder the pinned ResourceLibrary policy excludes",
                code=(
                    "source_not_included"
                    if reason is PrunedAncestorReason.NOT_INCLUDED
                    else "source_excluded"
                ),
                status=409,
                next_action=(
                    "select a source the configured policy admits, or update the "
                    "ResourceLibrary policy and publish it"
                ),
                details={
                    "relativePath": relative,
                    "reason": {
                        PrunedAncestorReason.EXCLUDED_RULE: _REASON_EXCLUDED_RULE,
                        PrunedAncestorReason.NOT_INCLUDED: _REASON_NOT_INCLUDED,
                        PrunedAncestorReason.DEPTH: _REASON_DEPTH,
                    }[reason],
                    "prunedAncestor": ancestor,
                },
            )
        if excluded_directory(library, relative, observed):
            raise DiscoveryError(
                "the selected folder is excluded by the pinned ResourceLibrary policy",
                code="source_excluded",
                status=409,
                next_action=(
                    "select a folder that the configured exclude rules do not exclude, or "
                    "update the ResourceLibrary policy and publish it"
                ),
                details={"relativePath": relative, "reason": _REASON_EXCLUDED_RULE},
            )
        if not directory_may_match(library.include_rules, relative):
            raise DiscoveryError(
                "the selected folder cannot contain an included source under the pinned policy",
                code="source_not_included",
                status=409,
                next_action=(
                    "select a folder that satisfies the configured include rules, or update "
                    "the ResourceLibrary policy and publish it"
                ),
                details={"relativePath": relative, "reason": _REASON_NOT_INCLUDED},
            )
        if not self._within_configured_depth(library, relative, DiscoveryEntryKind.DIRECTORY):
            raise DiscoveryError(
                "the selected folder is deeper than the configured ResourceLibrary depth",
                code="source_excluded",
                status=409,
                next_action=(
                    "select a shallower folder, or raise the configured depth and publish it"
                ),
                details={"relativePath": relative, "reason": _REASON_DEPTH},
            )

    def _refuse_automatic_file(self, library, relative: str, observed: StorageEntry) -> None:
        """Refuse an *automatically* selected file under the unchanged policy."""

        pruned = pruned_ancestor(library, relative)
        if pruned is not None:
            ancestor, reason = pruned
            raise DiscoveryError(
                "the selected source is inside a folder the pinned ResourceLibrary policy excludes",
                code=(
                    "source_not_included"
                    if reason is PrunedAncestorReason.NOT_INCLUDED
                    else "source_excluded"
                ),
                status=409,
                next_action=(
                    "select a source the configured policy admits, or update the "
                    "ResourceLibrary policy and publish it"
                ),
                details={
                    "relativePath": relative,
                    "reason": {
                        PrunedAncestorReason.EXCLUDED_RULE: _REASON_EXCLUDED_RULE,
                        PrunedAncestorReason.NOT_INCLUDED: _REASON_NOT_INCLUDED,
                        PrunedAncestorReason.DEPTH: _REASON_DEPTH,
                    }[reason],
                    "prunedAncestor": ancestor,
                },
            )
        verdict = classify_entry(library, relative, observed)
        if verdict is not ScanEntryVerdict.CANDIDATE:
            raise DiscoveryError(
                "the selected file is excluded by the pinned ResourceLibrary policy",
                code=(
                    "source_not_included"
                    if verdict is ScanEntryVerdict.NOT_INCLUDED
                    else "source_excluded"
                ),
                status=409,
                next_action=(
                    "select a file the configured policy admits, or update the "
                    "ResourceLibrary policy and publish it"
                ),
                details={
                    "relativePath": relative,
                    "reason": source_exclusion_reason(verdict, observed),
                },
            )
        if not self._within_configured_depth(library, relative, DiscoveryEntryKind.FILE):
            raise DiscoveryError(
                "the selected file is deeper than the configured ResourceLibrary depth",
                code="source_excluded",
                status=409,
                next_action=(
                    "select a file inside the configured depth, or raise the configured depth "
                    "and publish it"
                ),
                details={"relativePath": relative, "reason": _REASON_DEPTH},
            )

    def _directory_refusal(
        self, library, relative: str, observed: StorageEntry
    ) -> DiscoveryRefusedEntry | None:
        """The bounded per-item refusal of one deliberately selected folder.

        RO-2 keeps only the hard, non-negotiable bounds for a deliberate folder
        expansion: the configured *depth* (a walk could never reach it) and the
        root-relative reachability of the selection itself.  The automatic
        include/exclude/match rules still shape every Scanner/definition-bound
        walk, but they are no longer an extra veto on the tree the operator
        deliberately selected — the configured primary-media extension set
        applied inside the walk is what keeps pictures, subtitles and NFO from
        becoming independent primaries.
        """

        ancestor = pruned_ancestor(library, relative)
        if ancestor is not None and ancestor[1] is PrunedAncestorReason.DEPTH:
            return DiscoveryRefusedEntry(
                relative,
                DiscoveryEntryKind.DIRECTORY,
                "source_excluded",
                _REASON_DEPTH,
                "the selected folder is deeper than the configured ResourceLibrary depth",
                "select a shallower folder, or raise the configured depth and publish it",
                ancestor[0],
            )
        if not self._within_configured_depth(library, relative, DiscoveryEntryKind.DIRECTORY):
            return DiscoveryRefusedEntry(
                relative,
                DiscoveryEntryKind.DIRECTORY,
                "source_excluded",
                _REASON_DEPTH,
                "the selected folder is deeper than the configured ResourceLibrary depth",
                "select a shallower folder, or raise the configured depth and publish it",
            )
        return None

    def _file_refusal(
        self, library, relative: str, observed: StorageEntry
    ) -> DiscoveryRefusedEntry | None:
        """The bounded per-item refusal of one deliberately selected file.

        A direct Files selection is the operator's own inclusion decision, so
        only an exclusion the operator configured *for that exact entry* (a
        temporary/download suffix or a configured extension exclusion) and the
        configured depth can refuse it.  An unlisted suffix, an include-rule
        miss and a non-extension exclude/match rule keep their unchanged
        meaning for folder expansion without becoming additional manual vetoes.
        """

        ancestor = pruned_ancestor(library, relative)
        if ancestor is not None and ancestor[1] is PrunedAncestorReason.DEPTH:
            return DiscoveryRefusedEntry(
                relative,
                DiscoveryEntryKind.FILE,
                "source_excluded",
                _REASON_DEPTH,
                "the selected file is deeper than the configured ResourceLibrary depth",
                "select a file inside the configured depth, or raise the configured depth "
                "and publish it",
                ancestor[0],
            )
        verdict = classify_manual_file_selection(library, relative, observed)
        if verdict is not ManualEntryVerdict.ADMITTED:
            reason = source_exclusion_reason(verdict, observed)
            return DiscoveryRefusedEntry(
                relative,
                DiscoveryEntryKind.FILE,
                "source_excluded",
                reason,
                "the selected file is explicitly excluded by the pinned ResourceLibrary policy",
                (
                    "select a file that is not a temporary download and not explicitly "
                    "excluded by an extension rule, or wait until the download has "
                    "finished and select it again"
                ),
            )
        if not self._within_configured_depth(library, relative, DiscoveryEntryKind.FILE):
            return DiscoveryRefusedEntry(
                relative,
                DiscoveryEntryKind.FILE,
                "source_excluded",
                _REASON_DEPTH,
                "the selected file is deeper than the configured ResourceLibrary depth",
                "select a file inside the configured depth, or raise the configured depth "
                "and publish it",
            )
        return None

    @staticmethod
    def _within_configured_depth(library, relative: str, kind: DiscoveryEntryKind) -> bool:
        """Whether a *directly selected* entry is reachable under configured depth.

        The walk prunes a child directory found in a directory of depth ``d``
        when ``d >= max_depth`` (depth 0 is the ResourceLibrary root).  A direct
        selection must not be a shortcut around that rule, so it is legal only
        when the directory that would have to be listed to reach it is itself
        listable under the same predicate.  This keeps one depth meaning for the
        whole ResourceLibrary regardless of the selection entrance.
        """

        maximum = getattr(library, "max_depth", None)
        if maximum is None:
            return True
        parent = relative.rsplit("/", 1)[0] if "/" in relative else ""
        if kind is DiscoveryEntryKind.FILE:
            # A file is reached by listing its containing directory, which the
            # walk may only enter from that directory's own parent.
            parent = parent.rsplit("/", 1)[0] if "/" in parent else ""
        depth = 0 if not parent else parent.count("/") + 1
        return depth < maximum

    def _finalize(self, discovery: MediaDiscovery, claim_token: str | None) -> MediaDiscovery:
        """Freeze the discovered sources and hand them to the existing admission."""

        # The frozen manifest is exactly one source per admitted
        # Storage/ResourceLibrary/source path, whatever an earlier record or a
        # repeated provider page may have recorded.
        unique_sources = deduplicate_sources(discovery.sources)
        sources = tuple(ManualSourceIdentity.from_document(value) for value in unique_sources)
        now = self._clock()
        if not sources:
            return self._fail(discovery, claim_token, "selection_empty")
        # The intent projection is *built* here but never persisted on its own:
        # it is inserted by the same repository transaction that links it to
        # this discovery.  A concurrent, repeated or lost-response finalize
        # therefore converges on one linked intent instead of committing an
        # orphan intent before the discovery link wins its version CAS.
        preparer = getattr(self._intent_service, "prepare_from_sources", None)
        if not callable(preparer):
            return self._fail(discovery, claim_token, "intent_unavailable")
        try:
            intent, audit = preparer(
                sources,
                actor=discovery.actor,
                snapshot_id=discovery.snapshot_id,
                snapshot_digest=discovery.snapshot_digest,
                pinned_snapshot=True,
                # RO-2/AC-16: only an *explicit Files 整理 selection* resolves each
                # source through its pinned RecognitionRule, so a rule miss becomes
                # this task's own native Recognition problem instead of a forced
                # default type.  A definition-bound Run once keeps its existing
                # intent admission; its changed execution intent is RO-5's own
                # scope.
                files_admission=discovery.progress.manual_selection,
            )
        except ManualIntentError as error:
            return self._fail(discovery, claim_token, error.code)
        updated = replace(
            discovery,
            status=(
                DiscoveryStatus.PARTIAL_SUCCESS
                if discovery.progress.incomplete_reason is not DiscoveryIncompleteReason.NONE
                else DiscoveryStatus.COMPLETED
            ),
            version=discovery.version + 1,
            sources=tuple(source.document() for source in sources),
            intent_id=intent.intent_id,
            frozen_at=now,
            claim_worker_id=None,
            claim_token=None,
            claim_expires_at=None,
            updated_at=now,
            error=None,
            progress=replace(
                discovery.progress,
                phase="frozen",
                message=(
                    "the discovered source list is frozen; a separate exact Preview and a "
                    "confirmed execution are still required"
                ),
            ),
        )
        return self._persist_frozen(updated, intent, audit, expected_version=discovery.version)

    def _persist_frozen(
        self,
        discovery: MediaDiscovery,
        intent,
        audit,
        *,
        expected_version: int,
    ) -> MediaDiscovery:
        """Publish the discovery link and its intent as one durable outcome.

        The repository commits both in a single transaction with a version-CAS
        plus one-shot ``intent_id IS NULL`` guard, so only the request that
        wins the discovery transition ever creates an intent.  A losing,
        repeated or lost-response concurrent finalize therefore converges on
        the one linked intent instead of leaving orphan work.  A repository
        that cannot offer that atomic linkage fails closed rather than
        committing an orphan intent or a dangling link.
        """

        linker = getattr(self._repository, "create_manual_intent_for_discovery", None)
        if not callable(linker):
            raise DiscoveryUnavailable("durable media discovery intent linkage is unavailable")
        linked, _ = linker(
            discovery,
            expected_version=expected_version,
            intent=intent,
            items=intent.items,
            audit=audit,
        )
        return linked

    def _request_control(
        self,
        discovery_id: str,
        *,
        actor: str,
        expected_version: int,
    ) -> MediaDiscovery:
        actor = self._actor(actor)
        discovery = self._require_version(discovery_id, expected_version)
        if discovery.terminal:
            raise DiscoveryError(
                "a finished discovery cannot be controlled",
                code="discovery_not_open",
                status=409,
                next_action="start a new bounded discovery from Files",
            )
        if self._kernel_task_id(discovery) is not None:
            # A new Files preparation is advanced by the Task engine, so its
            # cancellation must land on the same Task control boundary the Task
            # Center uses.
            return self._request_kernel_control(discovery, expected_version=expected_version)
        now = self._clock()
        # Cancellation is settled here, atomically, as one terminal
        # acknowledgement: the record, the request flag and the claim release
        # are a single transaction.  A cancellation can therefore never be left
        # as an open record that no Worker is allowed to claim again, and an
        # in-flight Worker that is still holding the old claim stops on its next
        # fenced write without touching this outcome.  Every finding already
        # durable is preserved; no execution authority is created.
        cancelled = replace(
            discovery,
            status=DiscoveryStatus.CANCELLED,
            version=discovery.version + 1,
            cancel_requested=True,
            claim_worker_id=None,
            claim_token=None,
            claim_expires_at=None,
            updated_at=now,
            progress=replace(
                discovery.progress,
                phase="cancelled",
                incomplete_reason=DiscoveryIncompleteReason.CANCELLED,
                message=(
                    "discovery was cancelled cooperatively; known findings are preserved and "
                    "no execution authority was created"
                ),
            ),
        )
        return self._progress.settle_control(cancelled, expected_version=expected_version)

    def _request_kernel_control(
        self, discovery: MediaDiscovery, *, expected_version: int
    ) -> MediaDiscovery:
        """Route one cancellation of a kernel-managed discovery to its Task."""

        handler = getattr(self._repository, "request_scheduled_discovery_control", None)
        if not callable(handler):
            raise DiscoveryUnavailable("the Task scheduling kernel cannot accept this control")
        try:
            return handler(
                discovery,
                control=TaskControl.CANCEL,
                expected_version=expected_version,
                now=self._clock(),
            )
        except TaskControlRejected as rejected:
            raise DiscoveryError(
                str(rejected),
                code="discovery_control_rejected",
                status=409,
                next_action="reload the preparation and inspect its current state",
            ) from rejected

    def _require_version(self, discovery_id: str, expected_version: int) -> MediaDiscovery:
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise DiscoveryError(
                "the expected discovery version is invalid",
                code="malformed_request",
                next_action="reload the discovery and retry",
            )
        discovery = self.get(discovery_id)
        if discovery.version != expected_version:
            raise DiscoveryConflict(
                "the discovery changed before this action was applied",
                details={
                    "discoveryId": discovery_id,
                    "currentVersion": discovery.version,
                },
            )
        return discovery

    @staticmethod
    def _actor(value: object) -> str:
        if not isinstance(value, str) or not value.strip() or len(value) > 200:
            raise DiscoveryError(
                "the discovery actor is invalid",
                code="invalid_actor",
                next_action="reload the current session and retry",
            )
        return value

    @staticmethod
    def _valid_scope_id(value: object) -> bool:
        import re

        return isinstance(value, str) and bool(
            re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}", value)
        )

    @staticmethod
    def _admission_request_id(value: object) -> str | None:
        """Validate one optional caller-generated admission request identity.

        It is a canonical lowercase UUID, exactly like the existing Delete
        request identity: a caller-supplied value is durable reconciliation
        proof, so a malformed one is refused rather than stored.  ``None`` is
        legal and means the caller offered no such proof.
        """

        if value is None:
            return None
        if not isinstance(value, str):
            raise DiscoveryError(
                "the discovery admission request identity is invalid",
                code="invalid_request",
                next_action="refresh the Files page and start the discovery again",
            )
        try:
            parsed = UUID(value)
        except (TypeError, ValueError, AttributeError):
            parsed = None
        if parsed is None or str(parsed) != value:
            raise DiscoveryError(
                "the discovery admission request identity is invalid",
                code="invalid_request",
                next_action="refresh the Files page and start the discovery again",
            )
        return str(parsed)
