"""Analysis-only manual-organize Preview application boundary.

This module deliberately stops at a persisted, inspectable plan.  It does not
create a Task or Job, grant execution authority, or call ``OrganizerExecutor``.
The existing strategy and planning services remain the decision authorities;
this service only pins their inputs and converts their bounded results into a
restart-safe operator projection.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

from mediaflow.application.manual_organize_item_analysis import (
    ManualOrganizeItemAnalysis,
    _bounded,
    _fingerprint,
    _PreviewOutcome,
    _safe_document,
    preview_error,
)
from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.application.organize_source_history import latest_applicable_outcome
from mediaflow.application.read_only_storage import (
    ReadOnlyStorageGuard,
    ReadOnlyStorageMutationError,
)
from mediaflow.application.scan_filters import StabilityVerdict, stability_decision
from mediaflow.application.strategy_test import (
    StrategyConfigurationError,
    StrategyTestRunner,
)
from mediaflow.domain.manual_organize import (
    ManualChoice,
    ManualIntentError,
    ManualIntentItem,
    ManualIntentItemStatus,
    ManualIntentUnavailable,
    ManualOrganizeIntent,
    ManualSourceIdentity,
)
from mediaflow.domain.manual_organize_preview import (
    MAX_MANUAL_PREVIEW_ITEMS,
    ManualOrganizePreview,
    ManualPreviewConflict,
    ManualPreviewError,
    ManualPreviewItem,
    ManualPreviewItemStatus,
    ManualPreviewStatus,
    ManualPreviewUnavailable,
    manual_preview_omitted_episode_number,
)
from mediaflow.domain.manual_safety import safe_manual_error
from mediaflow.domain.preview_analysis import PreviewAnalysisControlRequested
from mediaflow.domain.source_evidence import (
    OccurrenceState,
    occurrence_id_for,
    source_fingerprint,
    stored_source_version_evidence,
)
from mediaflow.domain.storage import (
    Storage,
    StorageEntry,
    StorageEntryType,
    StorageError,
    has_absolute_or_uri_prefix,
)

_SAFE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}\Z")
_SHA256 = re.compile(r"[0-9a-f]{64}\Z")


class PreviewReadOnlyStorage(ReadOnlyStorageGuard):
    """A read-only adapter that preserves declared capability evidence.

    ``ReadOnlyStorageGuard`` intentionally exposes no capabilities because it
    is used by the strategy-test command.  Preview needs to show the real
    configured capability verdict while still making every mutating method
    fail before reaching the underlying adapter.
    """

    @property
    def capabilities(self):
        return self._storage.capabilities


ManualPreviewReadOnlyStorage = PreviewReadOnlyStorage


class ManualOrganizePreviewService:
    """Create and inspect durable, zero-mutation manual Previews."""

    MAX_ITEMS = MAX_MANUAL_PREVIEW_ITEMS

    def __init__(
        self,
        repository,
        intent_service,
        *,
        configuration_service=None,
        runtime_resolver: Callable[..., object] | None = None,
        configuration: object | None = None,
        strategy_runner_factory: Callable[..., StrategyTestRunner] | None = None,
        metadata_provider_registry_factory: Callable[..., MetadataProviderRegistry] | None = None,
        providers: MetadataProviderRegistry | None = None,
        storages: Mapping[str, Storage] | None = None,
        storage_factory: Callable[..., Mapping[str, Storage]] | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        max_items: int = MAX_MANUAL_PREVIEW_ITEMS,
    ) -> None:
        if isinstance(max_items, bool) or not 1 <= max_items <= MAX_MANUAL_PREVIEW_ITEMS:
            raise ValueError(
                f"manual Preview limit must be between 1 and {MAX_MANUAL_PREVIEW_ITEMS}"
            )
        self._repository = repository
        self._intent_service = intent_service
        self._configuration_service = configuration_service or getattr(
            intent_service, "_configuration_service", None
        )
        self._runtime_resolver = runtime_resolver
        self._configuration = configuration
        self._storages = dict(storages or {})
        self._storage_factory = storage_factory
        self._clock = clock
        self._max_items = max_items
        self._item_analysis = ManualOrganizeItemAnalysis(
            repository,
            load_runtime=self._load_runtime,
            create_storages=self._create_storages,
            guarded_storage=self._guarded_storage,
            analysis_checkpoint=self._analysis_checkpoint,
            strategy_runner_factory=strategy_runner_factory,
            provider_factory=metadata_provider_registry_factory,
            providers=providers,
        )

    @property
    def repository(self):
        return self._repository

    def create(
        self,
        intent_id: str,
        item_ids: Sequence[str] | None = None,
        *,
        expected_version: int | None = None,
        actor: str,
        expected_item_versions: Mapping[str, int] | Sequence[int] | None = None,
        snapshot_id: str | None = None,
        snapshot_digest: str | None = None,
        source_scope: str | None = None,
        source_scope_id: str | None = None,
        source_admission_errors: Mapping[str, ManualPreviewError] | None = None,
        review_decisions: object | None = None,
        reuse_analysis_identity: object | None = None,
        require_durable_identity: bool = False,
        skip_current_snapshot_check: bool = False,
        tolerate_unready_sources: bool = False,
        persist: bool = True,
        problem_task_id: str | None = None,
        analysis_checkpoint: Callable[[str, int, int, int], None] | None = None,
    ) -> ManualOrganizePreview:
        """Create one durable zero-mutation Preview.

        ``skip_current_snapshot_check`` is the one explicit opt-in for a
        *pinned historical* intent: the caller has already proven the exact
        published revision through managed authority, so the plan is reviewed
        under that pin rather than under the current Active revision.  The
        ordinary Files path keeps the strict current-Active rule.

        ``problem_task_id`` names the admitted organizing Task whose own per-item
        four-type problems this analysis should publish.  It is supplied only by
        the bounded discovery Worker for a Files-admitted run, so the Task the
        operator sees in Running/Attention really owns the problem its own analysis
        found; the ordinary Preview path leaves it ``None`` and publishes nothing.
        The live analysis objects are used directly, so no domain value is ever
        reconstructed from a document.

        ``tolerate_unready_sources`` is the one explicit opt-in for the RO-2
        same-page preparation re-analysis: one source that is missing or has
        changed becomes its own bounded per-item finding instead of aborting
        the whole analysis.  That keeps a failed sibling from erasing the
        correction and readable state of every other remaining item.  It is
        never used by the ordinary Files admission, which keeps failing closed.
        """

        actor = self._actor(actor)
        source_admission_errors = dict(source_admission_errors or {})
        self._positive_version(expected_version, "expectedVersion")
        intent = self._load_intent(intent_id)
        if intent.status.value != "open":
            raise ManualPreviewError(
                "cancelled manual intent cannot be Previewed",
                code="intent_not_open",
                next_action="create a new intent from the current File detail",
            )
        if intent.version != expected_version:
            raise ManualPreviewConflict(
                "manual intent version is stale; no Preview was created",
                current_version=intent.version,
            )
        self._check_snapshot(intent, snapshot_id, snapshot_digest)
        if skip_current_snapshot_check:
            # The pinned path proves the revision through the managed authority
            # itself, never through the current Active identity.
            self._load_runtime(intent.snapshot_id, intent.snapshot_digest)
        else:
            self._current_snapshot(snapshot_id, snapshot_digest)
        selected = self._select_items(intent, item_ids)
        versions = self._item_versions(selected, expected_item_versions)

        records: dict[str, object] = {}
        states: dict[str, dict[str, object]] = {}
        for position, item in enumerate(selected):
            self._analysis_checkpoint(analysis_checkpoint, "discovery", position, 0, len(selected))
            self._positive_version(versions[item.item_id], "expectedItemVersion")
            if item.version != versions[item.item_id]:
                raise ManualPreviewConflict(
                    "manual intent item version is stale; no Preview was created",
                    current_version=intent.version,
                    current_item_version=item.version,
                    details={"itemId": item.item_id},
                )
            if item.status is not ManualIntentItemStatus.READY:
                self._invalidate_items(
                    (item.item_id,),
                    "the selected intent item is no longer ready",
                    intent_id=intent.intent_id,
                )
                raise ManualPreviewError(
                    "selected manual intent item is not ready for Preview",
                    code="item_not_ready",
                    next_action="resolve or replace the item, then request a fresh Preview",
                    details={"itemId": item.item_id, "status": item.status.value},
                )
            try:
                runtime = self._load_runtime(intent.snapshot_id, intent.snapshot_digest)
                self._assert_live_source_identity(runtime, item.source)
                record = item.source
                self._validate_choice(intent, item.choice, record)
            except ManualIntentError as error:
                if tolerate_unready_sources:
                    # RO-2: a same-page re-analysis keeps one failed source as
                    # its own bounded finding instead of erasing the correction
                    # and readable state of every other remaining item.  The
                    # per-item outcome below publishes the exact reason and
                    # next action; nothing is admitted and nothing is mutated.
                    source_admission_errors[item.source.source_id] = ManualPreviewError(
                        str(error),
                        code=error.code,
                        status=error.status,
                        next_action=error.next_action,
                        details={"itemId": item.item_id, **error.details},
                    )
                    records[item.item_id] = item.source
                    states[item.item_id] = self._input_state(intent, item, item.source)
                    continue
                if error.code in {"source_stale", "source_missing", "source_invalid"}:
                    self._invalidate_items((item.item_id,), str(error), intent_id=intent.intent_id)
                raise ManualPreviewError(
                    str(error),
                    code=error.code,
                    status=409 if error.code == "source_stale" else error.status,
                    next_action=(
                        "reload the current File detail and request a fresh Preview"
                        if error.code.startswith("source_")
                        else error.next_action
                    ),
                    details={"itemId": item.item_id, **error.details},
                ) from error
            records[item.item_id] = record
            states[item.item_id] = self._input_state(intent, item, record)
            self._analysis_checkpoint(
                analysis_checkpoint, "discovery", position + 1, 0, len(selected)
            )

        preview_id = str(uuid4())
        now = self._clock()
        previous = self._latest_preview(intent.intent_id)
        preview_items: list[ManualPreviewItem] = []
        for position, item in enumerate(selected):
            state = states[item.item_id]
            self._analysis_checkpoint(
                analysis_checkpoint, "analysis", len(selected), position, len(selected)
            )
            try:
                admission_error = source_admission_errors.get(item.source.source_id)
                if admission_error is not None:
                    outcome = self._source_admission_outcome(item, admission_error)
                else:
                    outcome = self._item_analysis.run(
                        intent,
                        item,
                        records[item.item_id],
                        preview_id,
                        review_decisions=review_decisions,
                        reuse_analysis_identity=reuse_analysis_identity,
                        require_durable_identity=require_durable_identity,
                        analysis_checkpoint=analysis_checkpoint,
                        visited_entries=len(selected),
                        analysed_items=position,
                        total_items=len(selected),
                        problem_task_id=problem_task_id,
                    )
                    # Slice 47 RO-6: a deliberate new manual request is never
                    # excluded by prior failed/partial history, so the exact
                    # summary itself carries the bounded server-generated
                    # history warning.  Read-only: zero Provider calls and zero
                    # mutation.  A read failure fails the item closed — it can
                    # never claim "no history" — and is retried by asking for
                    # a fresh Preview.
                    if outcome.plan is not None:
                        history = self._source_history_document(item.source)
                        if history is not None:
                            documented = {**outcome.plan, "history": history}
                            outcome = replace(
                                outcome,
                                plan=documented,
                                plan_fingerprint=_fingerprint(documented),
                            )
            except PreviewAnalysisControlRequested:
                raise
            except ManualPreviewUnavailable as error:
                outcome = _PreviewOutcome(
                    ManualPreviewItemStatus.UNAVAILABLE,
                    error=preview_error(error),
                    next_action=error.next_action,
                )
            except ManualPreviewError as error:
                outcome = _PreviewOutcome(
                    ManualPreviewItemStatus.BLOCKED,
                    error=preview_error(error),
                    next_action=error.next_action,
                )
            except (StrategyConfigurationError, LookupError, StorageError, ValueError) as error:
                outcome = _PreviewOutcome(
                    ManualPreviewItemStatus.FAILED,
                    error=preview_error(error),
                    next_action=(
                        "repair the stated analysis or configuration condition, then "
                        "request a fresh Preview"
                    ),
                )
            except (AssertionError, ReadOnlyStorageMutationError):
                raise
            except Exception as error:
                outcome = _PreviewOutcome(
                    ManualPreviewItemStatus.FAILED,
                    error=preview_error(error),
                    next_action=(
                        "inspect the bounded analysis failure, repair the dependency, then "
                        "request a fresh Preview"
                    ),
                )
            preview_items.append(
                ManualPreviewItem(
                    str(uuid4()),
                    preview_id,
                    intent.intent_id,
                    item.item_id,
                    item.position,
                    intent.version,
                    item.version,
                    item.source,
                    item.choice,
                    intent.snapshot_id,
                    intent.snapshot_digest,
                    state["sourceFingerprint"],
                    tuple(state["sourceEvidenceVersions"]),
                    tuple(state["reviewVersions"]),
                    tuple(state["conflictVersions"]),
                    state["inputFingerprint"],
                    outcome.plan_fingerprint,
                    outcome.status,
                    outcome.plan,
                    outcome.error,
                    outcome.next_action,
                    True,
                    "not_available_in_this_task",
                    outcome.truncated,
                    now,
                    now,
                    True,
                )
            )
            self._analysis_checkpoint(
                analysis_checkpoint,
                "analysis",
                len(selected),
                position + 1,
                len(selected),
            )

        aggregate_status = self._aggregate_status(preview_items)
        selected_ids = {value.item_id for value in selected}
        preview = ManualOrganizePreview(
            preview_id=preview_id,
            intent_id=intent.intent_id,
            actor=actor,
            intent_version=intent.version,
            configuration_snapshot_id=intent.snapshot_id,
            configuration_snapshot_digest=intent.snapshot_digest,
            status=aggregate_status,
            items=tuple(preview_items),
            created_at=now,
            updated_at=now,
            next_action=self._aggregate_next_action(preview_items),
            previous_preview_id=previous.preview_id if previous is not None else None,
            unselected_item_ids=tuple(
                item.item_id for item in intent.items if item.item_id not in selected_ids
            ),
            truncated=any(item.truncated for item in preview_items),
            source_scope=source_scope,
            source_scope_id=source_scope_id,
        )
        persisted = self._persist_create(preview) if persist else None
        return persisted or preview

    create_preview = create
    create_manual_preview = create
    preview = create
    preview_intent = create

    def create_current_from_storage(
        self,
        *,
        scope_kind: str,
        actor: str,
        resource_library_id: str | None = None,
        relative_path: str | None = None,
        snapshot_id: str | None = None,
        snapshot_digest: str | None = None,
    ) -> ManualOrganizePreview:
        """Preview UI-V2 Files selections directly from ResourceLibrary Storage.

        The caller supplies only ResourceLibrary identity and a path relative to
        that library root.  This method resolves the Active configuration, maps
        the path to the bound Storage, stats the live file(s), builds immutable
        SourceIdentity/fingerprint evidence, and then uses the existing
        zero-mutation Preview planner.
        """

        actor = self._actor(actor)
        kind = self._current_scope_kind(scope_kind)
        if not self._valid_scope_id(resource_library_id):
            raise ManualPreviewError(
                "Preview requires resourceLibraryId",
                code="malformed_selection",
                next_action="select one enabled ResourceLibrary and retry Preview",
            )
        snapshot = self._current_snapshot(snapshot_id, snapshot_digest)
        runtime = self._load_runtime(snapshot.snapshot_id, snapshot.digest)
        library = self._runtime_library(runtime, resource_library_id)
        storages = self._create_storages(runtime, {library.storage_id})
        storage = self._guarded_storage(storages, library.storage_id)
        if kind == "file":
            rel = self._normalize_library_relative_path(relative_path, allow_empty=False)
            sources = (self._source_identity_from_storage(storage, library, rel),)
            scope_id = rel
        else:
            if relative_path not in (None, ""):
                raise ManualPreviewError(
                    "ResourceLibrary Preview cannot contain a file relativePath",
                    code="malformed_selection",
                    next_action="submit only the ResourceLibrary identity",
                )
            sources = self._enumerate_resource_library_sources(storage, library)
            scope_id = library.library_id
        intent_creator = getattr(self._intent_service, "create_from_sources", None)
        if not callable(intent_creator):
            raise ManualPreviewUnavailable("manual intent service cannot admit Storage sources")
        try:
            intent = intent_creator(
                sources,
                actor=actor,
                snapshot_id=snapshot.snapshot_id,
                snapshot_digest=snapshot.digest,
            )
        except ManualIntentError as error:
            raise ManualPreviewError(
                str(error),
                code=error.code,
                status=error.status,
                next_action=error.next_action,
                details=error.details,
            ) from error
        return self.create(
            intent.intent_id,
            expected_version=intent.version,
            expected_item_versions={item.item_id: item.version for item in intent.items},
            snapshot_id=snapshot.snapshot_id,
            snapshot_digest=snapshot.digest,
            actor=actor,
            source_scope=kind,
            source_scope_id=scope_id,
        )

    create_current_preview = create_current_from_storage
    create_source_preview = create_current_from_storage

    def admit_storage_paths(
        self,
        *,
        resource_library_id: str,
        relative_paths: Sequence[str] | None,
        actor: str,
    ) -> ManualOrganizeIntent:
        """Admit one ordered Files selection as a durable manual intent.

        This is the bounded Files admission of the existing manual Organize
        journey.  The browser supplies only the ResourceLibrary identity and
        normalized ResourceLibrary-relative paths; the pinned Active runtime,
        the bound Storage, every stat, occurrence and fingerprint are resolved
        here, and the resulting immutable ``ManualSourceIdentity`` values are
        admitted through the existing ``create_from_sources`` authority.  It
        creates a durable intent only: no Storage mutation, no Preview and no
        execution authority are produced by this call.
        """

        actor = self._actor(actor)
        if not self._valid_scope_id(resource_library_id):
            raise ManualPreviewError(
                "Files organize admission requires one enabled ResourceLibrary",
                code="malformed_selection",
                next_action="select one enabled ResourceLibrary and retry",
            )
        if not isinstance(relative_paths, (list, tuple)) or not relative_paths:
            raise ManualPreviewError(
                "Files organize admission requires at least one relative path",
                code="selection_empty",
                next_action="select one or more regular files and retry",
            )
        if len(relative_paths) > self._max_items:
            raise ManualPreviewError(
                f"Files organize admission accepts at most {self._max_items} files",
                code="selection_over_limit",
                next_action="select a smaller bounded batch and resubmit",
                details={"limit": self._max_items},
            )
        normalized: list[str] = []
        seen: set[str] = set()
        for value in relative_paths:
            path = self._normalize_library_relative_path(value, allow_empty=False)
            if path in seen:
                raise ManualPreviewError(
                    "the selected files contain a duplicate relative path",
                    code="duplicate_source",
                    next_action="remove the duplicate and resubmit the bounded selection",
                    details={"relativePath": path},
                )
            seen.add(path)
            normalized.append(path)
        snapshot = self._current_snapshot(None, None)
        runtime = self._load_runtime(snapshot.snapshot_id, snapshot.digest)
        library = self._runtime_library(runtime, resource_library_id)
        storages = self._create_storages(runtime, {library.storage_id})
        storage = self._guarded_storage(storages, library.storage_id)
        sources = tuple(
            self._source_identity_from_storage(storage, library, path) for path in normalized
        )
        intent_creator = getattr(self._intent_service, "create_from_sources", None)
        if not callable(intent_creator):
            raise ManualPreviewUnavailable("manual intent service cannot admit Storage sources")
        try:
            return intent_creator(
                sources,
                actor=actor,
                snapshot_id=snapshot.snapshot_id,
                snapshot_digest=snapshot.digest,
            )
        except ManualIntentError as error:
            raise ManualPreviewError(
                str(error),
                code=error.code,
                status=error.status,
                next_action=error.next_action,
                details=error.details,
            ) from error

    admit_files_intent = admit_storage_paths

    def list_current(
        self, scope_kind: str, scope_id: str, *, limit: int = 100
    ) -> tuple[ManualOrganizePreview, ...]:
        kind = self._current_scope_kind(scope_kind)
        if not self._valid_scope_id(scope_id):
            raise ManualPreviewError("source scope ID is required", code="invalid_scope")
        if isinstance(limit, bool) or not 1 <= limit <= self._max_items:
            raise ManualPreviewError(
                f"manual Preview limit must be between 1 and {self._max_items}",
                code="invalid_limit",
            )
        method = getattr(self._repository, "list_manual_previews_by_scope", None)
        if not callable(method):
            return ()
        values = method(kind, scope_id, limit=limit)
        return tuple(self.get_readonly(value.preview_id) for value in values)

    def _runtime_library(self, runtime, resource_library_id: str):
        matches = tuple(
            value
            for value in getattr(runtime, "resource_libraries", ())
            if getattr(value, "library_id", None) == resource_library_id
        )
        if len(matches) != 1 or not getattr(matches[0], "enabled", False):
            raise ManualPreviewError(
                "the selected ResourceLibrary is unavailable in the Active configuration",
                code="resource_library_not_found",
                status=404,
                next_action="refresh Files and choose an enabled ResourceLibrary",
                details={"resourceLibraryId": resource_library_id},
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
            raise ManualPreviewError(
                "the selected ResourceLibrary Storage is unavailable",
                code="storage_unavailable",
                status=503,
                next_action="repair the ResourceLibrary Storage configuration and retry",
                details={"resourceLibraryId": resource_library_id, "storageId": library.storage_id},
            )
        return library

    def _source_identity_from_storage(
        self, storage: Storage, library, relative_path: str
    ) -> ManualSourceIdentity:
        storage_path = self._join_library_path(library.root_path, relative_path)
        try:
            entry = storage.stat(storage_path)
        except StorageError as error:
            code = getattr(getattr(error, "code", None), "value", "unknown")
            if code == "not_found":
                raise ManualPreviewError(
                    "selected source file no longer exists",
                    code="source_missing",
                    status=404,
                    next_action="refresh Files and request a fresh Preview",
                    details={
                        "resourceLibraryId": library.library_id,
                        "relativePath": relative_path,
                    },
                ) from error
            raise ManualPreviewUnavailable(
                "selected source Storage is unavailable",
                details={"storageId": library.storage_id, "reason": code},
            ) from error
        except (OSError, ValueError, KeyError) as error:
            raise ManualPreviewUnavailable(
                "selected source Storage is unavailable",
                details={"storageId": library.storage_id, "reason": type(error).__name__},
            ) from error
        if isinstance(entry, StorageEntry) and entry.entry_type is StorageEntryType.SYMLINK:
            raise ManualPreviewError(
                "selected source is a symbolic link, which is never organized",
                code="source_symlink",
                status=409,
                next_action="select a regular file inside the ResourceLibrary",
                details={"resourceLibraryId": library.library_id, "relativePath": relative_path},
            )
        if not isinstance(entry, StorageEntry) or entry.entry_type is not StorageEntryType.FILE:
            raise ManualPreviewError(
                "selected source is not a file",
                code="source_not_file",
                status=409,
                next_action="select a file inside the ResourceLibrary",
                details={"resourceLibraryId": library.library_id, "relativePath": relative_path},
            )
        if entry.path != storage_path:
            if not self._path_in_library(entry.path, library.root_path):
                raise ManualPreviewError(
                    "selected source escaped the ResourceLibrary boundary",
                    code="source_cross_authority",
                    status=409,
                    next_action="refresh Files and choose a source inside the ResourceLibrary",
                    details={"resourceLibraryId": library.library_id},
                )
        observed = source_fingerprint(library.storage_id, library.library_id, entry)
        if observed.state is not OccurrenceState.VERIFIED or observed.value is None:
            raise ManualPreviewError(
                "selected source identity could not be verified",
                code="source_unverified",
                status=409,
                next_action="refresh Files and retry after the Storage returns stable stat data",
                details={"resourceLibraryId": library.library_id, "relativePath": relative_path},
            )
        # A directly selected source has only this one observation, so a
        # library that requires a stable-size interval cannot be proven stable
        # here.  Reporting it as ready would fabricate an interval from a first
        # stat; the honest outcome is that the operator waits and re-selects.
        verdict = stability_decision(
            library.stability_policy,
            entry,
            now=self._clock(),
            unchanged_previous=False,
            observed_since=None,
        )
        if verdict is not StabilityVerdict.STABLE:
            raise ManualPreviewError(
                "selected source has not yet been observed unchanged for the configured interval",
                code="source_not_ready",
                status=409,
                next_action=(
                    "wait for the configured stability interval, then refresh the directory and "
                    "select the source again"
                ),
                details={
                    "resourceLibraryId": library.library_id,
                    "relativePath": relative_path,
                    "stability": verdict.value,
                },
            )
        now = self._clock()
        path = entry.path or storage_path
        filename = entry.name or path.rsplit("/", 1)[-1]
        extension = filename.rsplit(".", 1)[-1].lower() if "." in filename else "media"
        occurrence = occurrence_id_for(library.storage_id, library.library_id, path, observed.value)
        return ManualSourceIdentity(
            source_id=occurrence,
            storage_id=library.storage_id,
            resource_library_id=library.library_id,
            path=path,
            filename=filename,
            extension=extension,
            size=entry.size,
            modified_at=entry.modified_at,
            observed_at=now,
            stable_since=None,
            occurrence_id=occurrence,
            fingerprint=observed.value,
            fingerprint_algorithm=observed.algorithm,
            fingerprint_evidence=observed.evidence,
            occurrence_state=OccurrenceState.VERIFIED.value,
        )

    def _enumerate_resource_library_sources(
        self, storage: Storage, library
    ) -> tuple[ManualSourceIdentity, ...]:
        pending = [""]
        sources: list[ManualSourceIdentity] = []
        while pending:
            rel_dir = pending.pop(0)
            storage_dir = self._join_library_path(library.root_path, rel_dir)
            cursor = None
            while True:
                page = storage.list_page(
                    storage_dir, limit=min(100, self._max_items), cursor=cursor
                )
                entries = tuple(getattr(page, "entries", ()))
                for entry in entries:
                    if not isinstance(entry, StorageEntry):
                        continue
                    rel_path = self._strip_library_path(entry.path, library.root_path)
                    if entry.entry_type is StorageEntryType.DIRECTORY:
                        pending.append(rel_path)
                    elif entry.entry_type is StorageEntryType.FILE:
                        sources.append(
                            self._source_identity_from_storage(storage, library, rel_path)
                        )
                        if len(sources) > self._max_items:
                            raise ManualPreviewError(
                                f"ResourceLibrary Preview selection exceeds the bound of "
                                f"{self._max_items}",
                                code="selection_over_limit",
                                next_action="select a smaller batch from Files",
                                details={"resourceLibraryId": library.library_id},
                            )
                cursor = getattr(page, "next_cursor", None)
                if not cursor:
                    break
        if not sources:
            raise ManualPreviewError(
                "ResourceLibrary has no selectable files",
                code="selection_empty",
                next_action="choose a ResourceLibrary containing visible files",
                details={"resourceLibraryId": library.library_id},
            )
        return tuple(sources)

    @staticmethod
    def _normalize_library_relative_path(value: object, *, allow_empty: bool) -> str:
        if value == "" and allow_empty:
            return ""
        if not isinstance(value, str) or not value or "\x00" in value:
            raise ManualPreviewError(
                "relativePath must be a safe ResourceLibrary-relative path",
                code="invalid_path",
                next_action="select a file inside the ResourceLibrary",
            )
        if value.startswith(("/", "\\")) or "\\" in value or has_absolute_or_uri_prefix(value):
            raise ManualPreviewError(
                "relativePath must be a safe ResourceLibrary-relative path",
                code="invalid_path",
                next_action="select a file inside the ResourceLibrary",
            )
        parts = value.split("/")
        if any(part in {"", ".", ".."} for part in parts):
            raise ManualPreviewError(
                "relativePath must not escape the ResourceLibrary",
                code="invalid_path",
                next_action="select a file inside the ResourceLibrary",
            )
        return "/".join(parts)

    @classmethod
    def _join_library_path(cls, root: str, relative_path: str) -> str:
        root = cls._normalize_library_relative_path(root, allow_empty=True) if root else ""
        relative_path = (
            cls._normalize_library_relative_path(relative_path, allow_empty=True)
            if relative_path
            else ""
        )
        if not root:
            return relative_path
        return f"{root}/{relative_path}" if relative_path else root

    @classmethod
    def _strip_library_path(cls, path: str, root: str) -> str:
        path = cls._normalize_library_relative_path(path, allow_empty=True) if path else ""
        root = cls._normalize_library_relative_path(root, allow_empty=True) if root else ""
        if not root:
            return path
        if path == root:
            return ""
        if path.startswith(root + "/"):
            return path[len(root) + 1 :]
        raise ManualPreviewError(
            "Storage returned a path outside the ResourceLibrary boundary",
            code="source_cross_authority",
            status=409,
            next_action="repair Storage path normalization and retry",
        )

    @classmethod
    def _path_in_library(cls, path: str, root: str) -> bool:
        try:
            cls._strip_library_path(path, root)
            return True
        except ManualPreviewError:
            return False

    @staticmethod
    def _current_scope_kind(value: str) -> str:
        if not isinstance(value, str):
            raise ManualPreviewError(
                "Preview scope must be file or resource_library",
                code="invalid_scope",
                next_action="choose one configured ResourceLibrary or one live directory",
            )
        value = value.strip()
        if value == "resourceLibrary":
            value = "resource_library"
        if value not in {"file", "resource_library"}:
            raise ManualPreviewError(
                "Preview scope must be file or resource_library",
                code="invalid_scope",
                next_action="choose one configured ResourceLibrary or one live directory",
            )
        return value

    @staticmethod
    def _valid_occurrence_id(value: object) -> bool:
        return isinstance(value, str) and bool(_SAFE_ID.fullmatch(value))

    @staticmethod
    def _valid_scope_id(value: object) -> bool:
        return isinstance(value, str) and bool(_SAFE_ID.fullmatch(value))

    @staticmethod
    def _valid_fingerprint(value: object) -> bool:
        return isinstance(value, str) and bool(_SHA256.fullmatch(value))

    def _current_snapshot(self, snapshot_id: str | None, snapshot_digest: str | None):
        if (snapshot_id is None) != (snapshot_digest is None):
            raise ManualPreviewError(
                "configuration snapshot ID and digest must be supplied together",
                code="malformed_snapshot",
                next_action="reload the current Active snapshot and retry Preview",
            )
        resolver = getattr(self._intent_service, "_active_snapshot", None)
        if not callable(resolver):
            raise ManualPreviewUnavailable(
                "the Active configuration snapshot authority is unavailable"
            )
        try:
            current = resolver()
        except ManualIntentError as error:
            raise ManualPreviewUnavailable(
                "the Active configuration snapshot is unavailable",
                details={"reason": type(error).__name__},
            ) from error
        except Exception as error:
            raise ManualPreviewUnavailable(
                "the Active configuration snapshot is unavailable",
                details={"reason": type(error).__name__},
            ) from error
        current_id = getattr(current, "snapshot_id", None)
        current_digest = getattr(current, "digest", None)
        if (
            not isinstance(current_id, str)
            or not current_id.strip()
            or not isinstance(current_digest, str)
            or not current_digest.strip()
        ):
            raise ManualPreviewUnavailable("the Active configuration snapshot identity is invalid")
        if snapshot_id is not None and (
            snapshot_id != current_id or snapshot_digest != current_digest
        ):
            raise ManualPreviewConflict(
                "the requested Preview snapshot is not the current Active snapshot",
                details={
                    "currentSnapshotId": current_id,
                    "currentSnapshotDigest": current_digest,
                },
            )
        return current

    def _assert_live_source_identity(self, runtime, source: ManualSourceIdentity) -> None:
        try:
            storages = self._create_storages(runtime, {source.storage_id})
            storage = self._guarded_storage(storages, source.storage_id)
            entry = storage.stat(source.path)
        except StorageError as error:
            code = getattr(getattr(error, "code", None), "value", "unknown")
            if code == "not_found":
                raise ManualIntentError(
                    "selected source is no longer present in Storage",
                    code="source_missing",
                    status=404,
                    next_action="refresh Files and request a fresh Preview",
                    details={"resourceLibraryId": source.resource_library_id, "path": source.path},
                ) from error
            raise ManualIntentUnavailable(
                "the selected source Storage is unavailable for read-only Preview",
                details={"storageId": source.storage_id, "reason": code},
            ) from error
        except (OSError, ValueError, KeyError) as error:
            raise ManualIntentUnavailable(
                "the selected source Storage is unavailable for read-only Preview",
                details={"storageId": source.storage_id, "reason": type(error).__name__},
            ) from error
        if not isinstance(entry, StorageEntry) or entry.entry_type is not StorageEntryType.FILE:
            raise ManualIntentError(
                "selected source is no longer a file in Storage",
                code="source_stale",
                next_action="refresh Files and request a fresh Preview",
                details={"resourceLibraryId": source.resource_library_id, "path": source.path},
            )
        observed = source_fingerprint(source.storage_id, source.resource_library_id, entry)
        observed_occurrence = occurrence_id_for(
            source.storage_id, source.resource_library_id, entry.path, observed.value
        )
        if (
            entry.path != source.path
            or observed.state is not OccurrenceState.VERIFIED
            or observed.value != source.fingerprint
            or observed_occurrence != source.occurrence_id
        ):
            raise ManualIntentError(
                "selected source changed after Files selection",
                code="source_stale",
                next_action="refresh Files and request a fresh Preview",
                details={"resourceLibraryId": source.resource_library_id, "path": source.path},
            )

    def get(self, preview_id: str) -> ManualOrganizePreview:
        if not isinstance(preview_id, str) or not preview_id.strip():
            raise ManualPreviewError("Preview ID is required", code="invalid_preview_id")
        value = self._repository.get_manual_preview(preview_id)
        if value is None:
            raise ManualPreviewError(
                f"manual Preview {preview_id!r} was not found",
                code="preview_not_found",
                status=404,
                next_action="open the manual intent and explicitly request a fresh Preview",
            )
        if not value.current:
            return value
        if projected := self._stale_episode_projection(value):
            return projected
        stale_ids = self._stale_current_items(value)
        if stale_ids:
            reason = (
                "plan-affecting source, evidence, review, conflict, choice, or "
                "snapshot input changed"
            )
            # Current-source Previews are the immutable analysis evidence for the
            # Files journey.  A read may project stale evidence, but it
            # must not publish a lifecycle mutation merely because the operator
            # opened the detail page.  Keep the legacy intent-scoped behavior
            # below for compatibility with the existing manual-organize loop.
            if value.source_scope is not None:
                return self._stale_projection(value, stale_ids, reason)
            self._invalidate_items(stale_ids, reason, intent_id=value.intent_id)
            refreshed = self._repository.get_manual_preview(preview_id)
            if refreshed is not None:
                return refreshed
            return self._stale_projection(value, stale_ids, reason)
        return value

    def get_readonly(self, preview_id: str) -> ManualOrganizePreview:
        """Read the current Preview without publishing read-time staleness."""

        if not isinstance(preview_id, str) or not preview_id.strip():
            raise ManualPreviewError("Preview ID is required", code="invalid_preview_id")
        value = self._repository.get_manual_preview(preview_id)
        if value is None:
            raise ManualPreviewError(
                f"manual Preview {preview_id!r} was not found",
                code="preview_not_found",
                status=404,
                next_action="open the manual intent and explicitly request a fresh Preview",
            )
        if not value.current:
            return value
        if projected := self._stale_episode_projection(value):
            return projected
        stale_ids = self._stale_current_items(value)
        if not stale_ids:
            return value
        return self._stale_projection(
            value,
            stale_ids,
            "plan-affecting source, evidence, review, conflict, choice, or snapshot input changed",
        )

    get_preview_readonly = get_readonly

    get_preview = get
    get_manual_preview = get

    def latest(self, intent_id: str) -> ManualOrganizePreview:
        value = self._latest_preview(intent_id)
        if value is None:
            raise ManualPreviewError(
                f"manual intent {intent_id!r} has no Preview",
                code="preview_not_found",
                status=404,
                next_action="open the intent and explicitly request a Preview",
            )
        return self.get(value.preview_id)

    def latest_readonly(self, intent_id: str) -> ManualOrganizePreview:
        value = self._latest_preview(intent_id)
        if value is None:
            raise ManualPreviewError(
                f"manual intent {intent_id!r} has no Preview",
                code="preview_not_found",
                status=404,
                next_action="open the intent and explicitly request a Preview",
            )
        return self.get_readonly(value.preview_id)

    current = latest
    get_latest = latest

    def list(self, intent_id: str, *, limit: int = 100) -> tuple[ManualOrganizePreview, ...]:
        if isinstance(limit, bool) or not 1 <= limit <= self._max_items:
            raise ManualPreviewError(
                f"manual Preview limit must be between 1 and {self._max_items}",
                code="invalid_limit",
            )
        method = getattr(self._repository, "list_manual_previews", None)
        if not callable(method):
            return ()
        values = method(intent_id, limit=limit)
        return tuple(self.get(value.preview_id) for value in values)

    def list_readonly(
        self, intent_id: str, *, limit: int = 100
    ) -> tuple[ManualOrganizePreview, ...]:
        if isinstance(limit, bool) or not 1 <= limit <= self._max_items:
            raise ManualPreviewError(
                f"manual Preview limit must be between 1 and {self._max_items}",
                code="invalid_limit",
            )
        method = getattr(self._repository, "list_manual_previews", None)
        if not callable(method):
            return ()
        values = method(intent_id, limit=limit)
        return tuple(self.get_readonly(value.preview_id) for value in values)

    list_previews = list
    list_manual_previews = list

    def invalidate(
        self,
        intent_id: str,
        item_ids: Sequence[str] | None = None,
        *,
        reason: str = "a plan-affecting input changed",
    ) -> None:
        intent = self._load_intent(intent_id)
        selected = self._select_items(intent, item_ids)
        self._invalidate_items(
            tuple(item.item_id for item in selected), reason, intent_id=intent_id
        )

    invalidate_previews = invalidate

    def load_intent_for_admission(self, intent_id: str) -> ManualOrganizeIntent:
        """Read one intent for durable-analysis admission.

        This is the same bounded loader the synchronous Preview uses, exposed so
        the durable-analysis admission can resolve and persist the exact pinned
        intent context *before* any expensive walk or Provider call runs.
        """

        return self._load_intent(intent_id)

    def _load_intent(self, intent_id: str) -> ManualOrganizeIntent:
        try:
            return self._intent_service.get(intent_id)
        except ManualIntentError:
            raise
        except (LookupError, ValueError) as error:
            raise ManualPreviewError(str(error), code="intent_not_found", status=404) from error

    @staticmethod
    def _actor(actor: str) -> str:
        if not isinstance(actor, str) or not actor.strip() or len(actor) > 200:
            raise ManualPreviewError("Preview actor is invalid", code="invalid_actor")
        return actor.strip()

    @staticmethod
    def _positive_version(value: int | None, name: str) -> None:
        if value is None or isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise ManualPreviewError(f"{name} must be a positive integer", code="malformed_version")

    @staticmethod
    def _check_snapshot(
        intent: ManualOrganizeIntent, snapshot_id: str | None, digest: str | None
    ) -> None:
        if snapshot_id is not None and snapshot_id != intent.snapshot_id:
            raise ManualPreviewConflict(
                "Preview belongs to a different pinned configuration snapshot",
                details={"expectedSnapshotId": intent.snapshot_id},
            )
        if digest is not None and digest != intent.snapshot_digest:
            raise ManualPreviewConflict(
                "Preview digest does not match the pinned configuration snapshot",
                details={"expectedSnapshotDigest": intent.snapshot_digest},
            )

    def _select_items(
        self, intent: ManualOrganizeIntent, item_ids: Sequence[str] | None
    ) -> tuple[object, ...]:
        if item_ids is None:
            values = tuple(item.item_id for item in intent.items)
        else:
            if isinstance(item_ids, (str, bytes)):
                raise ManualPreviewError(
                    "itemIds must be a bounded array", code="malformed_selection"
                )
            try:
                values = tuple(item_ids)
            except TypeError as error:
                raise ManualPreviewError(
                    "itemIds must be a bounded array", code="malformed_selection"
                ) from error
        if not 1 <= len(values) <= self._max_items:
            raise ManualPreviewError(
                f"Preview selection must contain between 1 and {self._max_items} items",
                code="preview_over_limit" if values else "selection_empty",
            )
        if any(not isinstance(value, str) or not value.strip() for value in values):
            raise ManualPreviewError(
                "itemIds must contain non-empty strings", code="malformed_selection"
            )
        if len(set(values)) != len(values):
            raise ManualPreviewError(
                "itemIds must not contain duplicates", code="duplicate_selection"
            )
        by_id = {item.item_id: item for item in intent.items}
        missing = [value for value in values if value not in by_id]
        if missing:
            raise ManualPreviewError(
                f"manual intent item {missing[0]!r} was not found",
                code="item_not_found",
                status=404,
                next_action="reload the current intent and select one of its listed items",
            )
        return tuple(sorted((by_id[value] for value in values), key=lambda item: item.position))

    @staticmethod
    def _item_versions(
        items: Sequence, supplied: Mapping[str, int] | Sequence[int] | None
    ) -> dict[str, int]:
        if supplied is None:
            return {item.item_id: item.version for item in items}
        if isinstance(supplied, Mapping):
            if set(supplied) != {item.item_id for item in items}:
                raise ManualPreviewError(
                    "expectedItemVersions must cover exactly the selected items",
                    code="malformed_version",
                )
            values = dict(supplied)
        else:
            if isinstance(supplied, (str, bytes)):
                raise ManualPreviewError(
                    "expectedItemVersions must be an object", code="malformed_version"
                )
            try:
                sequence = tuple(supplied)
            except TypeError as error:
                raise ManualPreviewError(
                    "expectedItemVersions must be an object", code="malformed_version"
                ) from error
            if len(sequence) != len(items):
                raise ManualPreviewError(
                    "expectedItemVersions must cover exactly the selected items",
                    code="malformed_version",
                )
            values = {item.item_id: sequence[index] for index, item in enumerate(items)}
        for item_id, value in values.items():
            ManualOrganizePreviewService._positive_version(
                value, f"expectedItemVersions[{item_id}]"
            )
        return values

    def _source_history_document(self, source) -> dict[str, object] | None:
        """The bounded server-generated history warning for one selected source.

        Slice 47 RO-6: the applicable latest formal organizing outcome of this
        exact source version is projected into the existing summary when it is
        ``failed``/``partial`` — its result facts (recorded time, possible
        target, completed steps, uncertain effects) stay bounded and
        secret-free, and an unknown effect says so instead of claiming the
        system has verified anything.  A history read failure is fail-closed:
        the item is refused with a retry next action instead of silently
        treating the source as history-free.  This projection is read-only:
        zero Provider calls, zero Storage mutation, and it never creates or
        overwrites a formal organizing outcome.
        """

        try:
            history = latest_applicable_outcome(
                self._repository,
                storage_id=source.storage_id,
                source_path=source.path,
                storage_path=source.path,
                resource_library_id=source.resource_library_id,
                source_fingerprint=source.fingerprint,
                source_version=stored_source_version_evidence(source.fingerprint_evidence),
            )
        except Exception as error:  # noqa: BLE001 - one bounded fail-closed refusal
            raise ManualPreviewUnavailable(
                "this source's organizing history could not be read",
                next_action=(
                    "retry the Preview after the runtime database is readable again; "
                    "the source is never processed on an unreadable history"
                ),
                details={"storageId": source.storage_id, "reason": type(error).__name__},
            ) from error
        if history is None or not history.excludes_automatically:
            return None
        return {
            "status": history.status,
            "recordedAt": history.recorded_at,
            "destinationStorageId": history.destination_storage_id,
            "destinationPath": history.destination_path,
            "completedOperations": list(history.completed_operations),
            "uncertainEffects": list(history.uncertain_effects),
            "effectCertainty": history.effect_certainty,
            "versionApplicable": history.version_applicable,
            "warning": history.warning(),
        }

    def _source_admission_outcome(self, item, error: ManualPreviewError) -> _PreviewOutcome:
        stale_codes = {"source_missing", "source_stale", "source_not_ready", "source_unverified"}
        status = (
            ManualPreviewItemStatus.STALE
            if error.code in stale_codes
            else ManualPreviewItemStatus.UNAVAILABLE
            if error.status >= 500
            else ManualPreviewItemStatus.BLOCKED
        )
        plan = self._source_failure_plan(item, error)
        return _PreviewOutcome(
            status,
            plan=plan,
            plan_fingerprint=_fingerprint(plan),
            error=preview_error(error),
            next_action=error.next_action,
        )

    @staticmethod
    def _source_failure_plan(item, error: ManualPreviewError) -> dict[str, object]:
        return {
            "source": item.source.document(),
            "recognitionType": item.choice.recognition_type_id,
            "policies": {
                "recognitionTypePolicyId": item.choice.recognition_type_id,
                "metadataPolicyId": None,
                "namingPolicyId": item.choice.naming_policy_id,
                "classificationPolicyId": item.choice.classification_policy_id,
                "organizePolicyId": item.choice.organize_policy_id,
            },
            "analysis": {
                "stage": "source_admission",
                "status": "unavailable" if error.status >= 500 else "blocked",
                "error": safe_manual_error(error, "current source admission failed"),
            },
            "destination": None,
            "operation": None,
            "attachments": [],
            "executionPlan": None,
            "capabilities": {
                "verdict": "not_determined",
                "required": [],
                "declared": [],
                "missing": [],
            },
            "conflicts": [],
            "warnings": [],
            "planStatus": "invalid",
            "zeroMutation": True,
            "executionState": "not_available_in_this_task",
            "bounded": True,
            "deterministic": True,
        }

    def _validate_choice(self, intent, choice: ManualChoice, record) -> None:
        validator = getattr(self._intent_service, "_validate_choice", None)
        if callable(validator):
            validator(choice, intent.options, record)
            return
        if choice.recognition_type_id not in intent.options.option_maps()["recognitionType"]:
            raise ManualIntentError(
                "manual RecognitionType is not configured", code="choice_disabled"
            )

    def _input_state(self, intent, item, record) -> dict[str, object]:
        source = (
            record
            if isinstance(record, ManualSourceIdentity)
            else ManualSourceIdentity.from_file_record(record)
        )
        source_evidence = self._source_evidence_versions(source)
        reviews = self._review_versions(source)
        conflicts = self._conflict_versions(source)
        return {
            "source": source,
            "sourceFingerprint": source.fingerprint or _fingerprint(source.document()),
            "sourceEvidenceVersions": source_evidence,
            "reviewVersions": reviews,
            "conflictVersions": conflicts,
            "inputFingerprint": self._input_fingerprint(
                intent, item, source, source_evidence, reviews, conflicts
            ),
        }

    @staticmethod
    def _input_fingerprint(
        intent: ManualOrganizeIntent,
        item: ManualIntentItem,
        source: ManualSourceIdentity,
        source_evidence: tuple[dict[str, object], ...],
        reviews: tuple[dict[str, object], ...],
        conflicts: tuple[dict[str, object], ...],
    ) -> str:
        return _fingerprint(
            {
                "source": source.document(),
                "choice": item.choice.document(),
                "intentVersion": intent.version,
                "itemVersion": item.version,
                "configurationSnapshotId": intent.snapshot_id,
                "configurationSnapshotDigest": intent.snapshot_digest,
                "sourceEvidenceVersions": source_evidence,
                "reviewVersions": reviews,
                "conflictVersions": conflicts,
            }
        )

    def _source_evidence_versions(
        self, source: ManualSourceIdentity
    ) -> tuple[dict[str, object], ...]:
        values: list[dict[str, object]] = []
        if source.occurrence_id is not None and source.fingerprint is not None:
            values.append(
                {
                    "kind": "source_occurrence",
                    "occurrenceId": source.occurrence_id,
                    "fingerprint": source.fingerprint,
                    "algorithm": source.fingerprint_algorithm,
                    "state": source.occurrence_state,
                    "evidence": source.fingerprint_evidence or {},
                }
            )
        method = getattr(self._repository, "list_evidence_for_source", None)
        if callable(method):
            try:
                evidence = tuple(method(source.storage_id, source.path, limit=100))
            except Exception as error:
                return ({"kind": "evidence", "available": False, "reason": type(error).__name__},)
            for value in evidence[:MAX_MANUAL_PREVIEW_ITEMS]:
                values.append(
                    {
                        "kind": "pipeline_evidence",
                        "id": _bounded(getattr(value, "evidence_id", None)),
                        "capturedAt": _iso(getattr(value, "captured_at", None)),
                        "outcome": _bounded(getattr(value, "outcome", None)),
                        "configurationSnapshotId": _bounded(
                            getattr(value, "configuration_snapshot_id", None)
                        ),
                        "configurationSnapshotDigest": _bounded(
                            getattr(value, "configuration_snapshot_digest", None)
                        ),
                        "digest": _fingerprint(_safe_document(value)),
                    }
                )
        result_method = getattr(self._repository, "list_results_for_source", None)
        if callable(result_method):
            try:
                results = tuple(result_method(source.storage_id, source.path, limit=100))
            except Exception as error:
                values.append(
                    {"kind": "result", "available": False, "reason": type(error).__name__}
                )
            else:
                values.extend(
                    {
                        "kind": "result",
                        "id": _bounded(getattr(value, "result_id", None)),
                        "createdAt": _iso(getattr(value, "created_at", None)),
                        "status": _bounded(getattr(value, "status", None)),
                        "digest": _fingerprint(_safe_document(value)),
                    }
                    for value in results[:MAX_MANUAL_PREVIEW_ITEMS]
                )
        return tuple(
            sorted(
                values,
                key=lambda value: (
                    str(value.get("kind")),
                    str(value.get("id")),
                    str(value.get("digest")),
                ),
            )
        )

    def _review_versions(self, source: ManualSourceIdentity) -> tuple[dict[str, object], ...]:
        method = getattr(self._repository, "list_file_review_links", None)
        if not callable(method):
            return ()
        try:
            links = tuple(method(source.storage_id, source.path, limit=100))
        except Exception as error:
            return ({"available": False, "reason": type(error).__name__},)
        values = [
            {
                "kind": _bounded(getattr(value, "kind", None)),
                "reviewId": _bounded(getattr(value, "review_id", None)),
                "status": _bounded(getattr(value, "status", None)),
                "taskId": _bounded(getattr(value, "task_id", None)),
                "itemId": _bounded(getattr(value, "item_id", None)),
            }
            for value in links[:MAX_MANUAL_PREVIEW_ITEMS]
        ]
        return tuple(
            sorted(
                values,
                key=lambda value: (str(value.get("kind")), str(value.get("reviewId"))),
            )
        )

    def _conflict_versions(self, source: ManualSourceIdentity) -> tuple[dict[str, object], ...]:
        method = getattr(self._repository, "list_confirmations", None)
        if not callable(method):
            return ()
        try:
            values = tuple(method(limit=1000))
        except Exception as error:
            return ({"available": False, "reason": type(error).__name__},)
        result = []
        for value in values:
            if (
                getattr(value, "source_storage_id", None) != source.storage_id
                or getattr(value, "source_path", None) != source.path
            ):
                continue
            result.append(
                {
                    "kind": "conflict",
                    "confirmationId": _bounded(getattr(value, "confirmation_id", None)),
                    "status": _bounded(getattr(value, "status", None)),
                    "configuredStrategy": _bounded(getattr(value, "configured_strategy", None)),
                    "selectedStrategy": _bounded(getattr(value, "selected_strategy", None)),
                    "proposedDestinationPath": _bounded(
                        getattr(value, "proposed_destination_path", None)
                    ),
                    "updatedAt": _iso(getattr(value, "updated_at", None)),
                    "overwriteAuthorized": bool(getattr(value, "overwrite_authorized", False)),
                }
            )
            if len(result) >= MAX_MANUAL_PREVIEW_ITEMS:
                break
        return tuple(sorted(result, key=lambda value: str(value.get("confirmationId"))))

    def _load_runtime(self, snapshot_id: str, snapshot_digest: str):
        if self._runtime_resolver is not None:
            try:
                try:
                    runtime = self._runtime_resolver(snapshot_id, snapshot_digest)
                except TypeError:
                    runtime = self._runtime_resolver()
            except ManualPreviewError:
                raise
            except Exception as error:
                raise ManualPreviewUnavailable(
                    "the pinned Active configuration snapshot is unavailable or unreadable",
                    details={"snapshotId": snapshot_id, "reason": type(error).__name__},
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
            except ManualPreviewError:
                raise
            except Exception as error:
                raise ManualPreviewUnavailable(
                    "the pinned Active configuration snapshot is unavailable or unreadable",
                    details={"snapshotId": snapshot_id, "reason": type(error).__name__},
                ) from error
        elif self._configuration is not None:
            runtime = self._configuration
        else:
            raise ManualPreviewUnavailable(
                "manual Preview runtime configuration is unavailable",
                details={"snapshotId": snapshot_id},
            )
        if isinstance(runtime, Mapping) or not hasattr(runtime, "strategy"):
            raise ManualPreviewUnavailable(
                "manual Preview requires a normalized managed runtime snapshot",
                details={"snapshotId": snapshot_id},
            )
        authority = getattr(runtime, "configuration_authority", "MANAGED")
        runtime_id = getattr(runtime, "configuration_snapshot_id", None)
        runtime_digest = getattr(runtime, "configuration_snapshot_digest", None)
        if authority != "MANAGED" or runtime_id != snapshot_id or runtime_digest != snapshot_digest:
            raise ManualPreviewUnavailable(
                "manual Preview cannot use a draft, JSON bootstrap, or later Active configuration",
                details={"snapshotId": snapshot_id, "authority": authority},
            )
        return runtime

    def _create_storages(self, runtime, ids: set[str]) -> dict[str, Storage]:
        if self._storage_factory is not None:
            try:
                values = self._storage_factory(runtime, ids)
            except TypeError:
                values = self._storage_factory(ids)
            result = dict(values)
        elif callable(getattr(runtime, "create_storages", None)):
            result = dict(runtime.create_storages(external=self._storages, storage_ids=ids))
        else:
            result = dict(self._storages)
        missing = sorted(ids.difference(result))
        if missing:
            raise ManualPreviewUnavailable(
                "a configured Storage required by the exact Preview is unavailable",
                details={"storageIds": missing},
            )
        return result

    @staticmethod
    def _guarded_storage(
        storages: Mapping[str, Storage], storage_id: str
    ) -> PreviewReadOnlyStorage:
        try:
            storage = storages[storage_id]
        except KeyError as error:
            raise ManualPreviewUnavailable(
                f"Storage {storage_id!r} is unavailable", details={"storageId": storage_id}
            ) from error
        if storage is None or getattr(storage, "storage_id", storage_id) != storage_id:
            raise ManualPreviewUnavailable(
                "the selected Storage adapter does not match the pinned authority",
                details={"storageId": storage_id},
            )
        return PreviewReadOnlyStorage(storage)

    def _persist_create(self, preview):
        method = getattr(self._repository, "create_manual_preview", None)
        if not callable(method):
            raise ManualPreviewUnavailable("manual Preview persistence is unavailable")
        return method(preview, preview.items)

    @staticmethod
    def _analysis_checkpoint(
        callback: Callable[[str, int, int, int], None] | None,
        phase: str,
        visited_entries: int,
        analysed_items: int,
        total_items: int,
    ) -> None:
        if callback is not None:
            callback(phase, visited_entries, analysed_items, total_items)

    def discard_uncommitted(self, intent_id: str, preview_id: str) -> None:
        """Retire one analyzed plan whose run lost its publication race.

        A Worker that analyzed a frozen manifest may discover at the commit
        boundary that the operator paused, cancelled or handed the run to a
        successor.  That plan was never linked to the run and never entered any
        confirmation, so it must not remain readable as the intent's current
        summary (or as a plan a paused/cancelled run could still reach).  The
        items are marked stale with the truthful reason and the aggregate stops
        being current; nothing is deleted and the exact evidence stays readable
        as history.  An already-current or missing record is left untouched.
        """

        if not isinstance(preview_id, str) or not preview_id.strip():
            return
        value = self._repository.get_manual_preview(preview_id)
        if value is None or not value.current:
            return
        if intent_id and value.intent_id != intent_id:
            return
        reason = "the analysis was not published because the run's control changed first"
        # The retirement is scoped to this exact Preview identity so a newer
        # plan (a successor's link or a continued run's re-analysis) is never
        # affected by the losing owner's cleanup.
        discarder = getattr(self._repository, "discard_manual_preview", None)
        if callable(discarder):
            discarder(preview_id, preview_error(reason), self._clock())
            return
        # A repository without that exact-scope capability (a bounded test
        # double) retires the plan through the item-scoped path only while it is
        # still the intent's latest plan, so a newer plan is never touched.
        latest = self._latest_preview(value.intent_id)
        if latest is None or latest.preview_id != preview_id:
            return
        self._invalidate_items(
            tuple(item.item_id for item in value.items),
            reason,
            intent_id=value.intent_id,
        )

    def _latest_preview(self, intent_id: str):
        method = getattr(self._repository, "get_latest_manual_preview", None)
        if callable(method):
            return method(intent_id)
        method = getattr(self._repository, "list_manual_previews", None)
        if callable(method):
            values = method(intent_id, limit=1)
            return values[0] if values else None
        return None

    def _stale_current_items(self, preview) -> tuple[str, ...]:
        try:
            intent = self._load_intent(preview.intent_id)
        except ManualIntentError:
            return tuple(item.item_id for item in preview.items if item.current)
        current_by_id = {item.item_id: item for item in intent.items}
        stale: list[str] = []
        for item in preview.items:
            if not item.current:
                continue
            current = current_by_id.get(item.item_id)
            if current is None or current.version != item.item_version:
                stale.append(item.item_id)
                continue
            try:
                # Preview freshness is based on durable reviewed inputs.
                # The Worker owns the authoritative live Storage check before
                # any mutation, so an unrelated later directory read does not
                # stale this persisted Preview.
                state = self._input_state(intent, current, current.source)
            except Exception:
                stale.append(item.item_id)
                continue
            if state["inputFingerprint"] == item.input_fingerprint:
                continue
            if self._only_linked_review_changed(intent, current, item, state):
                continue
            stale.append(item.item_id)
        return tuple(stale)

    def _only_linked_review_changed(
        self,
        intent: ManualOrganizeIntent,
        current: ManualIntentItem,
        item: ManualPreviewItem,
        state,
    ) -> bool:
        # Files analysis can publish a native review while building a blocked
        # row. Its own review can advance independently of executable siblings.
        # Compare all other inputs normally, including any other task's review.
        if item.status is not ManualPreviewItemStatus.BLOCKED or not isinstance(item.plan, dict):
            return False
        linked_item_id = item.plan.get("problemTaskItemId")
        if not isinstance(linked_item_id, str) or not linked_item_id:
            return False

        def other_reviews(reviews):
            return tuple(review for review in reviews if review.get("itemId") != linked_item_id)

        def other_conflicts(conflicts, reviews):
            linked_conflicts = {
                review.get("reviewId")
                for review in reviews
                if review.get("itemId") == linked_item_id
                and review.get("kind") == "conflict"
                and isinstance(review.get("reviewId"), str)
            }
            return tuple(
                conflict
                for conflict in conflicts
                if conflict.get("confirmationId") not in linked_conflicts
            )

        reviews = state["reviewVersions"]
        if other_reviews(reviews) != other_reviews(item.review_versions) or other_conflicts(
            state["conflictVersions"], reviews
        ) != other_conflicts(item.conflict_versions, item.review_versions):
            return False
        return item.input_fingerprint == self._input_fingerprint(
            intent,
            current,
            state["source"],
            state["sourceEvidenceVersions"],
            item.review_versions,
            item.conflict_versions,
        )

    def _invalidate_items(
        self, item_ids: Sequence[str], reason: str, *, intent_id: str | None = None
    ) -> None:
        if not item_ids:
            return
        method = getattr(self._repository, "mark_manual_preview_items_stale", None)
        if callable(method):
            method(intent_id, tuple(item_ids), preview_error(reason), self._clock())

    @staticmethod
    def _stale_episode_projection(value):
        stale_ids = tuple(
            item.item_id
            for item in value.items
            if item.current
            and item.status is ManualPreviewItemStatus.PREVIEWED
            and manual_preview_omitted_episode_number(item.plan)
        )
        if stale_ids:
            return ManualOrganizePreviewService._stale_projection(
                value, stale_ids, "旧方案缺少命名所需的季号或集号，请重新分析。"
            )
        return None

    @staticmethod
    def _stale_projection(value, item_ids, reason):
        from dataclasses import replace

        ids = set(item_ids)
        items = tuple(
            replace(
                item,
                status=ManualPreviewItemStatus.STALE if item.item_id in ids else item.status,
                current=False if item.item_id in ids else item.current,
                error=_bounded(reason) if item.item_id in ids else item.error,
                next_action="request a fresh Preview for this item"
                if item.item_id in ids
                else item.next_action,
            )
            for item in value.items
        )
        return replace(value, status=ManualPreviewStatus.STALE, current=False, items=items)

    @staticmethod
    def _aggregate_status(items: Sequence[ManualPreviewItem]) -> ManualPreviewStatus:
        statuses = {item.status for item in items}
        if statuses == {ManualPreviewItemStatus.PREVIEWED}:
            return ManualPreviewStatus.PREVIEWED
        if statuses == {ManualPreviewItemStatus.STALE}:
            return ManualPreviewStatus.STALE
        if statuses == {ManualPreviewItemStatus.UNAVAILABLE}:
            return ManualPreviewStatus.UNAVAILABLE
        if statuses == {ManualPreviewItemStatus.FAILED}:
            return ManualPreviewStatus.FAILED
        if statuses == {ManualPreviewItemStatus.CANCELLED}:
            return ManualPreviewStatus.CANCELLED
        if statuses.intersection(
            {
                ManualPreviewItemStatus.UNAVAILABLE,
                ManualPreviewItemStatus.FAILED,
                ManualPreviewItemStatus.BLOCKED,
                ManualPreviewItemStatus.STALE,
                ManualPreviewItemStatus.TRUNCATED,
            }
        ):
            return (
                ManualPreviewStatus.PARTIAL
                if ManualPreviewItemStatus.PREVIEWED in statuses
                else ManualPreviewStatus.BLOCKED
            )
        return ManualPreviewStatus.PARTIAL

    @staticmethod
    def _aggregate_next_action(items: Sequence[ManualPreviewItem]) -> str:
        if all(item.status is ManualPreviewItemStatus.PREVIEWED for item in items):
            return "inspect each exact plan; authorize selected items for execution"
        return "inspect each item; resolve its stated blocker or request a fresh Preview"


def _iso(value: object) -> str | None:
    return value.isoformat() if isinstance(value, datetime) else _bounded(value, 64)


# Compatibility names for adapters that expose the shorter manual Preview
# terminology while retaining one shared application implementation.
ManualPreviewService = ManualOrganizePreviewService
CurrentSourcePreviewService = ManualOrganizePreviewService
