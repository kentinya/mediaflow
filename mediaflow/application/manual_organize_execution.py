"""Exact reviewed-plan manual organization execution boundary.

This service owns admission and durable orchestration, while
``OrganizerExecutor`` remains the only component allowed to invoke mutating
Storage methods.  It never accepts a source path, destination or operation
from the request; those values are reconstructed from the persisted Preview
document and checked against the pinned runtime snapshot.
"""

from __future__ import annotations

import hashlib
import json
import posixpath
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from urllib.parse import quote, urlencode
from uuid import uuid4

from mediaflow.application.mutation_paths import (
    mutation_paths_conflict,
    plan_mutation_paths,
    result_mutation_paths,
    unverified_cleanup_paths,
)
from mediaflow.application.organizer import OrganizerExecutor
from mediaflow.application.processing_checkpoint import ProcessingCheckpointService
from mediaflow.domain.manual_execution import (
    MANUAL_EXECUTION_PERMISSION,
    MAX_MANUAL_EXECUTION_ITEMS,
    ManualExecution,
    ManualExecutionAuthorization,
    ManualExecutionAuthorizationAudit,
    ManualExecutionAuthorizationStatus,
    ManualExecutionEffect,
    ManualExecutionError,
    ManualExecutionItem,
    ManualExecutionItemStatus,
    ManualExecutionScopeItem,
    ManualExecutionStatus,
)
from mediaflow.domain.manual_organize import MAX_MANUAL_ID_LENGTH
from mediaflow.domain.manual_organize_preview import (
    ManualOrganizePreview,
    ManualPreviewItemStatus,
    manual_preview_plan_problem,
)
from mediaflow.domain.manual_safety import (
    contains_manual_secret,
    redact_manual_value,
    safe_manual_error,
)
from mediaflow.domain.media_discovery import DiscoveryStatus
from mediaflow.domain.metadata import MediaIdentity, MediaType
from mediaflow.domain.organizer import (
    AttachmentPlan,
    AttachmentType,
    DirectoryCleanupMode,
    DirectoryCleanupPolicy,
    ExecutionEffectCertainty,
    ExecutionResult,
    ExecutionStatus,
    OrganizeOperationType,
    OrganizePlan,
    PlanOperation,
    PlanStatus,
    RollbackPolicy,
    StorageLocation,
)
from mediaflow.domain.source_evidence import OccurrenceState, source_fingerprint
from mediaflow.domain.storage import StorageEntry, StorageEntryType, StorageError, StorageErrorCode
from mediaflow.domain.task_persistence import (
    SETTLED_TASK_FLOW_STATUSES,
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    RunDisplayContext,
    TaskItemStatus,
    task_item_counts,
    task_work_status,
)
from mediaflow.domain.task_scheduling import (
    TaskMachineStage,
    TaskQueueFull,
    TaskQueueState,
    TaskSchedulingState,
    TaskTrigger,
    require_capacity,
)

_MAX_TEXT = 512
_MAX_TTL_SECONDS = 900
_MAX_EFFECTS = 256
_CLAIM_LEASE_SECONDS = 300.0
_TERMINAL_ITEM_STATUSES = frozenset(
    {
        ManualExecutionItemStatus.SUCCESS,
        ManualExecutionItemStatus.SKIPPED,
        ManualExecutionItemStatus.FAILED,
        ManualExecutionItemStatus.PARTIAL,
        ManualExecutionItemStatus.CANCELLED,
    }
)
_TERMINAL_EXECUTION_STATUSES = frozenset(
    {
        ManualExecutionStatus.COMPLETED,
        ManualExecutionStatus.PARTIAL_SUCCESS,
        ManualExecutionStatus.FAILED,
        ManualExecutionStatus.CANCELLED,
    }
)

#: The bounded, secret-free outcome recorded when one organizing attempt ended
#: on a technical stop (the pass raised while the item held a mutation boundary)
#: and never published its own Result.  The wording states the honest facts —
#: the attempt ended, no result was recorded, the actual effect is unknown —
#: without asserting a remote Storage outcome or inviting a replay.  The Task
#: kernel's retirement and the execution-item projection share one wording so
#: the same attempt never carries two stories about its own end.
TECHNICAL_STOP_ITEM_ERROR = (
    "the organizing attempt ended on a technical stop; no result was recorded "
    "and the actual effect is unknown"
)
#: Effect certainties that keep their exact paths protected for the rest of one
#: confirmed batch: the request may have reached Storage and its outcome is not
#: proved by this process.
_UNPROVED_EFFECT_CERTAINTIES = frozenset(
    {
        ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED.value,
        ExecutionEffectCertainty.UNKNOWN.value,
    }
)
_CONCURRENT_PREFLIGHT_ERROR_CODES = frozenset(
    {
        "attachment_source_missing",
        "conflict_changed",
        "destination_changed",
        "source_changed",
        "source_missing",
        "source_stale",
    }
)


def _display_library_name(libraries: Mapping[str, object], library_id: str) -> str | None:
    """The bounded display name of one pinned-runtime library, if it is known."""

    if not library_id:
        return None
    for candidate in (library_id, library_id.removeprefix("media:")):
        library = libraries.get(candidate)
        name = str(getattr(library, "name", "") or "").strip()
        if name:
            return name
    return None


def _relative_display_path(value: str) -> bool:
    """Whether one persisted path is provably relative (never a host root)."""

    return (
        bool(value)
        and not value.startswith(("/", "\\", "~"))
        and not re.match(r"^[A-Za-z]:", value)
    )


def _common_relative_path(paths: Sequence[str]) -> str | None:
    """The common library-relative path shared by every selected source."""

    usable = [path for path in paths if _relative_display_path(path)]
    if not usable:
        return None
    if len(usable) == 1:
        return usable[0]
    try:
        return posixpath.commonpath(usable) or None
    except ValueError:
        return None


@dataclass(frozen=True)
class _AuthorityPreflight:
    allow_overwrite: bool
    allow_source_cleanup: bool


@dataclass(frozen=True)
class ManualExecutionSettlement:
    """The exact durable projection of one settled execution boundary.

    ``items`` contains only the execution items whose status changes.  A
    completed/successful sibling is deliberately left out so the same Task and
    its recorded Result/attachment effects stay history; the caller publishes
    these rows together with the Task's own settlement.  The two legitimate
    projections are an accepted cancellation and the technical-stop close of
    one pass whose calls already returned while its Result publication failed.
    """

    execution: ManualExecution
    items: tuple[ManualExecutionItem, ...]


class ManualOrganizeExecutionService:
    """Authorize, admit and execute only the current exact Preview scope."""

    MAX_ITEMS = MAX_MANUAL_EXECUTION_ITEMS

    def __init__(
        self,
        repository,
        preview_service,
        intent_service=None,
        *,
        configuration_service=None,
        runtime_resolver=None,
        configuration=None,
        storages: Mapping[str, object] | None = None,
        storage_factory=None,
        executor: OrganizerExecutor | None = None,
        checkpoint_service: ProcessingCheckpointService | None = None,
        clock=lambda: datetime.now(UTC),
        maximum_ttl_seconds: int = _MAX_TTL_SECONDS,
        max_items: int = MAX_MANUAL_EXECUTION_ITEMS,
    ) -> None:
        if isinstance(maximum_ttl_seconds, bool) or not isinstance(maximum_ttl_seconds, int):
            raise ValueError("manual execution maximum TTL must be an integer")
        if not 1 <= maximum_ttl_seconds <= _MAX_TTL_SECONDS:
            raise ValueError("manual execution maximum TTL must be between 1 and 900 seconds")
        if isinstance(max_items, bool) or not 1 <= max_items <= MAX_MANUAL_EXECUTION_ITEMS:
            raise ValueError(
                f"manual execution item limit must be between 1 and {MAX_MANUAL_EXECUTION_ITEMS}"
            )
        self._repository = repository
        self._preview_service = preview_service
        self._intent_service = intent_service or getattr(preview_service, "_intent_service", None)
        self._configuration_service = configuration_service or getattr(
            preview_service, "_configuration_service", None
        )
        self._runtime_resolver = runtime_resolver or getattr(
            preview_service, "_runtime_resolver", None
        )
        self._configuration = configuration or getattr(preview_service, "_configuration", None)
        self._storages = dict(storages or getattr(preview_service, "_storages", {}) or {})
        self._storage_factory = storage_factory or getattr(
            preview_service, "_storage_factory", None
        )
        self._executor = executor or OrganizerExecutor()
        self._checkpoint_service = checkpoint_service or ProcessingCheckpointService(
            repository, snapshot_validator=self._validate_checkpoint_snapshot
        )
        self._clock = clock
        self._maximum_ttl_seconds = maximum_ttl_seconds
        self._max_items = max_items
        self._scheduling_capacity_resolver: Callable[[], int] | None = None

    @property
    def repository(self):
        return self._repository

    def bind_scheduling_capacity(self, resolver: Callable[[], int]) -> None:
        """Bind the current system-owned organizing allowance.

        The execution keeps the reviewed Preview's immutable runtime pin for
        policies, Storage authority and the admitted Task.  Re-entering the
        shared scheduling queue, however, is new machine work: it must use the
        *current* Active system setting rather than the allowance that happened
        to be published when the summary was prepared.  The API composition
        root binds this to its refreshed runtime binding, so every normal
        confirmation and every same-Task continuation uses one authority.
        """

        if not callable(resolver):
            raise ValueError("scheduling capacity resolver must be callable")
        self._scheduling_capacity_resolver = resolver

    def _current_scheduling_capacity(self) -> int | None:
        """The current Active allowance, or ``None`` when no authority is bound.

        A missing resolver is never replaced with the reviewed Preview's pinned
        value: an adopted kernel Task then refuses admission through the
        repository's existing unavailable-capacity answer.  A bound resolver
        that fails or returns an invalid value is likewise a fail-closed
        refusal with an explicit next action, never a silent fallback.
        """

        resolver = self._scheduling_capacity_resolver
        if resolver is None:
            return None
        try:
            value = resolver()
        except Exception as error:  # noqa: BLE001 - fail closed on unreadable authority
            raise ManualExecutionError(
                "the current system Task scheduling capacity is unavailable",
                code="capacity_unavailable",
                status=503,
                next_action=(
                    "restore the current Active system runtime settings, then confirm "
                    "this same summary again"
                ),
            ) from error
        try:
            return require_capacity(value)
        except ValueError as error:
            raise ManualExecutionError(
                "the current system Task scheduling capacity is invalid",
                code="capacity_unavailable",
                status=503,
                next_action=(
                    "correct the current Active system runtime settings, then confirm "
                    "this same summary again"
                ),
            ) from error

    def authorize(
        self,
        preview_id: str,
        item_ids: Sequence[str],
        *,
        expected_intent_version: int | None = None,
        expected_item_versions: Mapping[str, int] | Sequence[int] | None = None,
        snapshot_id: str | None = None,
        snapshot_digest: str | None = None,
        actor: str,
        permission: str = "execute_manual_organize",
        confirmation: bool,
        allow_overwrite: bool = False,
        allow_source_cleanup: bool = False,
        ttl_seconds: int | None = None,
        note: str | None = None,
    ) -> ManualExecutionAuthorization:
        actor = self._actor(actor)
        permission = self._permission(permission)
        self._require_confirmation(confirmation)
        self._require_bool(allow_overwrite, "allowOverwrite")
        self._require_bool(allow_source_cleanup, "allowSourceCleanup")
        ttl = self._ttl(ttl_seconds)
        if note is not None and (
            not isinstance(note, str)
            or not note.strip()
            or len(note) > _MAX_TEXT
            or "\x00" in note
            or contains_manual_secret(note)
        ):
            raise ManualExecutionError("execution note is invalid", code="invalid_note")
        preview = self._preview(preview_id)
        selected = self._select_preview_items(preview, item_ids)
        self._assert_files_preparation_live(preview)
        self._validate_preview_parent(preview, snapshot_id, snapshot_digest)
        intent = self._intent(preview.intent_id)
        if getattr(intent.status, "value", intent.status) != "open":
            raise ManualExecutionError(
                "the manual intent is not open",
                code="intent_not_open",
                next_action="create a new manual intent from current Files",
            )
        if expected_intent_version is not None:
            self._positive_version(expected_intent_version, "expectedVersion")
            if expected_intent_version != preview.intent_version:
                raise ManualExecutionError(
                    "the reviewed intent version is stale",
                    code="intent_stale",
                    next_action="reload the current Preview and request a fresh authorization",
                )
        versions = self._versions(selected, expected_item_versions)
        scopes: list[ManualExecutionScopeItem] = []
        for item in selected:
            if not item.current or item.status.value != "previewed" or item.plan is None:
                raise ManualExecutionError(
                    "a selected Preview item is not executable",
                    code="item_blocked",
                    next_action=item.next_action,
                    details={"itemId": item.item_id, "status": item.status.value},
                )
            if item.plan_fingerprint is None or item.truncated:
                raise ManualExecutionError(
                    "a selected Preview item does not contain a complete exact plan",
                    code="plan_unavailable",
                    next_action="request a fresh untruncated Preview for this item",
                    details={"itemId": item.item_id},
                )
            if item.plan_fingerprint != _fingerprint(item.plan):
                raise ManualExecutionError(
                    "the persisted Preview plan fingerprint does not match its content",
                    code="plan_stale",
                    next_action="request a fresh exact Preview for this item",
                    details={"itemId": item.item_id},
                )
            if versions[item.item_id] != item.item_version:
                raise ManualExecutionError(
                    "a selected Preview item version is stale",
                    code="item_stale",
                    next_action="reload the current intent and request a fresh Preview",
                    details={"itemId": item.item_id},
                )
            self._validate_plan_authority(item.plan, allow_overwrite, allow_source_cleanup)
            scopes.append(
                ManualExecutionScopeItem(
                    item.item_id,
                    item.preview_item_id,
                    item.item_version,
                    item.source_fingerprint,
                    item.plan_fingerprint,
                    item.source,
                    item.choice,
                )
            )
        runtime = self._load_runtime(
            preview.configuration_snapshot_id, preview.configuration_snapshot_digest
        )
        storage_ids = set()
        for item in selected:
            storage_ids.update(self._plan_storage_ids(item.plan))
        storages = self._create_storages(runtime, storage_ids)
        preflight_authority = _AuthorityPreflight(
            allow_overwrite=allow_overwrite,
            allow_source_cleanup=allow_source_cleanup,
        )
        for item in selected:
            plan = self._plan_from_document(item.plan, item, runtime)
            self._validate_runtime_policy(plan, item, runtime)
            self._validate_current_storage(plan, item, preflight_authority, storages)
        now = self._clock()
        value = ManualExecutionAuthorization(
            str(uuid4()),
            preview.preview_id,
            preview.intent_id,
            preview.intent_version,
            preview.configuration_snapshot_id,
            preview.configuration_snapshot_digest,
            actor,
            permission,
            True,
            allow_overwrite,
            allow_source_cleanup,
            tuple(scopes),
            now,
            now + timedelta(seconds=ttl),
            note=note,
        )
        creator = getattr(self._repository, "create_manual_execution_authorization", None)
        if not callable(creator):
            raise ManualExecutionError(
                "manual execution authorization persistence is unavailable",
                code="execution_unavailable",
                status=503,
            )
        creator(value)
        return value

    issue_authorization = authorize
    authorize_preview = authorize

    def begin_web_execution(
        self,
        preview_id: str,
        item_ids: Sequence[str],
        *,
        expected_intent_version: int,
        actor: str,
        permission: str = "execute_manual_organize",
        confirmation: bool,
        allow_overwrite: bool = False,
        allow_source_cleanup: bool = False,
        preparation_id: str | None = None,
    ) -> ManualExecution:
        """Serve one meaningful Web Execute action with server-held authority.

        The browser never receives, submits, persists or logs an execution
        token, a digest or an authorization identifier.  This boundary creates
        the short-lived one-shot authority on the server for the exact reviewed
        Preview, selected item set, pinned configuration and item versions and
        allowed effects, then consumes it through atomic admission.  A repeated
        or concurrent submission of the same reviewed work resolves to that one
        durable execution instead of creating a second Task or mutation
        attempt.  A submission that was already confirmed before the current
        Task kernel (a pre-change execution with its own unfinished Task and no
        scheduling row) resolves to that same execution as well, and that exact
        original Task is re-registered for the Worker in the same boundary.
        """

        actor = self._actor(actor)
        permission = self._permission(permission)
        self._require_confirmation(confirmation)
        self._require_bool(allow_overwrite, "allowOverwrite")
        self._require_bool(allow_source_cleanup, "allowSourceCleanup")
        preview = self._durable_preview(preview_id)
        existing = self._existing_reviewed_submission(
            preview,
            item_ids,
            expected_intent_version=expected_intent_version,
            actor=actor,
            permission=permission,
            allow_overwrite=allow_overwrite,
            allow_source_cleanup=allow_source_cleanup,
        )
        if existing is not None and existing.status is ManualExecutionStatus.ADMITTED:
            # A lost-response repeat or a concurrent resubmission of the same
            # exact confirmed work is answered by that same unstarted work.  It
            # never mints a fresh one-shot authority, a second Task or a second
            # execution.  A started or finished execution keeps the ordinary
            # authorization revalidation and is never replayed.
            return self._continue_confirmed_execution(existing)

        authority = self.authorize(
            preview_id,
            item_ids,
            expected_intent_version=expected_intent_version,
            expected_item_versions=None,
            actor=actor,
            permission=permission,
            confirmation=confirmation,
            allow_overwrite=allow_overwrite,
            allow_source_cleanup=allow_source_cleanup,
        )
        try:
            return self.admit(
                authority.authorization_id,
                actor=actor,
                permission=permission,
                confirmation=True,
                preparation_id=preparation_id,
            )
        except ManualExecutionError as error:
            existing = self._existing_admitted_execution(authority, error)
            # A repeated or concurrent submission must not leave a second live
            # one-shot credential behind when its work was never admitted.
            self._revoke_unused_authority(authority, error)
            if existing is None:
                raise
            return existing

    execute_web = begin_web_execution
    web_execute = begin_web_execution

    def _existing_reviewed_submission(
        self,
        preview: ManualOrganizePreview,
        item_ids: Sequence[str],
        *,
        expected_intent_version: int | None,
        actor: str,
        permission: str,
        allow_overwrite: bool,
        allow_source_cleanup: bool,
    ) -> ManualExecution | None:
        """The durable execution already admitted for this exact submission.

        A confirmation can only be folded into existing work when that work
        reviewed the same Preview, intent version, pin, exact selected item set,
        per-item versions and fingerprints, principal and destructive
        authority.  The comparison runs against the Preview this submission
        names, so a changed choice or stale version is a different reviewed
        submission and never resolves to older work.
        """

        if (
            isinstance(expected_intent_version, bool)
            or not isinstance(expected_intent_version, int)
            or expected_intent_version < 1
            or expected_intent_version != preview.intent_version
        ):
            return None
        selected = self._select_preview_items(preview, item_ids)
        if any(
            item.plan_fingerprint is None or item.source_fingerprint is None for item in selected
        ):
            return None
        now = self._clock()
        expected = ManualExecutionAuthorization(
            "already-reviewed-submission",
            preview.preview_id,
            preview.intent_id,
            preview.intent_version,
            preview.configuration_snapshot_id,
            preview.configuration_snapshot_digest,
            actor,
            permission,
            True,
            allow_overwrite,
            allow_source_cleanup,
            tuple(
                ManualExecutionScopeItem(
                    item.item_id,
                    item.preview_item_id,
                    item.item_version,
                    item.source_fingerprint,
                    item.plan_fingerprint,
                    item.source,
                    item.choice,
                )
                for item in selected
            ),
            now,
            now + timedelta(seconds=1),
        )
        reader = getattr(self._repository, "list_manual_executions_for_preview", None)
        if not callable(reader):
            return None
        try:
            values = reader(preview.preview_id, limit=MAX_MANUAL_EXECUTION_ITEMS)
        except Exception:
            return None
        for value in values:
            if self._is_equivalent_admitted_execution(value, expected):
                return value
        return None

    def _selection_already_admitted(self, authority: ManualExecutionAuthorization) -> bool:
        """Whether any durable execution already holds a selected Preview item.

        A differently bound (narrower, broader or differently authorized)
        submission never resolves to that other work, but it also must not mint
        a Task before admission can answer the existing admission.  The
        admission transaction then refuses it with its own reason and writes
        nothing.
        """

        reader = getattr(self._repository, "list_manual_executions_for_preview", None)
        if not callable(reader):
            return False
        selected = {scope.item_id for scope in authority.scope}
        try:
            values = reader(authority.preview_id, limit=MAX_MANUAL_EXECUTION_ITEMS)
        except Exception:
            return False
        return any(selected.intersection(value.selected_item_ids) for value in values)

    def _continue_confirmed_execution(
        self, execution: ManualExecution, *, admit_only: bool = True
    ) -> ManualExecution:
        """Continue one already-confirmed execution through the current kernel.

        A pre-change confirmation left its execution ``admitted`` while the
        retired standalone Worker was the only owner: its Task had no
        scheduling row and the analysis discovery was not linked.  That is
        still legal, unstarted V2 work, so the exact original Task is
        re-registered here (one atomic scheduling/status/link write) and the
        Worker executes that same Task, execution, TaskItem, Preview, pin and
        saved decisions.  An execution that already started or finished keeps
        its recorded attempts and effects untouched: only its durable read-back
        is returned, never a replay.
        """

        if not admit_only or execution.status is not ManualExecutionStatus.ADMITTED:
            return execution
        adopter = getattr(self._repository, "adopt_confirmed_manual_execution", None)
        if not callable(adopter):
            return execution
        state_reader = getattr(self._repository, "get_task_scheduling", None)
        if callable(state_reader):
            try:
                if state_reader(execution.task_id) is not None:
                    # Already owned by the current kernel; this is a plain
                    # repeat read-back of that same durable state.
                    return self.get(execution.execution_id)
            except Exception:
                return execution
        capacity = self._current_scheduling_capacity()
        if capacity is None:
            raise ManualExecutionError(
                "the current system Task scheduling capacity is unavailable",
                code="capacity_unavailable",
                status=503,
                next_action=(
                    "restore the current Active system runtime settings, then confirm "
                    "this same summary again"
                ),
            )
        require_capacity(capacity)
        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        discovery = None
        if callable(finder):
            try:
                discovery = finder(execution.intent_id)
            except Exception:  # noqa: BLE001 - an unreadable link keeps the Task adoption
                discovery = None
        now = self._clock()
        scheduling = TaskSchedulingState(
            task_id=execution.task_id,
            queue_state=TaskQueueState.QUEUED,
            admission_trigger=TaskTrigger.MANUAL,
            admission_principal=execution.actor,
            admission_request_id=None,
            created_at=now,
            updated_at=now,
            machine_stage=TaskMachineStage.EXECUTION,
        )
        try:
            return adopter(
                execution.execution_id,
                scheduling=scheduling,
                capacity=capacity,
                now=now,
                discovery_id=(discovery.discovery_id if discovery is not None else None),
                expected_discovery_version=(discovery.version if discovery is not None else None),
            )
        except TaskQueueFull as full:
            raise ManualExecutionError(
                str(full),
                code="capacity_full",
                status=409,
                next_action=(
                    "wait for another organizing Task to finish or wait for a human "
                    "decision, then confirm this same summary again"
                ),
            ) from full
        except Exception as error:  # noqa: BLE001 - the refusal keeps the original work
            raise ManualExecutionError(
                "the already-confirmed work could not be re-registered with the current "
                "Task kernel",
                code="admission_changed",
                status=409,
                next_action=(
                    "inspect the original Task and its execution; nothing was re-executed "
                    "or replayed"
                ),
                details={"reason": type(error).__name__},
            ) from error

    def _existing_admitted_execution(
        self, authority: ManualExecutionAuthorization, error: ManualExecutionError
    ) -> ManualExecution | None:
        """Resolve one repeated submission to its single *exactly equivalent* execution.

        A repeated or concurrent submission may only be folded into an existing
        durable execution when that execution reviewed the *same* principal,
        intent/configuration/item versions and destructive authority over
        *exactly* the same selected item set.  Any narrower, overlapping,
        differently bound or differently authorized request is a different
        reviewed submission: it must fail with its own reason instead of
        silently returning work the operator never selected.  The two
        concurrency outcomes are treated differently on purpose:

        * ``authorization_consumed`` means this request's own one-shot
          authority was consumed, so the linked execution is the exact answer;
        * ``duplicate_execution``/``concurrent_execution`` mean a *different*
          submission won the durable fence first, which is only equivalent when
          the winner persisted the identical reviewed binding.
        """

        code = getattr(error, "code", None)
        if code not in {
            "duplicate_execution",
            "concurrent_execution",
            "authorization_consumed",
        }:
            return None
        return self._equivalent_execution_for_authority(authority)

    def _equivalent_execution_for_authority(
        self, authority: ManualExecutionAuthorization
    ) -> ManualExecution | None:
        """This authority's single *exactly equivalent* durable execution, if any."""

        reader = getattr(self._repository, "list_manual_executions_for_preview", None)
        if not callable(reader):
            return None
        try:
            # The read must cover every disjoint execution the supported
            # Preview size can produce: an exact repeat of the *oldest* of
            # MAX_ITEMS one-item admissions is still the same reviewed
            # submission and must resolve, so this is never truncated to the
            # newest few rows.
            values = reader(authority.preview_id, limit=MAX_MANUAL_EXECUTION_ITEMS)
        except Exception:
            return None
        for value in values:
            if self._is_equivalent_admitted_execution(value, authority):
                return value
        return None

    def _is_equivalent_admitted_execution(
        self, execution: ManualExecution, authority: ManualExecutionAuthorization
    ) -> bool:
        """Prove one durable execution is the same reviewed submission as this authority.

        The permission binding is proved from the persisted one-shot authority
        that admitted the existing execution: a missing, unlinked or
        differently authorized record fails closed instead of resolving.
        """

        if not isinstance(execution, ManualExecution):
            return False
        authorization = self._execution_authorization_for_replay(execution)
        if (
            authorization is None
            or authorization.permission != authority.permission
            or authorization.actor != authority.actor
            or authorization.preview_id != authority.preview_id
        ):
            return False
        selected = {scope.item_id for scope in authority.scope}
        if not selected:
            return False
        if set(execution.selected_item_ids) != selected:
            return False
        if execution.preview_id != authority.preview_id:
            return False
        if execution.intent_id != authority.intent_id:
            return False
        if execution.intent_version != authority.intent_version:
            return False
        if execution.configuration_snapshot_id != authority.configuration_snapshot_id:
            return False
        if execution.configuration_snapshot_digest != authority.configuration_snapshot_digest:
            return False
        if execution.actor != authority.actor:
            return False
        if execution.allow_overwrite != authority.allow_overwrite:
            return False
        if execution.allow_source_cleanup != authority.allow_source_cleanup:
            return False
        scopes = {scope.item_id: scope for scope in authority.scope}
        if {item.item_id for item in execution.items} != selected:
            return False
        for item in execution.items:
            scope = scopes[item.item_id]
            if (
                item.preview_item_id != scope.preview_item_id
                or item.item_version != scope.item_version
                or item.source_fingerprint != scope.source_fingerprint
                or item.plan_fingerprint != scope.plan_fingerprint
            ):
                return False
        return True

    def _execution_authorization_for_replay(
        self, execution: ManualExecution
    ) -> ManualExecutionAuthorization | None:
        """Load the exact persisted authority that admitted one execution."""

        if execution.authorization_id is None:
            return None
        getter = getattr(self._repository, "get_manual_execution_authorization", None)
        if not callable(getter):
            return None
        try:
            authorization = getter(execution.authorization_id)
        except Exception:
            return None
        if authorization is None or authorization.execution_id != execution.execution_id:
            return None
        return authorization

    def _assert_files_preparation_live(self, preview) -> None:
        """Refuse a Files summary whose linked organizing flow has ended.

        PATCH-20261109-3: a Files admission owns its durable organizing Task
        before business readiness, and the confirmation adopts exactly that
        Task.  Once the Task's *flow* reached a terminal status — failed,
        cancelled or completed — the whole preparation and its summary lost
        every execution eligibility: the adoption would otherwise return
        ``None`` and a stale page, an old authorization or a late confirmation
        could silently mint a second Task beside the ended one, reopening work
        the flow already gave up.  Both the authorization boundary and the
        consume/admission boundary therefore judge the same durable flow fact
        the repository's source ownership reads judge.

        The refusal explains that this work has ended, keeps the recorded
        evidence untouched and points at the ordinary Files re-organize path.
        A summary without a linked Files run (the ordinary manual API/CLI
        intent path) and a recovery preparation keep their own existing
        semantics and are never governed here; an unreadable linked state fails
        closed with a bounded read-failure answer instead of being treated as
        either "eligible" or "ended".
        """

        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        if not callable(finder):
            return
        try:
            discovery = finder(preview.intent_id)
        except Exception as error:  # noqa: BLE001 - a bounded read failure is never eligibility
            raise ManualExecutionError(
                "the linked Files organizing work could not be read; nothing was admitted",
                code="eligibility_unreadable",
                next_action=(
                    "refresh and read the preparation again; the current durable state "
                    "decides the next action"
                ),
                status=503,
            ) from error
        if discovery is None:
            return
        task_id = getattr(discovery, "organize_task_id", None)
        if not isinstance(task_id, str) or not task_id:
            return
        reader = getattr(self._repository, "get_task", None)
        if not callable(reader):
            return
        try:
            task = reader(task_id)
        except Exception as error:  # noqa: BLE001 - a bounded read failure is never eligibility
            raise ManualExecutionError(
                "the linked organizing Task could not be read; nothing was admitted",
                code="eligibility_unreadable",
                next_action=(
                    "refresh and read the run again; the current durable state "
                    "decides the next action"
                ),
                status=503,
            ) from error
        if task is None:
            raise ManualExecutionError(
                "the linked organizing Task is unavailable; nothing was admitted",
                code="eligibility_unreadable",
                next_action=(
                    "inspect the run in the Task Center; the recorded evidence decides "
                    "the next action"
                ),
                status=409,
            )
        if task.status in SETTLED_TASK_FLOW_STATUSES:
            raise ManualExecutionError(
                "the organizing flow of this summary has already ended; "
                "its recorded evidence stays and a stale confirmation cannot reopen it",
                code="preparation_flow_ended",
                next_action=(
                    "inspect the run's recorded results and failure stage in the Task "
                    "Center, then start a fresh organize from Files if the same files "
                    "are wanted again"
                ),
                status=409,
                details={
                    "taskId": task_id,
                    "flowStatus": task.status.value,
                },
            )

    def _revoke_unused_authority(
        self, authority: ManualExecutionAuthorization, error: ManualExecutionError
    ) -> None:
        revoke = getattr(self._repository, "revoke_manual_execution_authorization", None)
        if not callable(revoke):
            return
        try:
            revoke(
                authority.authorization_id,
                self._clock(),
                actor=authority.actor,
                reason=getattr(error, "code", "manual_execution_rejected"),
            )
        except Exception:
            # The unused authority still expires through its TTL; a revocation
            # bookkeeping failure must not replace the operator-facing reason.
            return

    def get_authorization(
        self, authorization_id: str, *, expire: bool = True
    ) -> ManualExecutionAuthorization:
        if expire:
            expirer = getattr(self._repository, "expire_manual_execution_authorizations", None)
            if callable(expirer):
                expirer(self._clock())
        getter = getattr(self._repository, "get_manual_execution_authorization", None)
        value = getter(authorization_id) if callable(getter) else None
        if value is None:
            raise ManualExecutionError(
                "manual execution authorization was not found",
                code="authorization_not_found",
                status=404,
            )
        return value

    def authorization_document(self, authorization_id: str) -> dict[str, object]:
        value = self.get_authorization(authorization_id, expire=False)
        document = value.document()
        audit_reader = getattr(self._repository, "list_manual_execution_authorization_audit", None)
        document["audit"] = (
            [item.document() for item in audit_reader(value.authorization_id)]
            if callable(audit_reader)
            else []
        )
        document["links"] = self._authorization_links(value)
        return redact_manual_value(document)

    def admit(
        self,
        authorization_id: str,
        *,
        actor: str,
        permission: str = "execute_manual_organize",
        confirmation: bool,
        preparation_id: str | None = None,
    ) -> ManualExecution:
        """Consume exact authority and persist the admitted execution only.

        The complete read-only preflight (current source, pinned runtime,
        reviewed policies, conflicts and Storage capabilities) still runs for
        every selected item, and atomic admission still commits the durable
        execution, Task scope, item outcomes and Storage fences.  What this
        boundary deliberately never does is invoke ``OrganizerExecutor``: the
        resident Processing Worker owns that part of the boundary.

        ``preparation_id`` links one non-authorizing recovery summary to the
        exact execution its confirmation admitted, inside the same atomic
        admission transaction.
        """

        return self.execute(
            authorization_id,
            actor=actor,
            permission=permission,
            confirmation=confirmation,
            admit_only=True,
            preparation_id=preparation_id,
        )

    def _adopted_organize_task(self, intent, authority) -> str | None:
        """The exact pre-admitted organizing Task this execution may adopt.

        RO-2 admits durable organizing work *with* the Files selection.  When the
        operator later confirms that same work's exact summary, the execution must
        settle that Task instead of creating a parallel one.  The adoption is
        bound to the exact recorded admission: the discovery that owns this intent,
        its organizing Task, the unchanged configuration pin and the principal, and
        the Task must still be unfinished.  Anything else — a plain manual intent
        with no Files admission, a foreign pin, a settled Task — returns ``None``
        so the ordinary new-Task admission is unchanged.

        A kernel-admitted automatic Task owns no Files discovery.  Its saved
        decision's continuation summary was prepared as a durable
        ``manual_recovery_preparations`` row naming this exact intent and the
        source Task, so that row — matched by identity, actor and pin, with the
        Task still unfinished — is the equally exact adoption evidence.
        """

        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        if callable(finder):
            try:
                discovery = finder(intent.intent_id)
            except Exception:  # noqa: BLE001 - an unreadable link keeps the ordinary path
                discovery = None
            if discovery is not None:
                task_id = getattr(discovery, "organize_task_id", None)
                if isinstance(task_id, str) and task_id:
                    if getattr(discovery, "actor", None) != authority.actor:
                        return None
                    if (
                        getattr(discovery, "resource_library_id", None) is None
                        or getattr(discovery, "snapshot_id", None)
                        != authority.configuration_snapshot_id
                        or getattr(discovery, "snapshot_digest", None)
                        != authority.configuration_snapshot_digest
                    ):
                        return None
                    reader = getattr(self._repository, "get_task", None)
                    task = reader(task_id) if callable(reader) else None
                    if task is None:
                        return None
                    if task.status in {
                        PersistentTaskStatus.COMPLETED,
                        PersistentTaskStatus.FAILED,
                        PersistentTaskStatus.CANCELLED,
                    }:
                        return None
                    if task.configuration_snapshot_id != authority.configuration_snapshot_id:
                        return None
                    if (
                        task.configuration_snapshot_digest
                        != authority.configuration_snapshot_digest
                    ):
                        return None
                    return task_id
        return self._adopted_continuation_task(intent, authority)

    def _adopt_prechange_summary(
        self,
        intent,
        authority: ManualExecutionAuthorization,
        preview: ManualOrganizePreview,
        *,
        scheduling_capacity: int | None,
    ) -> str | None:
        """Give one pre-change analyzed summary its current Task owner.

        A summary produced by the retired standalone discovery Worker is
        linked to its discovery but not to any organizing Task.  Confirming it
        is still legal V2 work: this boundary commits that one Task with the
        exact reviewed sources, each with the same independent wait/problem
        state the summary already recorded, and leaves the discovery, intent,
        Preview, pin and saved decisions untouched.  The ordinary admission
        then adopts this Task and re-registers only the confirmed machine work.
        A concurrent continuation converges on the Task that won.
        """

        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        if not callable(finder):
            return None
        try:
            discovery = finder(intent.intent_id)
        except Exception:  # noqa: BLE001 - an unreadable link keeps the ordinary path
            return None
        if discovery is None:
            return None
        task_id = getattr(discovery, "organize_task_id", None)
        if isinstance(task_id, str) and task_id:
            task_reader = getattr(self._repository, "get_task", None)
            task = task_reader(task_id) if callable(task_reader) else None
            if task is not None:
                return None
        if (
            getattr(discovery, "actor", None) != authority.actor
            or getattr(discovery, "intent_id", None) != authority.intent_id
            or getattr(discovery, "preview_id", None) != preview.preview_id
            or getattr(discovery, "snapshot_id", None) != authority.configuration_snapshot_id
            or getattr(discovery, "snapshot_digest", None)
            != authority.configuration_snapshot_digest
            or getattr(discovery, "status", None)
            not in {DiscoveryStatus.COMPLETED, DiscoveryStatus.PARTIAL_SUCCESS}
        ):
            return None
        adopter = getattr(self._repository, "adopt_files_organize_work", None)
        if not callable(adopter):
            return None
        capacity = (
            scheduling_capacity
            if scheduling_capacity is not None
            else self._current_scheduling_capacity()
        )
        if capacity is None:
            raise ManualExecutionError(
                "the current system Task scheduling capacity is unavailable",
                code="capacity_unavailable",
                status=503,
                next_action=(
                    "restore the current Active system runtime settings, then confirm "
                    "this same summary again"
                ),
            )
        require_capacity(capacity)
        now = self._clock()
        new_task_id = str(uuid4())
        canonical_paths = {
            str(value[0]): str(value[1])
            for value in getattr(discovery, "storage_scope", ())
            if isinstance(value, (list, tuple)) and len(value) == 2
        }
        task_items = tuple(
            self._prechange_summary_item(
                value,
                task_id=new_task_id,
                canonical_paths=canonical_paths,
                now=now,
            )
            for value in preview.items
        )
        task = PersistentTask(
            task_id=new_task_id,
            command="manual_organize",
            status=PersistentTaskStatus.RUNNING,
            execute_authorized=True,
            created_at=now,
            updated_at=now,
            started_at=now,
            completed_at=None,
            total_items=len(task_items),
            completed_items=0,
            failed_items=0,
            error=None,
            scope_path=None,
            item_limit=len(task_items),
            configuration_snapshot_id=authority.configuration_snapshot_id,
            configuration_snapshot_digest=authority.configuration_snapshot_digest,
        )
        scheduling = TaskSchedulingState(
            task_id=new_task_id,
            queue_state=TaskQueueState.WAITING_HUMAN,
            admission_trigger=TaskTrigger.MANUAL,
            admission_principal=authority.actor,
            admission_request_id=None,
            created_at=now,
            updated_at=now,
            machine_stage=TaskMachineStage.ANALYSIS,
        )
        try:
            adopter(
                replace(
                    discovery,
                    organize_task_id=new_task_id,
                    updated_at=now,
                ),
                task,
                expected_version=discovery.version,
                scheduling=scheduling,
                capacity=capacity,
                items=task_items,
            )
        except TaskQueueFull as full:
            raise ManualExecutionError(
                str(full),
                code="capacity_full",
                status=409,
                next_action=(
                    "wait for another organizing Task to finish or wait for a human "
                    "decision, then confirm this same summary again"
                ),
            ) from full
        except Exception as error:
            # A concurrent continuation may already have linked the exact same
            # discovery.  Read that winner back; anything else stays the bounded
            # admission error it really was.
            current = finder(intent.intent_id)
            winner = getattr(current, "organize_task_id", None)
            if (
                current is not None
                and isinstance(winner, str)
                and winner
                and getattr(current, "preview_id", None) == preview.preview_id
            ):
                return winner
            raise ManualExecutionError(
                "the pre-change summary could not be linked to the current Task kernel",
                code="admission_changed",
                status=409,
                next_action=(
                    "reload the current plan summary and confirm it again; nothing was executed"
                ),
                details={"reason": type(error).__name__},
            ) from error
        return new_task_id

    def _prechange_summary_item(
        self,
        value,
        *,
        task_id: str,
        canonical_paths: dict[str, str],
        now: datetime,
    ) -> PersistentTaskItem:
        """The durable TaskItem one pre-change summary item already described."""

        if value.status is ManualPreviewItemStatus.PREVIEWED:
            status, stage = TaskItemStatus.WAITING_CONFIRM, "waiting_confirm"
        else:
            problem = manual_preview_plan_problem(value.plan)
            status, stage = {
                "recognition": (TaskItemStatus.WAITING_RECOGNITION, "waiting_recognition"),
                "metadata": (TaskItemStatus.WAITING_METADATA, "waiting_metadata"),
                "metadata_correction": (
                    TaskItemStatus.WAITING_METADATA_CORRECTION,
                    "waiting_metadata_correction",
                ),
                "classification": (
                    TaskItemStatus.WAITING_CLASSIFICATION,
                    "waiting_classification",
                ),
                "conflict": (TaskItemStatus.WAITING_CONFIRM, "waiting_confirm"),
            }.get(problem, (TaskItemStatus.FAILED, "analysis_failed"))
        return PersistentTaskItem(
            str(uuid4()),
            task_id,
            value.source.storage_id,
            value.source.resource_library_id,
            value.source.path,
            f"{value.source.storage_id}:{value.source.path}",
            status,
            stage,
            0,
            now,
            now,
            error=value.error,
            source_occurrence_id=value.source.occurrence_id,
            source_fingerprint=value.source.fingerprint,
            source_fingerprint_state=(
                "verified"
                if value.source.occurrence_state == "verified" and value.source.fingerprint
                else "unverified"
            ),
            source_observed_at=value.source.observed_at,
            source_storage_path=canonical_paths.get(value.source.path),
        )

    def _adopted_continuation_task(self, intent, authority) -> str | None:
        """The automatic source Task one continuation summary was prepared for.

        The durable chain is exact: the summary row names this intent, its source
        Task/TaskItem, its actor and the pin it was prepared under.  The
        adoption is refused unless the same principal confirms it, the Task is
        still unfinished under the same pin, and the source item is still the
        decided item the summary belongs to.  The atomic admission re-checks the
        Task's queue state and capacity inside its own transaction.
        """

        reader = getattr(
            self._repository,
            "find_current_manual_recovery_preparation_by_intent",
            None,
        )
        if not callable(reader):
            return None
        try:
            preparation = reader(intent.intent_id)
        except Exception:  # noqa: BLE001 - an unreadable link keeps the ordinary path
            return None
        if preparation is None:
            return None
        if preparation.actor != authority.actor:
            return None
        if (
            preparation.configuration_snapshot_id != authority.configuration_snapshot_id
            or preparation.configuration_snapshot_digest != authority.configuration_snapshot_digest
        ):
            return None
        task_reader = getattr(self._repository, "get_task", None)
        task = task_reader(preparation.source_task_id) if callable(task_reader) else None
        if task is None:
            return None
        if task.status in {
            PersistentTaskStatus.COMPLETED,
            PersistentTaskStatus.COMPLETED,
            PersistentTaskStatus.FAILED,
            PersistentTaskStatus.CANCELLED,
        }:
            return None
        if (
            task.configuration_snapshot_id != authority.configuration_snapshot_id
            or task.configuration_snapshot_digest != authority.configuration_snapshot_digest
        ):
            return None
        item_reader = getattr(self._repository, "get_item", None)
        item = item_reader(preparation.source_item_id) if callable(item_reader) else None
        if item is None or item.task_id != preparation.source_task_id:
            return None
        if item.status is not TaskItemStatus.WAITING_CONFIRM:
            return None
        return preparation.source_task_id

    def _with_definition_origin(self, display, *, intent):
        """Attach the durable manual definition origin of one Run once.

        The origin is read from the durable discovery linked to this intent, so
        it is the *actual* admission this execution came from rather than a
        value derived at read time.  An ordinary Files run (no linked discovery,
        or a discovery without a definition origin) keeps its existing display
        evidence unchanged.
        """

        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        if not callable(finder):
            return display
        try:
            discovery = finder(intent.intent_id)
        except Exception:
            return display
        origin = getattr(discovery, "definition_origin", None) if discovery else None
        if origin is None:
            return display
        return replace(
            display,
            origin_definition_id=origin.definition_id,
            origin_definition_name=origin.definition_name,
            origin_kind="definition-run-once",
        )

    def _run_display_context(
        self,
        *,
        preview: ManualOrganizePreview,
        selected: Sequence,
        plans: Mapping[str, OrganizePlan],
        runtime: object,
    ) -> RunDisplayContext:
        """The bounded business identity of one admitted manual Organize run.

        Display/search evidence only: the reviewed source scope, the library
        display names of the *pinned* runtime this admission already loaded,
        and the planned destination scope.  Nothing is resolved at read time
        from the current Active configuration, nothing grants authority, and
        an unavailable name stays unavailable instead of being guessed.  All
        values are relative/label shaped; the public projection redacts them
        again independently.
        """

        resource_libraries = {
            str(getattr(value, "library_id", "") or ""): value
            for value in getattr(runtime, "resource_libraries", ()) or ()
        }
        media_libraries = {
            str(getattr(value, "library_id", "") or ""): value
            for value in getattr(runtime, "media_libraries", ()) or ()
        }
        source_names: list[str] = []
        source_paths: list[str] = []
        for item in selected:
            source = item.source
            name = _display_library_name(
                resource_libraries, str(getattr(source, "resource_library_id", "") or "")
            )
            if name and name not in source_names:
                source_names.append(name)
            path = str(getattr(source, "path", "") or "")
            if _relative_display_path(path) and path not in source_paths:
                source_paths.append(path)
        # The reviewed Preview scope wins when it is explicit; a legacy
        # intent-scoped Preview falls back to the exact reviewed item paths
        # (bounded, library-relative evidence from the same admission).
        relative: str | None = None
        scope_kind = getattr(preview, "source_scope", None)
        scope_id = str(getattr(preview, "source_scope_id", "") or "")
        if scope_kind == "file" and _relative_display_path(scope_id):
            relative = scope_id
        elif scope_kind != "library":
            relative = _common_relative_path(source_paths)
        if len(source_names) == 1:
            source_scope = f"{source_names[0]}/{relative}" if relative else source_names[0]
        elif source_names:
            source_scope = ", ".join(source_names)
        else:
            source_scope = relative
        target_names: list[str] = []
        target_relatives: set[str] = set()
        for plan in plans.values():
            classification = getattr(plan, "classification_result", None)
            name = _display_library_name(
                media_libraries, str(getattr(classification, "media_library_id", "") or "")
            )
            if name and name not in target_names:
                target_names.append(name)
            relative_destination = str(getattr(plan, "relative_destination", "") or "")
            if relative_destination:
                target_relatives.add(relative_destination)
        target_relative = next(iter(target_relatives)) if len(target_relatives) == 1 else None
        if target_names:
            target_scope = (
                f"{target_names[0]}/{target_relative}"
                if target_relative
                else ", ".join(target_names)
            )
        else:
            target_scope = target_relative
        return RunDisplayContext(
            source_scope=source_scope,
            target_scope=target_scope,
            labels=(*source_names, *target_names),
        )

    def execute(
        self,
        authorization_id: str,
        *,
        actor: str,
        permission: str = "execute_manual_organize",
        confirmation: bool,
        admit_only: bool = False,
        preparation_id: str | None = None,
        scheduling_capacity: int | None = None,
    ) -> ManualExecution:
        if not isinstance(admit_only, bool):
            raise ManualExecutionError(
                "manual execution admit_only flag is invalid", code="malformed_request"
            )
        actor = self._actor(actor)
        permission = self._permission(permission)
        self._require_confirmation(confirmation)
        authority = self.get_authorization(authorization_id)
        if authority.status is not ManualExecutionAuthorizationStatus.ACTIVE:
            if authority.status is ManualExecutionAuthorizationStatus.EXPIRED:
                raise ManualExecutionError(
                    "manual execution authorization is expired",
                    code="authorization_expired",
                    next_action="request a fresh exact Preview and authorization",
                )
            if authority.status is ManualExecutionAuthorizationStatus.REVOKED:
                raise ManualExecutionError(
                    "manual execution authorization is revoked",
                    code="authorization_revoked",
                    next_action="inspect the authorization audit and request a fresh authorization",
                )
            raise ManualExecutionError(
                f"manual execution authorization is {authority.status.value}",
                code="authorization_consumed",
                next_action="inspect the linked execution; this authority cannot be reused",
            )
        if authority.actor != actor:
            raise ManualExecutionError(
                "execution actor does not match the authorization subject",
                code="authorization_actor_mismatch",
                status=403,
            )
        if permission != authority.permission:
            raise ManualExecutionError(
                "current permission does not match the authorization subject",
                code="authorization_permission_mismatch",
                status=403,
            )
        if authority.expires_at <= self._clock():
            raise ManualExecutionError(
                "manual execution authorization is expired",
                code="authorization_expired",
                next_action="request a fresh exact Preview and authorization",
            )
        preview = self._preview(authority.preview_id)
        selected = self._selected_authorized_items(preview, authority)
        existing = self._equivalent_execution_for_authority(authority)
        if existing is not None:
            # The exact submitted work was already confirmed.  A repeated or
            # lost-response confirmation answers with that same execution and
            # may re-register its original unfinished Task, but never mints
            # another Task or replays a mutation.  This request's unused
            # one-shot authority is revoked so no second live credential stays
            # behind.
            self._revoke_unused_authority(
                authority,
                ManualExecutionError(
                    "the submitted work is already confirmed",
                    code="existing_execution",
                ),
            )
            return self._continue_confirmed_execution(existing, admit_only=admit_only)
        self._assert_files_preparation_live(preview)
        self._validate_preview_parent(
            preview,
            authority.configuration_snapshot_id,
            authority.configuration_snapshot_digest,
        )
        intent = self._intent(authority.intent_id)
        if getattr(intent.status, "value", intent.status) != "open":
            raise ManualExecutionError(
                "the manual intent is no longer open",
                code="intent_stale",
                next_action="create a new manual intent and Preview",
            )
        if intent.version != authority.intent_version:
            raise ManualExecutionError(
                "the manual intent changed after authorization",
                code="intent_stale",
                next_action="request a fresh Preview and authorization",
            )
        runtime = self._load_runtime(
            authority.configuration_snapshot_id, authority.configuration_snapshot_digest
        )
        storage_ids = set()
        for item in selected:
            storage_ids.update(self._plan_storage_ids(item.plan))
        storages = self._create_storages(runtime, storage_ids)
        prepared: dict[
            str, tuple[ManualExecutionItem, OrganizePlan, tuple[tuple[str, str], ...]]
        ] = {}
        for item in selected:
            try:
                self._validate_plan_authority(
                    item.plan,
                    authority.allow_overwrite,
                    authority.allow_source_cleanup,
                )
                plan = self._plan_from_document(item.plan, item, runtime)
                self._validate_runtime_policy(plan, item, runtime)
                self._validate_current_storage(plan, item, authority, storages)
            except ManualExecutionError as error:
                self._prefer_concurrent_authorization_state(authority, error)
                raise
            locks = self._plan_locks(plan)
            execution_item = self._execution_item(authority, item)
            prepared[item.item_id] = (execution_item, plan, locks)
        plan_by_item = {item_id: value[1] for item_id, value in prepared.items()}
        execution_id = str(uuid4())
        # RO-2/B46.3-01: an organizing Task was already admitted with the Files
        # selection, before any rule/metadata/target resolution existed.  That Task
        # is the durable subject the operator sees in Running/All, so the confirmed
        # execution runs *as* it instead of minting a second Task and leaving the
        # admitted one stranded at `running` with zero items.  It is adopted only
        # when it is the exact unfinished Task of this same library/Storage binding
        # and pin; anything else keeps its own new Task, so history is never merged.
        adopted_task_id = self._adopted_organize_task(intent, authority)
        if adopted_task_id is None and not self._selection_already_admitted(authority):
            adopted_task_id = self._adopt_prechange_summary(
                intent,
                authority,
                preview,
                scheduling_capacity=scheduling_capacity,
            )
        task_id = adopted_task_id or str(uuid4())
        now = self._clock()
        execution_items = tuple(
            replace(
                value[0],
                execution_id=execution_id,
                preview_id=authority.preview_id,
                task_id=task_id,
                task_item_id=str(uuid4()),
            )
            for value in (prepared[item.item_id] for item in selected)
        )
        locks = tuple(sorted({lock for item in selected for lock in prepared[item.item_id][2]}))
        selected_ids = {scope.item_id for scope in authority.scope}
        unselected_item_ids = tuple(
            item.item_id for item in intent.items if item.item_id not in selected_ids
        )
        execution = ManualExecution(
            execution_id,
            authority.preview_id,
            authority.intent_id,
            authority.authorization_id,
            task_id,
            authority.actor,
            authority.intent_version,
            authority.configuration_snapshot_id,
            authority.configuration_snapshot_digest,
            tuple(item.item_id for item in selected),
            unselected_item_ids,
            execution_items,
            ManualExecutionStatus.ADMITTED,
            (
                "admission committed; reconcile this execution before any mutation if startup "
                "is interrupted"
            ),
            allow_overwrite=authority.allow_overwrite,
            allow_source_cleanup=authority.allow_source_cleanup,
            created_at=now,
            updated_at=now,
        )
        admit = getattr(self._repository, "admit_manual_execution", None)
        if not callable(admit):
            raise ManualExecutionError(
                "manual execution admission persistence is unavailable",
                code="execution_unavailable",
                status=503,
            )
        # The bounded display evidence (historical source/target scope and
        # safe business labels) commits inside the same admission
        # transaction, so this new run can never appear in the unified
        # Operations inventory as legacy-missing or scope-unavailable.
        display = self._run_display_context(
            preview=preview,
            selected=selected,
            plans=plan_by_item,
            runtime=runtime,
        )
        # Preserve the exact Run once definition origin alongside Slice45 admission links.
        display = self._with_definition_origin(display, intent=intent)
        try:
            admitted = admit(
                authority,
                execution,
                execution_items,
                locks,
                now,
                display=display,
                preparation_id=preparation_id,
                checkpoint_projector=self._checkpoint_service._project,
                adopt_task_id=adopted_task_id,
                scheduling_capacity=(
                    scheduling_capacity
                    if scheduling_capacity is not None
                    else self._current_scheduling_capacity()
                ),
            )
        except TaskQueueFull as full:
            raise ManualExecutionError(
                str(full),
                code="capacity_full",
                status=409,
                next_action=(
                    "wait for another organizing Task to finish or wait for a human decision, "
                    "then explicitly confirm this same summary again"
                ),
            ) from full
        if admit_only:
            # The durable execution is committed and waiting for the resident
            # Processing Worker; this boundary never calls OrganizerExecutor.
            return admitted
        try:
            if not self._locks_owned(admitted.task_id, locks):
                raise ManualExecutionError(
                    "the exact Storage fence was lost before execution",
                    code="concurrent_execution",
                    next_action="inspect the admitted Task and request a fresh Preview",
                )
            execution = replace(
                admitted,
                status=ManualExecutionStatus.RUNNING,
                next_action="inspect each independent execution item after it completes",
                updated_at=self._clock(),
            )
            self._repository.update_manual_execution(execution)
        except Exception:
            self._reconcile_unfinished(
                admitted,
                plan_by_item,
                audit_action="admission_interrupted",
                audit_details={"boundary": "before_organizer_executor"},
            )
            raise
        for item in admitted.items:
            execution_item, plan, item_locks = prepared[item.item_id]
            execution_item = replace(
                execution_item,
                execution_id=admitted.execution_id,
                task_id=admitted.task_id,
                task_item_id=item.task_item_id,
                status=ManualExecutionItemStatus.RUNNING,
                stage="organizing",
                updated_at=self._clock(),
            )
            try:
                task_item = self._repository.get_item(item.task_item_id)
                task = self._repository.get_task(admitted.task_id)
                if task_item is None or task is None:
                    raise ManualExecutionError(
                        "admitted Task scope could not be reloaded",
                        code="execution_unavailable",
                        status=503,
                    )
                task_item = replace(
                    task_item,
                    status=TaskItemStatus.PROCESSING,
                    stage="organizing",
                    attempts=task_item.attempts + 1,
                    updated_at=execution_item.updated_at,
                )
                self._repository.upsert_item(task_item)
                self._repository.update_manual_execution_item(execution_item)
            except Exception:
                self._reconcile_unfinished(
                    execution,
                    plan_by_item,
                    storages=storages,
                    audit_action="execution_start_interrupted",
                    audit_details={"boundary": "before_organizer_executor"},
                )
                raise
            result = (
                self._execute_plan(plan, storages)
                if self._locks_owned(admitted.task_id, item_locks)
                else ExecutionResult(
                    ExecutionStatus.FAILED,
                    plan.operation,
                    plan.source,
                    plan.target,
                    plan_id=plan.plan_id,
                    resolved_destination=plan.target,
                    errors=("the exact Storage fence was lost before mutation",),
                    effect_certainty=ExecutionEffectCertainty.NONE,
                )
            )
            result_record = self._result_record(admitted, execution_item, plan, result)
            effects = self._effects(execution_item, plan, result)
            terminal_item = replace(
                execution_item,
                status=self._item_status(result.status),
                stage=self._item_stage(result),
                result_id=result_record.result_id,
                effect_certainty=result.effect_certainty.value,
                completed_operations=result.completed_operations,
                uncertain_effects=result.uncertain_effects,
                error=self._result_error(result),
                next_action=self._next_action(result),
                effects=effects,
                updated_at=self._clock(),
            )
            terminal_task_item = replace(
                task_item,
                status=self._task_item_status(terminal_item.status),
                stage=terminal_item.stage,
                updated_at=terminal_item.updated_at,
                plan_id=plan.plan_id,
                destination_storage_id=plan.target_storage_id,
                destination_path=plan.target,
                execution_status=result.status.value,
                error=terminal_item.error,
            )
            current_items = tuple(
                terminal_item if value.item_id == terminal_item.item_id else value
                for value in execution.items
            )
            execution = replace(
                execution,
                items=current_items,
                **self._aggregate_execution(current_items),
                updated_at=terminal_item.updated_at,
            )
            task = self._task_after_item(task, terminal_task_item, current_items, execution)
            try:
                self._repository.complete_manual_execution_item(
                    execution,
                    terminal_item,
                    terminal_task_item,
                    task,
                    result_record,
                    effects,
                    item_locks,
                )
            except Exception:
                recovery_execution = replace(
                    execution,
                    items=tuple(
                        execution_item if value.item_id == terminal_item.item_id else value
                        for value in execution.items
                    ),
                )
                uncertain_result = self._uncertain_publication_result(result)
                self._reconcile_unfinished(
                    recovery_execution,
                    plan_by_item,
                    uncertain_results={terminal_item.item_id: uncertain_result},
                    storages=storages,
                    audit_action="result_publication_interrupted",
                    audit_details={"boundary": "after_organizer_executor"},
                )
                raise
            loaded = self._repository.get_manual_execution(admitted.execution_id)
            if loaded is None:
                raise ManualExecutionError(
                    "manual execution result could not be reloaded",
                    code="execution_unavailable",
                    status=503,
                )
            execution = loaded
        final = self._repository.get_manual_execution(admitted.execution_id)
        if final is None:
            raise ManualExecutionError(
                "manual execution could not be reloaded after completion",
                code="execution_unavailable",
                status=503,
            )
        return final

    consume = execute
    execute_authorized = execute

    # --- durable Processing-Worker execution boundary ----------------------

    def run_admitted(
        self,
        execution_id: str,
        *,
        worker_id: str | None = None,
        claim_token: str | None = None,
        heartbeat: Callable[[], bool] | None = None,
        lease_seconds: float = _CLAIM_LEASE_SECONDS,
        task_context,
    ) -> ManualExecution:
        """Run one already admitted exact execution as its Processing Worker.

        The reviewed Preview items, the pinned runtime snapshot and the
        server-held authority are reconstructed from durable state; no request
        value participates.  ``claim_token`` fences the transition from
        "nothing was mutated yet" to "OrganizerExecutor may run" so a second
        Worker can never take over an execution that already crossed the
        mutation boundary, and every pending item is rechecked immediately
        before its own not-yet-performed mutation.  A recheck failure publishes
        one truthful pre-mutation failure for that item only; independent
        siblings keep their own outcome, while a sibling that shares any exact
        path with an earlier item's unverified effect is refused before its own
        request and left for inspection.
        """

        execution = self.get(execution_id)
        if execution.status in {
            ManualExecutionStatus.COMPLETED,
            ManualExecutionStatus.PARTIAL_SUCCESS,
            ManualExecutionStatus.FAILED,
            ManualExecutionStatus.CANCELLED,
        }:
            return execution
        if execution.status is not ManualExecutionStatus.ADMITTED:
            raise ManualExecutionError(
                "the manual execution is already owned by another execution boundary",
                code="concurrent_execution",
                next_action="inspect the durable execution; automatic replay is refused",
            )
        if claim_token is not None:
            beginner = getattr(self._repository, "begin_manual_execution", None)
            if not callable(beginner):
                raise ManualExecutionError(
                    "the Processing Worker claim boundary is unavailable",
                    code="execution_unavailable",
                    status=503,
                    next_action="restore the runtime Task repository, then retry",
                )
            if not beginner(execution.execution_id, claim_token, self._clock()):
                raise ManualExecutionError(
                    "the manual execution lease is no longer owned by this Worker",
                    code="concurrent_execution",
                    next_action="inspect the durable execution; automatic replay is refused",
                )
        del worker_id, lease_seconds
        execution = replace(
            execution,
            status=ManualExecutionStatus.RUNNING,
            next_action=(
                "the Processing Worker owns this exact execution; inspect each independent "
                "item outcome"
            ),
            updated_at=self._clock(),
        )
        self._repository.update_manual_execution(execution)
        authority = self._load_execution_authority(execution)
        try:
            selected, storages, runtime = self._reconstruct_reviewed_scope(authority)
        except ManualExecutionError as error:
            return self._fail_pending_before_mutation(execution, error, task_context=task_context)
        return self._run_worker_items(
            execution,
            selected,
            storages=storages,
            runtime=runtime,
            authority=authority,
            heartbeat=heartbeat,
            task_context=task_context,
        )

    def cancellation_settlement(
        self, execution_id: str, *, now: datetime | None = None
    ) -> ManualExecutionSettlement | None:
        """Project the safe cancellation of an execution that is not running.

        This is a zero-mutation projection, not an execution boundary.  It is
        only offered once no item is still inside an OrganizerExecutor call and
        no unproved effect exists; an item that already recorded its own result
        is preserved exactly, and every item that was never started becomes a
        cancelled sibling with effect certainty ``none``.  ``None`` means the
        current effect is not yet certain, so the caller keeps the Task claim,
        its slot and its mutation marker for inspection instead of fabricating
        a cancelled outcome.
        """

        current = now or self._clock()
        if current.tzinfo is None:
            raise ValueError("manual execution cancellation timestamp needs timezone")
        execution = self.get(execution_id)
        if execution.status in _TERMINAL_EXECUTION_STATUSES:
            return ManualExecutionSettlement(execution, ())
        changed: list[ManualExecutionItem] = []
        for item in execution.items:
            if item.status in _TERMINAL_ITEM_STATUSES:
                # A recorded success/skip/failure/partial sibling is history and
                # is never rewritten by the operator's cancellation.
                continue
            if item.status is not ManualExecutionItemStatus.ADMITTED:
                return None
            if item.effect_certainty in {
                ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED.value,
                ExecutionEffectCertainty.UNKNOWN.value,
            } and (item.result_id is not None or item.completed_operations):
                return None
            changed.append(
                replace(
                    item,
                    status=ManualExecutionItemStatus.CANCELLED,
                    stage="cancelled",
                    result_id=None,
                    effect_certainty=ExecutionEffectCertainty.NONE.value,
                    completed_operations=(),
                    uncertain_effects=(),
                    error="task cancelled",
                    next_action=(
                        "this item was not executed; the accepted cancellation stops the "
                        "remaining work at its safe boundary"
                    ),
                    updated_at=current,
                )
            )
        cancelled = replace(
            execution,
            items=tuple(
                next(
                    (
                        value
                        for value in changed
                        if value.execution_item_id == item.execution_item_id
                    ),
                    item,
                )
                for item in execution.items
            ),
            status=ManualExecutionStatus.CANCELLED,
            next_action=(
                "cancelled at the operator's safe boundary; completed item results are "
                "preserved and unfinished siblings were not executed"
            ),
            error="task cancelled",
            updated_at=current,
            completed_at=current,
        )
        return ManualExecutionSettlement(cancelled, tuple(changed))

    def technical_stop_settlement(
        self,
        execution_id: str,
        *,
        ended_item_id: str,
        cancelled: bool = False,
        now: datetime | None = None,
    ) -> ManualExecutionSettlement | None:
        """Project the honest close of one technically ended execution pass.

        The owning pass raised, so every call of this round has returned —
        including the marked attempt's OrganizerExecutor call — while that
        attempt's Result publication failed.  The marked attempt closes as a
        bounded technical stop: no Result is manufactured, the recorded effect
        stays unknown and the non-replay evidence is preserved.  A
        never-started sibling closes as not executed with zero effect — or, when
        the operator's cancel was accepted, as cancelled by that accepted
        control.  A terminal execution is returned unchanged; ``None`` means
        this execution cannot be closed honestly (an unexpected unfinished item
        that this projection does not own), so the caller keeps the boundary for
        inspection instead of settling a Task beside a lying execution record.
        """

        current = now or self._clock()
        if current.tzinfo is None:
            raise ValueError("manual execution technical-stop timestamp needs timezone")
        execution = self.get(execution_id)
        if execution.status in _TERMINAL_EXECUTION_STATUSES:
            return ManualExecutionSettlement(execution, ())
        changed: list[ManualExecutionItem] = []
        for item in execution.items:
            if item.status in _TERMINAL_ITEM_STATUSES:
                continue
            if item.status is ManualExecutionItemStatus.RUNNING:
                if item.task_item_id != ended_item_id:
                    return None
                changed.append(
                    replace(
                        item,
                        status=ManualExecutionItemStatus.FAILED,
                        stage="uncertain_effects",
                        effect_certainty=ExecutionEffectCertainty.UNKNOWN.value,
                        uncertain_effects=tuple(
                            dict.fromkeys((*item.uncertain_effects, "result_persistence"))
                        ),
                        error=TECHNICAL_STOP_ITEM_ERROR,
                        next_action=(
                            "inspect the recorded completed steps and the actual Storage state; "
                            "the unknown effect is never replayed automatically"
                        ),
                        updated_at=current,
                    )
                )
                continue
            if item.status is ManualExecutionItemStatus.ADMITTED:
                changed.append(
                    replace(
                        item,
                        status=(
                            ManualExecutionItemStatus.CANCELLED
                            if cancelled
                            else ManualExecutionItemStatus.FAILED
                        ),
                        stage="cancelled" if cancelled else "admission_interrupted",
                        effect_certainty=ExecutionEffectCertainty.NONE.value,
                        error=(
                            "task cancelled"
                            if cancelled
                            else "this item was not executed; the pass ended before its "
                            "OrganizerExecutor call and nothing was mutated for it"
                        ),
                        next_action=(
                            "the accepted cancellation stopped this item; it was not executed "
                            "and is not replayed automatically"
                            if cancelled
                            else "continue the remaining sources of this Task from its Task Center"
                        ),
                        updated_at=current,
                    )
                )
                continue
            return None
        if not changed:
            return ManualExecutionSettlement(execution, ())
        closed = tuple(
            next(
                (value for value in changed if value.execution_item_id == item.execution_item_id),
                item,
            )
            for item in execution.items
        )
        if cancelled:
            settled = replace(
                execution,
                items=closed,
                status=ManualExecutionStatus.CANCELLED,
                next_action=(
                    "cancelled at the operator's safe boundary; the ended attempt keeps its "
                    "unknown-effect evidence and unfinished siblings were not executed"
                ),
                error="task cancelled",
                updated_at=current,
                completed_at=current,
            )
            return ManualExecutionSettlement(settled, tuple(changed))
        settled = replace(
            execution,
            items=closed,
            **self._aggregate_execution(closed),
            error=(
                "the organizing pass ended before its durable outcomes were published; "
                "inspect the unknown effect and continue the remaining sources on the same Task"
            ),
            updated_at=current,
        )
        return ManualExecutionSettlement(settled, tuple(changed))

    def list_for_preview(self, preview_id: str, *, limit: int = 100) -> tuple[ManualExecution, ...]:
        """Durable executions of one reviewed Preview, newest first (bounded)."""

        reader = getattr(self._repository, "list_manual_executions_for_preview", None)
        return tuple(reader(preview_id, limit=limit)) if callable(reader) else ()

    def list_for_intent(self, intent_id: str, *, limit: int = 100) -> tuple[ManualExecution, ...]:
        """Durable executions of one manual intent (bounded)."""

        reader = getattr(self._repository, "list_manual_executions_for_intent", None)
        return tuple(reader(intent_id, limit=limit)) if callable(reader) else ()

    def admission_outcome(
        self,
        preview_id: str,
        *,
        item_ids: Sequence[str],
        intent_version: int,
        actor: str,
        permission: str = "execute_manual_organize",
        allow_overwrite: bool = False,
        allow_source_cleanup: bool = False,
    ) -> dict[str, object]:
        """Prove one submitted Execute from exact durable evidence before any next command.

        A transport error, lost response or malformed answer after an Execute
        leaves the operator with an unknown outcome: the request may or may not
        have admitted work.  This is the one bounded, side-effect-free read
        that answers it from durable admission records only.  Every durable
        execution of the reviewed Preview is compared against the submitted
        reviewed selection with the same fail-closed exactness the admission
        fold applies — the persisted consumed authority plus principal,
        Preview, intent version, configuration pin, the exact selected item
        set, per-item versions and fingerprints, and both destructive
        permissions.  Anything narrower, overlapping or differently bound is
        reported as unexplained instead of being presented as the operator's
        own submission, and this read never admits work or mints, reissues or
        replays execution authority.
        """

        actor = self._actor(actor)
        permission = self._permission(permission)
        preview_id = self._bounded_id(preview_id, "manual Preview ID")
        if (
            isinstance(intent_version, bool)
            or not isinstance(intent_version, int)
            or intent_version < 1
        ):
            raise ManualExecutionError(
                "admission reconciliation intent version is invalid",
                code="malformed_request",
            )
        self._validate_effect_flags(allow_overwrite, allow_source_cleanup)
        submitted_ids = self._bounded_ids(item_ids)
        if not 1 <= len(submitted_ids) <= MAX_MANUAL_EXECUTION_ITEMS or len(
            set(submitted_ids)
        ) != len(submitted_ids):
            raise ManualExecutionError(
                "admission reconciliation selection is outside its bounded shape",
                code="malformed_request",
            )
        submitted = {
            "preview_id": preview_id,
            "intent_version": intent_version,
            "selected_item_ids": frozenset(submitted_ids),
            "allow_overwrite": allow_overwrite,
            "allow_source_cleanup": allow_source_cleanup,
        }
        owned: list[ManualExecution] = []
        for execution in self.list_for_preview(preview_id, limit=MAX_MANUAL_EXECUTION_ITEMS):
            if not isinstance(execution, ManualExecution) or execution.actor != actor:
                # Another principal's durable work is not this operator's
                # evidence and is never confirmed or described here.
                continue
            owned.append(execution)
            authority = self._execution_authorization_for_replay(execution)
            if authority is None or authority.permission != permission or authority.actor != actor:
                continue
            if self._admission_is_equivalent(execution, authority, submitted):
                return self._admission_outcome_document(execution)
        if owned:
            # The operator has durable admissions for this Preview, but none is
            # exactly this submitted selection: the submission stays
            # unexplained and investigation-only.  The most recent own admission
            # is published as inspectable durable evidence of what does exist,
            # never as a confirmation of what was submitted.
            return self._admission_outcome_document(
                owned[-1], reason="selection_or_binding_mismatch"
            )
        return self._admission_outcome_document(None)

    def _admission_outcome_document(
        self,
        execution: ManualExecution | None,
        *,
        reason: str | None = None,
    ) -> dict[str, object]:
        """One bounded, secret-free admission-outcome projection.

        ``known`` proves the durable execution exactly equals the submitted
        reviewed selection and publishes its durable Task identity.
        ``not_equivalent`` says durable admissions exist for this principal and
        Preview but none matches the claimed selection. ``not_admitted`` means
        the durable admission records contain no execution for this principal
        under this Preview — absence proven from the admission authority
        itself, so an explicit resubmission of the same reviewed selection is
        the only follow-up, never an automatic one.
        """

        if reason == "selection_or_binding_mismatch" and execution is not None:
            return {
                "outcome": "not_equivalent",
                "reason": reason,
                "executionId": execution.execution_id,
                "taskId": execution.task_id,
                "status": execution.status.value,
                "selectedItemIds": list(execution.selected_item_ids),
                "completedItemCount": 0,
                "failedItemCount": 0,
                "sideEffects": "none",
                "nextAction": (
                    "the durable admission under this Preview does not match the submitted "
                    "reviewed selection: inspect both durable records before any further "
                    "command; nothing is admitted, broadened or replayed automatically"
                ),
            }
        if execution is None:
            return {
                "outcome": "not_admitted",
                "reason": reason,
                "executionId": None,
                "taskId": None,
                "status": None,
                "selectedItemIds": [],
                "completedItemCount": 0,
                "failedItemCount": 0,
                "sideEffects": "none",
                "nextAction": (
                    "keep the reviewed selection: inspect both durable records before any "
                    "further command; nothing is admitted, broadened or replayed automatically"
                    if reason
                    else "the durable admission records contain no execution for this reviewed "
                    "submission; resubmit only through an explicit action after refreshing the "
                    "current Preview state"
                ),
            }
        return {
            "outcome": "known",
            "reason": None,
            "executionId": execution.execution_id,
            "taskId": execution.task_id,
            "status": execution.status.value,
            "selectedItemIds": list(execution.selected_item_ids),
            "completedItemCount": sum(
                1 for item in execution.items if item.status is ManualExecutionItemStatus.SUCCESS
            ),
            "failedItemCount": sum(
                1 for item in execution.items if item.status is ManualExecutionItemStatus.FAILED
            ),
            "sideEffects": "none",
            "nextAction": (
                "open the unified Operations run for this admitted work; the outcome is "
                "durable and this read never replayed it"
            ),
        }

    def _admission_is_equivalent(
        self,
        execution: ManualExecution,
        authority: ManualExecutionAuthorization,
        submitted: dict[str, object],
    ) -> bool:
        """Bind the durable execution to the submitted reviewed selection exactly.

        The submission is checked against the consumed one-shot authority the
        admission persisted (preview, intent version, destructive flags and
        per-item versions/fingerprints), and the execution is checked against
        both.  Any single difference is a non-match — the same fail-closed
        standard the admission fold applies.
        """

        if (
            submitted["preview_id"] != execution.preview_id
            or authority.preview_id != execution.preview_id
        ):
            return False
        if (
            execution.intent_version != submitted["intent_version"]
            or authority.intent_version != submitted["intent_version"]
        ):
            return False
        if execution.configuration_snapshot_id != authority.configuration_snapshot_id:
            return False
        if execution.configuration_snapshot_digest != authority.configuration_snapshot_digest:
            return False
        if authority.allow_overwrite != execution.allow_overwrite:
            return False
        if authority.allow_source_cleanup != execution.allow_source_cleanup:
            return False
        if bool(submitted["allow_overwrite"]) != execution.allow_overwrite:
            return False
        if bool(submitted["allow_source_cleanup"]) != execution.allow_source_cleanup:
            return False
        selected = set(execution.selected_item_ids)
        if selected != {scope.item_id for scope in authority.scope}:
            return False
        if selected != submitted["selected_item_ids"]:
            return False
        scopes = {scope.item_id: scope for scope in authority.scope}
        if {item.item_id for item in execution.items} != selected:
            return False
        for item in execution.items:
            scope = scopes[item.item_id]
            if (
                item.preview_item_id != scope.preview_item_id
                or item.item_version != scope.item_version
                or item.source_fingerprint != scope.source_fingerprint
                or item.plan_fingerprint != scope.plan_fingerprint
            ):
                return False
        return True

    @staticmethod
    def _bounded_id(value: object, label: str) -> str:
        if not isinstance(value, str) or not value.strip() or len(value) > MAX_MANUAL_ID_LENGTH:
            raise ManualExecutionError(
                f"admission reconciliation {label} is invalid", code="malformed_request"
            )
        return value.strip()

    @staticmethod
    def _bounded_ids(values: object) -> tuple[str, ...]:
        if not isinstance(values, (tuple, list)):
            raise ManualExecutionError(
                "admission reconciliation item selection is invalid", code="malformed_request"
            )
        return tuple(
            ManualOrganizeExecutionService._bounded_id(value, "item ID") for value in values
        )

    @staticmethod
    def _validate_effect_flags(allow_overwrite: object, allow_source_cleanup: object) -> None:
        for name, value in (
            ("allowOverwrite", allow_overwrite),
            ("allowSourceCleanup", allow_source_cleanup),
        ):
            if not isinstance(value, bool):
                raise ManualExecutionError(
                    f"admission reconciliation {name} must be boolean",
                    code="malformed_request",
                )

    def _load_execution_authority(self, execution) -> ManualExecutionAuthorization:
        """Reload the exact consumed one-shot authority that admitted the execution."""

        getter = getattr(self._repository, "get_manual_execution_authorization", None)
        value = getter(execution.authorization_id) if callable(getter) else None
        if value is None or value.execution_id != execution.execution_id:
            raise ManualExecutionError(
                "the admitted execution no longer has its exact persisted authority",
                code="authorization_unavailable",
                status=503,
                next_action="inspect the durable execution; automatic replay is refused",
            )
        if (
            value.preview_id != execution.preview_id
            or value.intent_version != execution.intent_version
            or value.configuration_snapshot_id != execution.configuration_snapshot_id
            or value.configuration_snapshot_digest != execution.configuration_snapshot_digest
            or value.allow_overwrite != execution.allow_overwrite
            or value.allow_source_cleanup != execution.allow_source_cleanup
        ):
            raise ManualExecutionError(
                "the admitted execution authority binding changed",
                code="authorization_changed",
                next_action="inspect the durable execution; automatic replay is refused",
            )
        return value

    def _reconstruct_reviewed_scope(self, authority):
        """Reload the exact reviewed items, pinned runtime and Storage adapters.

        The Worker already owns a durably admitted execution, so this reload
        reads the immutable Preview record (see ``_durable_preview``) and relies
        on the per-item revalidation below instead of a read-time projection.
        """

        preview = self._durable_preview(authority.preview_id)
        self._validate_preview_parent(
            preview, authority.configuration_snapshot_id, authority.configuration_snapshot_digest
        )
        selected = self._selected_authorized_items(preview, authority)
        runtime = self._load_runtime(
            authority.configuration_snapshot_id, authority.configuration_snapshot_digest
        )
        storage_ids: set[str] = set()
        for item in selected:
            storage_ids.update(self._plan_storage_ids(item.plan))
        storages = self._create_storages(runtime, storage_ids)
        return selected, storages, runtime

    def _fail_pending_before_mutation(
        self,
        execution: ManualExecution,
        error: ManualExecutionError,
        *,
        task_context=None,
    ) -> ManualExecution:
        """Publish one truthful pre-mutation failure for every unfinished item.

        The recheck found that the exact reviewed work can no longer run.  No
        Storage mutation happened, so every unfinished item is closed with
        effect certainty ``none`` and a fresh-Preview next action instead of
        silently claiming success or leaving the execution running forever.
        """

        if task_context is not None:
            # The Task kernel owns the Task/item/Result publication.  Publishing
            # each pre-mutation failure through the ordinary fenced item path
            # keeps a kernel-managed Task from being rewritten by the legacy
            # recovery writer; nothing here invokes Storage.
            for item in execution.items:
                if item.status in _TERMINAL_ITEM_STATUSES:
                    continue
                plan = self._recovery_plan(item)
                result = ExecutionResult(
                    ExecutionStatus.FAILED,
                    plan.operation,
                    plan.source,
                    plan.target,
                    plan_id=plan.plan_id,
                    resolved_destination=plan.target,
                    errors=(_safe_error(error),),
                    effect_certainty=ExecutionEffectCertainty.NONE,
                )
                execution = self._publish_item_outcome(
                    execution,
                    item,
                    plan,
                    result,
                    self._plan_locks(plan),
                    stage="revalidation_failed",
                    task_context=task_context,
                )
            return self.get(execution.execution_id)
        plans = {item.item_id: self._recovery_plan(item) for item in execution.items}
        return self._reconcile_unfinished(
            execution,
            plans,
            audit_action="worker_recheck_rejected",
            audit_details={
                "boundary": "before_organizer_executor",
                "code": getattr(error, "code", "manual_execution_rejected"),
            },
        )

    def _run_worker_items(
        self,
        execution: ManualExecution,
        selected: Sequence,
        *,
        storages,
        runtime,
        authority: ManualExecutionAuthorization,
        heartbeat: Callable[[], bool] | None,
        task_context=None,
    ) -> ManualExecution:
        for preview_item in selected:
            execution = self.get(execution.execution_id)
            item = next(
                (value for value in execution.items if value.item_id == preview_item.item_id),
                None,
            )
            if item is None or item.status in _TERMINAL_ITEM_STATUSES:
                continue
            if heartbeat is not None and not heartbeat():
                raise ManualExecutionError(
                    "the Processing Worker lease was lost before the next mutation",
                    code="claim_lost",
                    next_action="inspect the durable execution; automatic replay is refused",
                )
            unproved = self._unproved_paths(execution, exclude=item)
            try:
                self._validate_plan_authority(
                    preview_item.plan, authority.allow_overwrite, authority.allow_source_cleanup
                )
                plan = self._plan_from_document(preview_item.plan, preview_item, runtime)
                self._validate_runtime_policy(plan, preview_item, runtime)
                self._validate_current_storage(plan, preview_item, authority, storages)
            except ManualExecutionError as error:
                execution = self._publish_pre_mutation_failure(
                    execution, item, error, storages, task_context=task_context
                )
                continue
            locks = self._plan_locks(plan)
            if self._path_conflict(self._mutation_paths(plan), unproved):
                # A sibling of this same confirmed batch left an unproved effect
                # on one of these exact paths.  Its evidence decides this item:
                # nothing is written for it, and the operator inspects the real
                # Storage state instead of a second blind request.
                execution = self._publish_pre_mutation_failure(
                    execution,
                    item,
                    ManualExecutionError(
                        "an earlier item of this confirmed batch left an unverified effect "
                        "on one of these paths",
                        code="path_unverified",
                        next_action=(
                            "inspect the earlier item's Result and the actual Storage state, "
                            "then request a fresh Preview"
                        ),
                    ),
                    storages,
                    stage="path_unverified",
                    task_context=task_context,
                )
                continue
            if not self._locks_owned(execution.task_id, locks):
                execution = self._publish_pre_mutation_failure(
                    execution,
                    item,
                    ManualExecutionError(
                        "the exact Storage fence was lost before execution",
                        code="concurrent_execution",
                        next_action="inspect the durable Task and request a fresh Preview",
                    ),
                    storages,
                    task_context=task_context,
                )
                continue
            execution = self._mutate_worker_item(
                execution,
                item,
                plan,
                locks,
                storages,
                protected_paths=unproved,
                heartbeat=heartbeat,
                task_context=task_context,
            )
        return self.get(execution.execution_id)

    def _live_mutation_authority(
        self,
        execution: ManualExecution,
        locks: Sequence[tuple[str, str]],
        *,
        heartbeat: Callable[[], bool] | None,
        task_context=None,
    ) -> Callable[[OrganizePlan, str], None]:
        """Recheck live ownership and control before one native request.

        The same confirmed batch is a human-authorized work list, not a blanket
        permission for every later native request: a cancel accepted or a claim
        replaced during an adapter's settle wait must stop the next request of
        the file whose earlier request already returned.  The executor turns a
        refusal into that item's own outcome, so an acknowledged earlier step
        keeps its evidence while nothing new is written.
        """

        def check(_plan: OrganizePlan, _boundary: str) -> None:
            if heartbeat is not None and not heartbeat():
                raise ManualExecutionError(
                    "the Processing Worker lease was lost before the next mutation",
                    code="claim_lost",
                    next_action=(
                        "inspect the durable TaskItem and the actual Storage state; "
                        "automatic replay is refused"
                    ),
                )
            if task_context is not None:
                scheduling, claim = task_context
                state = scheduling.state(claim.task_id)
                if state is None:
                    raise ManualExecutionError(
                        "the Task control state could not be read before the next mutation",
                        code="execution_unavailable",
                        next_action="restore the runtime Task repository, then inspect the item",
                    )
                if state.control_request is not None:
                    raise ManualExecutionError(
                        "an accepted Task control stopped the next mutation",
                        code="execution_stopped",
                        next_action=(
                            "inspect the completed item results; unfinished items were not replayed"
                        ),
                    )
                if (
                    state.claim_token != claim.claim_token
                    or state.claim_generation != claim.generation
                ):
                    raise ManualExecutionError(
                        "the Processing Worker claim was replaced before the next mutation",
                        code="claim_lost",
                        next_action=(
                            "inspect the durable TaskItem and the actual Storage state; "
                            "automatic replay is refused"
                        ),
                    )
            if not self._locks_owned(execution.task_id, locks):
                raise ManualExecutionError(
                    "the exact Storage fence was lost before the next mutation",
                    code="concurrent_execution",
                    next_action="inspect the durable Task and request a fresh Preview",
                )

        return check

    def _publish_pre_mutation_failure(
        self,
        execution: ManualExecution,
        item: ManualExecutionItem,
        error: ManualExecutionError,
        storages,
        *,
        stage: str = "revalidation_failed",
        task_context=None,
    ) -> ManualExecution:
        """Close one item that was rechecked and refused before any mutation."""

        plan = self._recovery_plan(item)
        result = ExecutionResult(
            ExecutionStatus.FAILED,
            plan.operation,
            plan.source,
            plan.target,
            plan_id=plan.plan_id,
            resolved_destination=plan.target,
            errors=(_safe_error(error),),
            effect_certainty=ExecutionEffectCertainty.NONE,
        )
        return self._publish_item_outcome(
            execution,
            item,
            plan,
            result,
            self._plan_locks(plan),
            stage=stage,
            next_action=getattr(error, "next_action", None),
            storages=storages,
            task_context=task_context,
        )

    def _mutate_worker_item(
        self,
        execution: ManualExecution,
        item: ManualExecutionItem,
        plan: OrganizePlan,
        locks: Sequence[tuple[str, str]],
        storages,
        *,
        protected_paths: Sequence[tuple[str, str]] = (),
        heartbeat: Callable[[], bool] | None = None,
        task_context=None,
    ) -> ManualExecution:
        """Publish the running boundary, run OrganizerExecutor once, then record it."""

        now = self._clock()
        task_item = self._repository.get_item(item.task_item_id)
        if task_item is None:
            raise ManualExecutionError(
                "admitted Task scope could not be reloaded",
                code="execution_unavailable",
                status=503,
            )
        running_item = replace(
            item,
            status=ManualExecutionItemStatus.RUNNING,
            stage="organizing",
            updated_at=now,
        )
        try:
            if task_context is not None:
                task_service, task_claim = task_context
                running_task_item = task_service.begin_existing_item(
                    task_claim, task_item, stage="organizing", now=now
                )
            else:
                running_task_item = replace(
                    task_item,
                    status=TaskItemStatus.PROCESSING,
                    stage="organizing",
                    attempts=task_item.attempts + 1,
                    updated_at=now,
                )
                self._repository.upsert_item(running_task_item)
            self._repository.update_manual_execution_item(running_item)
        except Exception:
            if task_context is None:
                self._reconcile_unfinished(
                    execution,
                    {item.item_id: plan},
                    audit_action="execution_start_interrupted",
                    audit_details={"boundary": "before_organizer_executor"},
                )
            raise
        if task_context is not None:
            task_service, task_claim = task_context
            task_service.begin_mutation(
                task_claim,
                running_task_item,
                plan.operation.value if hasattr(plan.operation, "value") else str(plan.operation),
                now=now,
            )
        result = (
            self._execute_plan(
                plan,
                storages,
                protected_paths=protected_paths,
                # A confirmed Files pass keeps exactly the same live boundary as
                # the scheduled one: the claim, an accepted control and the
                # exact Storage fences are rechecked immediately before every
                # native request the executor has not sent yet.
                mutation_authority=self._live_mutation_authority(
                    execution, locks, heartbeat=heartbeat, task_context=task_context
                ),
            )
            if self._locks_owned(execution.task_id, locks)
            else ExecutionResult(
                ExecutionStatus.FAILED,
                plan.operation,
                plan.source,
                plan.target,
                plan_id=plan.plan_id,
                resolved_destination=plan.target,
                errors=("the exact Storage fence was lost before mutation",),
                effect_certainty=ExecutionEffectCertainty.NONE,
            )
        )
        return self._publish_item_outcome(
            execution,
            item,
            plan,
            result,
            locks,
            task_item=running_task_item,
            storages=storages,
            task_context=task_context,
        )

    def _publish_item_outcome(
        self,
        execution: ManualExecution,
        item: ManualExecutionItem,
        plan: OrganizePlan,
        result: ExecutionResult,
        locks: Sequence[tuple[str, str]],
        *,
        stage: str | None = None,
        next_action: str | None = None,
        task_item: PersistentTaskItem | None = None,
        storages=None,
        task_context=None,
    ) -> ManualExecution:
        """Persist exactly one independent item outcome with its Result and effects."""

        result_record = self._result_record(execution, item, plan, result)
        effects = self._effects(item, plan, result)
        terminal_item = replace(
            item,
            status=self._item_status(result.status),
            stage=stage or self._item_stage(result),
            result_id=result_record.result_id,
            effect_certainty=result.effect_certainty.value,
            completed_operations=result.completed_operations,
            uncertain_effects=result.uncertain_effects,
            error=self._result_error(result),
            next_action=next_action or self._next_action(result),
            effects=effects,
            updated_at=self._clock(),
        )
        current_task_item = task_item or self._repository.get_item(item.task_item_id)
        task = self._repository.get_task(execution.task_id)
        if current_task_item is None or task is None:
            raise ManualExecutionError(
                "admitted Task scope could not be reloaded",
                code="execution_unavailable",
                status=503,
            )
        if task_context is not None and current_task_item.status is not TaskItemStatus.PROCESSING:
            task_service, task_claim = task_context
            current_task_item = task_service.begin_existing_item(
                task_claim,
                current_task_item,
                stage=stage or "organizing",
                now=terminal_item.updated_at,
            )
        terminal_task_item = replace(
            current_task_item,
            status=self._task_item_status(terminal_item.status),
            stage=terminal_item.stage,
            updated_at=terminal_item.updated_at,
            plan_id=plan.plan_id,
            destination_storage_id=plan.target_storage_id,
            destination_path=plan.target,
            execution_status=result.status.value,
            error=terminal_item.error,
        )
        current_items = tuple(
            terminal_item if value.item_id == terminal_item.item_id else value
            for value in execution.items
        )
        execution = replace(
            execution,
            items=current_items,
            **self._aggregate_execution(current_items),
            updated_at=terminal_item.updated_at,
        )
        task = self._task_after_item(
            task,
            terminal_task_item,
            current_items,
            execution,
            # A kernel-managed Task's aggregate describes every concrete source
            # it owns, not only the subset this execution confirmed.  The
            # terminal row is overlaid because it is published in the same
            # transaction below.
            durable_items=(
                self._durable_task_items(task.task_id, overrides=(terminal_task_item,))
                if task_context is not None
                else None
            ),
        )
        task_fence = None
        if task_context is not None:
            task_service, task_claim = task_context
            task_fence = task_claim.fence(self._clock())
        try:
            self._repository.complete_manual_execution_item(
                execution,
                terminal_item,
                terminal_task_item,
                task,
                result_record,
                effects,
                tuple(locks),
                task_fence=task_fence,
            )
        except Exception:
            if task_context is not None:
                # A kernel-managed Task keeps its in-flight mutation boundary
                # unchanged on a failed publication.  The legacy reconciliation
                # writer must not rewrite that Task or its items; the engine
                # leaves the uncertain effect for the documented inspection path.
                raise
            recovery_execution = replace(
                execution,
                items=tuple(
                    item if value.item_id == terminal_item.item_id else value
                    for value in execution.items
                ),
            )
            uncertain_result = self._uncertain_publication_result(result)
            self._reconcile_unfinished(
                recovery_execution,
                {value.item_id: self._recovery_plan(value) for value in recovery_execution.items},
                uncertain_results={terminal_item.item_id: uncertain_result},
                storages=storages,
                audit_action="result_publication_interrupted",
                audit_details={"boundary": "after_organizer_executor"},
            )
            raise
        loaded = self._repository.get_manual_execution(execution.execution_id)
        if loaded is None:
            raise ManualExecutionError(
                "manual execution could not be reloaded after publication",
                code="execution_unavailable",
                status=503,
            )
        return loaded

    def get(self, execution_id: str) -> ManualExecution:
        getter = getattr(self._repository, "get_manual_execution", None)
        value = getter(execution_id) if callable(getter) else None
        if value is None:
            raise ManualExecutionError(
                "manual execution was not found", code="execution_not_found", status=404
            )
        return value

    get_execution = get

    def reconcile(
        self,
        execution_id: str,
        *,
        actor: str,
        permission: str = "execute_manual_organize",
        confirmation: bool,
    ) -> ManualExecution:
        """Close an interrupted exact execution without invoking OrganizerExecutor.

        ``ADMITTED`` means no item has published a running boundary.  ``RUNNING`` means the
        executor may have crossed the Storage mutation boundary.  Both states therefore require
        an explicit, authenticated reconciliation action; this method never retries or rebuilds
        the reviewed plan.
        """

        actor = self._actor(actor)
        permission = self._permission(permission)
        self._require_confirmation(confirmation)
        execution = self.get(execution_id)
        authority = self.get_authorization(execution.authorization_id)
        if authority.actor != actor or execution.actor != actor:
            raise ManualExecutionError(
                "execution actor does not match the durable execution subject",
                code="authorization_actor_mismatch",
                status=403,
            )
        if permission != authority.permission:
            raise ManualExecutionError(
                "current permission does not match the durable execution subject",
                code="authorization_permission_mismatch",
                status=403,
            )
        if execution.status in {
            ManualExecutionStatus.COMPLETED,
            ManualExecutionStatus.PARTIAL_SUCCESS,
            ManualExecutionStatus.FAILED,
            ManualExecutionStatus.CANCELLED,
        }:
            return execution
        if execution.status not in {
            ManualExecutionStatus.ADMITTED,
            ManualExecutionStatus.RUNNING,
        }:
            raise ManualExecutionError(
                "manual execution is not in an interruptible state",
                code="execution_state_invalid",
                next_action="inspect the durable execution and Task checkpoint",
            )
        plan_by_item = {item.item_id: self._recovery_plan(item) for item in execution.items}
        return self._reconcile_unfinished(
            execution,
            plan_by_item,
            storages=self._recovery_storages(execution, plan_by_item),
            audit_action="manual_execution_reconciled",
            audit_details={"boundary": "explicit_restart_reconciliation"},
        )

    reconcile_execution = reconcile

    def document(self, execution_id: str) -> dict[str, object]:
        value = self.get(execution_id)
        document = value.document()
        results = {
            result.item_id: result for result in self._repository.list_results(value.task_id)
        }
        for item in document["items"]:
            task_item_id = item["taskItemId"]
            result = results.get(task_item_id)
            item["primaryCompleted"] = result.primary_completed if result else False
            item["attachmentResults"] = list(result.attachment_results) if result else []
            try:
                checkpoint = self._checkpoint_service.get(task_item_id, task_id=value.task_id)
            except (LookupError, ValueError):
                checkpoint = None
            item["checkpoint"] = checkpoint.document() if checkpoint is not None else None
            item["checkpointPath"] = f"/api/tasks/{value.task_id}/items/{task_item_id}"
        audit_reader = getattr(self._repository, "list_manual_execution_authorization_audit", None)
        if callable(audit_reader):
            item = document.get("authorizationId")
            document["authorizationAudit"] = [value.document() for value in audit_reader(item)]
        document["links"] = self._execution_links(value)
        return redact_manual_value(document)

    execution_document = document

    def discovery_for_intent(self, intent_id: str, *, limit: int = 100) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        authorizations, auth_truncated = self._related_authorizations("intent", intent_id, limit)
        executions, execution_truncated = self._related_executions("intent", intent_id, limit)
        return self._discovery_document(
            authorizations,
            executions,
            truncated=auth_truncated or execution_truncated,
        )

    def discovery_for_preview(self, preview_id: str, *, limit: int = 100) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        authorizations, auth_truncated = self._related_authorizations("preview", preview_id, limit)
        executions, execution_truncated = self._related_executions("preview", preview_id, limit)
        return self._discovery_document(
            authorizations,
            executions,
            truncated=auth_truncated or execution_truncated,
        )

    def discovery_for_task(self, task_id: str, *, limit: int = 100) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        executions, truncated = self._related_executions("task", task_id, limit)
        return self._discovery_document((), executions, truncated=truncated)

    def discovery_for_task_item(
        self, task_id: str, task_item_id: str, *, limit: int = 100
    ) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        reader = getattr(self._repository, "list_manual_executions_for_task_item", None)
        executions, truncated = self._bounded_related(reader, (task_id, task_item_id), limit)
        return self._discovery_document((), executions, truncated=truncated)

    def discovery_for_source(
        self, storage_id: str, path: str, *, limit: int = 100
    ) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        reader = getattr(self._repository, "list_manual_executions_for_source", None)
        executions, truncated = self._bounded_related(reader, (storage_id, path), limit)
        return self._discovery_document((), executions, truncated=truncated)

    @staticmethod
    def _discovery_limit(limit: int) -> int:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("manual execution discovery limit must be between 1 and 100")
        return limit

    def _related_authorizations(
        self, relation: str, value: str, limit: int
    ) -> tuple[tuple[ManualExecutionAuthorization, ...], bool]:
        reader = getattr(
            self._repository,
            f"list_manual_execution_authorizations_for_{relation}",
            None,
        )
        return self._bounded_related(reader, (value,), limit)

    def _related_executions(
        self, relation: str, value: str, limit: int
    ) -> tuple[tuple[ManualExecution, ...], bool]:
        reader = getattr(self._repository, f"list_manual_executions_for_{relation}", None)
        return self._bounded_related(reader, (value,), limit)

    @staticmethod
    def _bounded_related(reader, arguments: tuple[object, ...], limit: int):
        if not callable(reader):
            return (), False
        values = tuple(reader(*arguments, limit=limit + 1))
        return values[:limit], len(values) > limit

    @classmethod
    def _discovery_document(
        cls,
        authorizations: Sequence[ManualExecutionAuthorization],
        executions: Sequence[ManualExecution],
        *,
        truncated: bool,
    ) -> dict[str, object]:
        document = {
            "authorizations": [cls._authorization_summary(value) for value in authorizations],
            "executions": [cls._execution_summary(value) for value in executions],
            "truncated": truncated,
            "sideEffects": "none",
            "nextAction": (
                "inspect the linked authorization or execution; reconcile admitted or running "
                "execution explicitly"
                if any(
                    value.status
                    in {
                        ManualExecutionStatus.ADMITTED,
                        ManualExecutionStatus.RUNNING,
                    }
                    for value in executions
                )
                else "inspect the linked authorization or durable execution state"
            ),
        }
        return redact_manual_value(document)

    @classmethod
    def _authorization_summary(cls, value: ManualExecutionAuthorization) -> dict[str, object]:
        return {
            "authorizationId": value.authorization_id,
            "previewId": value.preview_id,
            "intentId": value.intent_id,
            "actor": value.actor,
            "status": value.status.value,
            "scopeItemIds": [item.item_id for item in value.scope],
            "executionId": value.execution_id,
            "createdAt": value.created_at.isoformat(),
            "expiresAt": value.expires_at.isoformat(),
            "links": cls._authorization_links(value),
            "nextAction": value.document()["nextAction"],
        }

    @classmethod
    def _execution_summary(cls, value: ManualExecution) -> dict[str, object]:
        return {
            "executionId": value.execution_id,
            "authorizationId": value.authorization_id,
            "previewId": value.preview_id,
            "intentId": value.intent_id,
            "taskId": value.task_id,
            "actor": value.actor,
            "status": value.status.value,
            "selectedItemIds": list(value.selected_item_ids),
            "unselectedItemIds": list(value.unselected_item_ids),
            "items": [
                {
                    "itemId": item.item_id,
                    "taskItemId": item.task_item_id,
                    "status": item.status.value,
                    "resultId": item.result_id,
                    "checkpointPath": f"/api/tasks/{item.task_id}/items/{item.task_item_id}",
                }
                for item in value.items
            ],
            "createdAt": value.created_at.isoformat(),
            "updatedAt": value.updated_at.isoformat(),
            "links": cls._execution_links(value),
            "nextAction": value.next_action,
        }

    @staticmethod
    def _authorization_links(value: ManualExecutionAuthorization) -> dict[str, str]:
        links = {
            "preview": (f"/api/operations/organize/previews/{quote(value.preview_id, safe='')}"),
            "intent": (f"/api/operations/organize/intents/{quote(value.intent_id, safe='')}"),
        }
        if value.execution_id:
            links["execution"] = (
                f"/api/operations/organize/executions/{quote(value.execution_id, safe='')}"
            )
        return links

    @staticmethod
    def _execution_links(value: ManualExecution) -> dict[str, str]:
        links = {
            "execution": (
                f"/api/operations/organize/executions/{quote(value.execution_id, safe='')}"
            ),
            "preview": (f"/api/operations/organize/previews/{quote(value.preview_id, safe='')}"),
            "intent": f"/api/operations/organize/intents/{quote(value.intent_id, safe='')}",
            "task": f"/api/tasks/{quote(value.task_id, safe='')}",
        }
        if value.status in {ManualExecutionStatus.ADMITTED, ManualExecutionStatus.RUNNING}:
            query = urlencode(
                {
                    "itemIds": ",".join(value.selected_item_ids),
                    "expectedIntentVersion": value.intent_version,
                    "allowOverwrite": "true" if value.allow_overwrite else "false",
                    "allowSourceCleanup": "true" if value.allow_source_cleanup else "false",
                }
            )
            links["reconcile"] = (
                "/api/operations/organize/previews/"
                f"{quote(value.preview_id, safe='')}/admission?{query}"
            )
        return links

    def _preview(self, preview_id):
        """Read one exact Preview with its normal read-time staleness projection.

        ``authorize()`` and the Web admission boundary rely on this projection:
        once part of a reviewed scope has been organized, the recorded per-item
        Result changes that source's evidence versions, the read derives "this
        item's inputs changed" and the surviving sibling must be re-analyzed
        under a fresh Preview instead of being authorized against the old one.
        """

        try:
            return self._preview_service.get(preview_id)
        except ManualExecutionError:
            raise
        except Exception as error:
            if getattr(error, "status", None) == 404:
                raise ManualExecutionError(
                    "manual Preview was not found",
                    code="preview_not_found",
                    status=404,
                ) from error
            raise ManualExecutionError(
                _safe_error(error),
                code=getattr(error, "code", "preview_unavailable"),
                status=getattr(error, "status", 409),
                next_action=getattr(
                    error,
                    "next_action",
                    "reload the manual intent and request a fresh Preview",
                ),
                details=getattr(error, "details", {}),
            ) from error

    def _durable_preview(self, preview_id):
        """Read one immutable durable Preview without any read-time projection.

        The Worker reloads the reviewed Preview *after* admission, and it may
        do so while sibling executions of the same Preview are still queued: an
        earlier run records a per-item Result, which changes that source's
        result-evidence versions, so a service read projection can legitimately
        derive "this item's inputs changed" and turn the whole reload into
        stale evidence this execution never depends on.  The executor's own
        revalidation is the exact, per-item authority — it re-checks each
        item's source identity, pinned runtime, policy, capability, conflicts
        and Storage fence immediately before that item's own mutation — so the
        Worker's scope reload reads the immutable durable record instead, and a
        genuinely stale reviewed item is still refused by
        ``_selected_authorized_items`` and the pre-mutation checks.
        """

        try:
            repository = getattr(self._preview_service, "_repository", None)
            reader = getattr(repository, "get_manual_preview", None)
            if callable(reader):
                value = reader(preview_id)
                if value is not None:
                    return value
        except ManualExecutionError:
            raise
        except Exception as error:
            raise ManualExecutionError(
                _safe_error(error),
                code=getattr(error, "code", "preview_unavailable"),
                status=getattr(error, "status", 409),
                next_action=getattr(
                    error,
                    "next_action",
                    "reload the manual intent and request a fresh Preview",
                ),
                details=getattr(error, "details", {}),
            ) from error
        return self._preview(preview_id)

    def _intent(self, intent_id):
        if self._intent_service is None:
            raise ManualExecutionError(
                "manual intent service is unavailable", code="execution_unavailable", status=503
            )
        try:
            return self._intent_service.get(intent_id)
        except Exception as error:
            raise ManualExecutionError(
                "manual intent could not be reloaded",
                code="intent_unavailable",
                status=404 if getattr(error, "status", None) == 404 else 503,
            ) from error

    @staticmethod
    def _validate_preview_parent(preview, snapshot_id, snapshot_digest) -> None:
        if not preview.current:
            raise ManualExecutionError(
                "the reviewed Preview is historical or stale",
                code="preview_stale",
                next_action="request a fresh Preview from the current intent",
            )
        if snapshot_id is not None and snapshot_id != preview.configuration_snapshot_id:
            raise ManualExecutionError(
                "the Preview configuration snapshot does not match the request",
                code="snapshot_stale",
            )
        if snapshot_digest is not None and snapshot_digest != preview.configuration_snapshot_digest:
            raise ManualExecutionError(
                "the Preview configuration digest does not match the request",
                code="snapshot_stale",
            )

    def _select_preview_items(self, preview, item_ids):
        if isinstance(item_ids, (str, bytes)):
            raise ManualExecutionError(
                "itemIds must be a bounded array", code="malformed_selection"
            )
        try:
            values = tuple(item_ids)
        except TypeError as error:
            raise ManualExecutionError(
                "itemIds must be a bounded array", code="malformed_selection"
            ) from error
        if not 1 <= len(values) <= self._max_items:
            raise ManualExecutionError(
                f"execution selection must contain between 1 and {self._max_items} items",
                code="execution_over_limit" if values else "selection_empty",
            )
        if any(not isinstance(value, str) or not value.strip() for value in values):
            raise ManualExecutionError(
                "itemIds must contain non-empty strings", code="malformed_selection"
            )
        if len(set(values)) != len(values):
            raise ManualExecutionError(
                "itemIds must not contain duplicates", code="duplicate_selection"
            )
        by_id = {item.item_id: item for item in preview.items}
        missing = [value for value in values if value not in by_id]
        if missing:
            raise ManualExecutionError(
                "selected item is not part of this Preview",
                code="item_not_found",
                status=404,
                details={"itemId": missing[0]},
            )
        return tuple(sorted((by_id[value] for value in values), key=lambda item: item.position))

    @staticmethod
    def _versions(items, supplied):
        if supplied is None:
            return {item.item_id: item.item_version for item in items}
        if isinstance(supplied, Mapping):
            if set(supplied) != {item.item_id for item in items}:
                raise ManualExecutionError(
                    "expectedItemVersions must cover exactly the selected items",
                    code="malformed_version",
                )
            values = dict(supplied)
        else:
            if isinstance(supplied, (str, bytes)):
                raise ManualExecutionError(
                    "expectedItemVersions must be an object", code="malformed_version"
                )
            try:
                sequence = tuple(supplied)
            except TypeError as error:
                raise ManualExecutionError(
                    "expectedItemVersions must be an object", code="malformed_version"
                ) from error
            if len(sequence) != len(items):
                raise ManualExecutionError(
                    "expectedItemVersions must cover exactly the selected items",
                    code="malformed_version",
                )
            values = {item.item_id: sequence[index] for index, item in enumerate(items)}
        for item_id, value in values.items():
            ManualOrganizeExecutionService._positive_version(
                value, f"expectedItemVersions[{item_id}]"
            )
        return values

    @staticmethod
    def _positive_version(value, label):
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise ManualExecutionError(
                f"{label} must be a positive integer", code="malformed_version"
            )

    @staticmethod
    def _actor(actor):
        if not isinstance(actor, str) or not actor.strip() or len(actor) > 200:
            raise ManualExecutionError("execution actor is invalid", code="invalid_actor")
        return actor.strip()

    @staticmethod
    def _permission(permission):
        if permission != MANUAL_EXECUTION_PERMISSION:
            raise ManualExecutionError(
                "manual execution permission is invalid",
                code="invalid_permission",
                status=403,
            )
        return permission

    @staticmethod
    def _require_confirmation(value):
        if value is not True:
            raise ManualExecutionError(
                "explicit execution confirmation is required",
                code="confirmation_required",
                status=400,
            )

    @staticmethod
    def _require_bool(value, label):
        if not isinstance(value, bool):
            raise ManualExecutionError(
                f"{label} must be boolean", code="malformed_request", status=400
            )

    def _ttl(self, value):
        if value is None:
            return self._maximum_ttl_seconds
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not 1 <= value <= self._maximum_ttl_seconds
        ):
            raise ManualExecutionError(
                f"ttlSeconds must be between 1 and {self._maximum_ttl_seconds}",
                code="invalid_ttl",
                status=400,
            )
        return value

    @staticmethod
    def _validate_plan_authority(plan, allow_overwrite, allow_source_cleanup):
        if not isinstance(plan, dict) or not plan.get("zeroMutation", False):
            raise ManualExecutionError(
                "the persisted Preview plan is unavailable or invalid",
                code="plan_unavailable",
                next_action="request a fresh Preview",
            )
        execution_plan = plan.get("executionPlan")
        if not isinstance(execution_plan, dict):
            raise ManualExecutionError(
                "the persisted Preview does not contain exact executor input",
                code="plan_unavailable",
                next_action="request a fresh Preview",
            )
        if bool(execution_plan.get("overwriteAuthorized")) and not allow_overwrite:
            raise ManualExecutionError(
                "the reviewed plan requires explicit overwrite authority",
                code="overwrite_authority_required",
                next_action="explicitly confirm the authorized overwrite in a fresh request",
            )
        if allow_overwrite and not bool(execution_plan.get("overwriteAuthorized")):
            raise ManualExecutionError(
                "overwrite authority cannot broaden a reviewed plan",
                code="scope_changed",
            )
        cleanup = execution_plan.get("sourceDirectoryCleanup")
        cleanup_enabled = isinstance(cleanup, dict) and cleanup.get("mode") not in {None, "none"}
        if cleanup_enabled and not allow_source_cleanup:
            raise ManualExecutionError(
                "the reviewed plan requires explicit source-cleanup authority",
                code="source_cleanup_authority_required",
                next_action="explicitly confirm source cleanup or choose a plan without cleanup",
            )
        if allow_source_cleanup and not cleanup_enabled:
            raise ManualExecutionError(
                "source-cleanup authority cannot broaden a reviewed plan", code="scope_changed"
            )
        capabilities = plan.get("capabilities")
        if not isinstance(capabilities, dict):
            raise ManualExecutionError(
                "the persisted Preview capability evidence is invalid",
                code="plan_unavailable",
            )
        if capabilities.get("verdict") == "capability_gap":
            raise ManualExecutionError(
                "the reviewed plan has a Storage capability gap",
                code="capability_gap",
                next_action="repair the configured Storage capability and request a fresh Preview",
            )
        if plan.get("conflicts"):
            raise ManualExecutionError(
                "the reviewed plan still has unresolved conflicts",
                code="conflict_pending",
                next_action="resolve the affected conflict and request a fresh Preview",
            )

    def _selected_authorized_items(self, preview, authority):
        ids = tuple(scope.item_id for scope in authority.scope)
        items = self._select_preview_items(preview, ids)
        by_id = {scope.item_id: scope for scope in authority.scope}
        for item in items:
            scope = by_id[item.item_id]
            if (
                item.plan_fingerprint != _fingerprint(item.plan)
                or item.preview_item_id != scope.preview_item_id
                or item.item_version != scope.item_version
                or item.source_fingerprint != scope.source_fingerprint
                or item.plan_fingerprint != scope.plan_fingerprint
                or item.source.document() != scope.source.document()
                or item.choice.document() != scope.choice.document()
            ):
                raise ManualExecutionError(
                    "a reviewed Preview item changed after authorization",
                    code="item_stale",
                    next_action="request a fresh Preview and authorization",
                    details={"itemId": item.item_id},
                )
        return items

    def _prefer_concurrent_authorization_state(
        self,
        authority: ManualExecutionAuthorization,
        validation_error: ManualExecutionError,
    ) -> None:
        """Prefer a concurrently committed one-shot decision over stale preflight I/O.

        Storage validation intentionally runs before atomic admission.  A concurrent winner can
        therefore consume the authority and move the source while this request is still validating
        the same reviewed plan.  Re-read only for validation outcomes that the winner's mutation can
        change; an authorization that remains ACTIVE preserves the original validation error.
        """

        if validation_error.code not in _CONCURRENT_PREFLIGHT_ERROR_CODES:
            return
        getter = getattr(self._repository, "get_manual_execution_authorization", None)
        if not callable(getter):
            return
        try:
            current = getter(authority.authorization_id)
        except Exception:
            return
        if current is None or current == authority:
            return
        if current.status is ManualExecutionAuthorizationStatus.CONSUMED:
            raise ManualExecutionError(
                "manual execution authorization is consumed",
                code="authorization_consumed",
                next_action="inspect the linked execution; this authority cannot be reused",
            ) from validation_error
        raise ManualExecutionError(
            "manual execution authorization binding changed",
            code="authorization_changed",
            next_action="reload the authorization and inspect its durable state",
        ) from validation_error

    def _load_runtime(self, snapshot_id, snapshot_digest):
        loader = getattr(self._preview_service, "_load_runtime", None)
        if callable(loader):
            try:
                return loader(snapshot_id, snapshot_digest)
            except Exception as error:
                raise ManualExecutionError(
                    "the pinned configuration snapshot is unavailable",
                    code="snapshot_unavailable",
                    status=503,
                    next_action="inspect managed Active configuration and request a fresh Preview",
                ) from error
        if self._runtime_resolver is not None:
            try:
                try:
                    runtime = self._runtime_resolver(snapshot_id, snapshot_digest)
                except TypeError:
                    runtime = self._runtime_resolver()
            except Exception as error:
                raise ManualExecutionError(
                    "the pinned configuration snapshot is unavailable",
                    code="snapshot_unavailable",
                    status=503,
                ) from error
            return runtime
        if self._configuration is not None:
            runtime = self._configuration
            if (
                getattr(runtime, "configuration_snapshot_id", None) != snapshot_id
                or getattr(runtime, "configuration_snapshot_digest", None) != snapshot_digest
            ):
                raise ManualExecutionError(
                    "pinned configuration identity is unavailable", code="snapshot_stale"
                )
            return runtime
        raise ManualExecutionError(
            "manual execution runtime configuration is unavailable",
            code="snapshot_unavailable",
            status=503,
        )

    def _validate_checkpoint_snapshot(self, snapshot_id: str, snapshot_digest: str) -> None:
        """Validate the pinned snapshot without substituting the current Active revision."""

        if self._configuration_service is not None:
            validate = getattr(self._configuration_service, "validate_runtime_snapshot", None)
            require = getattr(self._configuration_service, "require", None)
            verify = getattr(self._configuration_service, "verify_integrity", None)
            if not all(callable(value) for value in (validate, require, verify)):
                raise ValueError("managed snapshot validator is unavailable")
            validate(snapshot_id, snapshot_digest)
            revision = require(snapshot_id)
            verify(revision)
            return
        if self._runtime_resolver is not None:
            try:
                try:
                    runtime = self._runtime_resolver(snapshot_id, snapshot_digest)
                except TypeError:
                    runtime = self._runtime_resolver()
            except Exception as error:
                raise ValueError("pinned runtime snapshot is unavailable") from error
            if isinstance(runtime, Mapping) or not hasattr(runtime, "strategy"):
                raise ValueError("pinned runtime snapshot is invalid")
            if (
                getattr(runtime, "configuration_authority", None) != "MANAGED"
                or getattr(runtime, "configuration_snapshot_id", None) != snapshot_id
                or getattr(runtime, "configuration_snapshot_digest", None) != snapshot_digest
            ):
                raise ValueError("pinned runtime snapshot identity does not match")
            return
        if self._configuration is not None:
            if (
                getattr(self._configuration, "configuration_authority", None) != "MANAGED"
                or getattr(self._configuration, "configuration_snapshot_id", None) != snapshot_id
                or getattr(self._configuration, "configuration_snapshot_digest", None)
                != snapshot_digest
            ):
                raise ValueError("pinned configuration snapshot identity does not match")
            return
        raise ValueError("pinned configuration snapshot is unavailable")

    def _create_storages(self, runtime, ids):
        helper = getattr(self._preview_service, "_create_storages", None)
        try:
            values = (
                helper(runtime, set(ids))
                if callable(helper)
                else runtime.create_storages(external=self._storages, storage_ids=set(ids))
            )
        except Exception as error:
            raise ManualExecutionError(
                "a configured Storage required by the reviewed plan is unavailable",
                code="storage_unavailable",
                status=503,
            ) from error
        result = dict(values)
        missing = sorted(set(ids).difference(result))
        if missing:
            raise ManualExecutionError(
                "a configured Storage required by the reviewed plan is unavailable",
                code="storage_unavailable",
                status=503,
                details={"storageIds": missing},
            )
        return result

    @staticmethod
    def _plan_storage_ids(plan):
        values = plan.get("executionPlan", {}).get("attachments", [])
        ids = {
            plan.get("executionPlan", {}).get("sourceStorageId"),
            plan.get("executionPlan", {}).get("targetStorageId"),
        }
        for value in values if isinstance(values, list) else ():
            if isinstance(value, dict):
                for key in ("source", "destination"):
                    location = value.get(key)
                    if isinstance(location, dict):
                        ids.add(location.get("storageId"))
        return {value for value in ids if isinstance(value, str) and value}

    def _plan_from_document(self, document, item, runtime) -> OrganizePlan:
        execution = document.get("executionPlan")
        if not isinstance(execution, dict):
            raise ManualExecutionError("exact executor input is missing", code="plan_unavailable")
        source_storage_id = execution.get("sourceStorageId")
        target_storage_id = execution.get("targetStorageId")
        source = execution.get("sourcePath")
        target = execution.get("targetPath")
        operation_raw = execution.get("operation")
        if not all(
            isinstance(value, str) and value.strip()
            for value in (source_storage_id, target_storage_id, source, target, operation_raw)
        ):
            raise ManualExecutionError("exact executor input is malformed", code="plan_unavailable")
        if source_storage_id != item.source.storage_id or source != item.source.path:
            raise ManualExecutionError(
                "the reviewed plan source no longer matches the selected File",
                code="plan_stale",
            )
        policies = document.get("policies")
        if not isinstance(policies, dict):
            raise ManualExecutionError(
                "reviewed policy identity is invalid", code="plan_unavailable"
            )
        try:
            operation = PlanOperation(operation_raw)
        except ValueError as error:
            raise ManualExecutionError(
                "the reviewed operation is unsupported", code="unsupported_operation"
            ) from error
        link_operation = None
        raw_link = execution.get("linkOperation")
        if raw_link is not None:
            try:
                link_operation = OrganizeOperationType(raw_link)
            except ValueError as error:
                raise ManualExecutionError(
                    "the reviewed link operation is unsupported", code="unsupported_operation"
                ) from error
        try:
            source_location = StorageLocation(source_storage_id, source)
            destination_location = StorageLocation(target_storage_id, target)
        except ValueError as error:
            raise ManualExecutionError(
                "the reviewed Storage path is invalid", code="plan_unavailable"
            ) from error
        type_policy = next(
            (
                value
                for value in runtime.strategy.recognition_type_policies
                if value.recognition_type_id == item.choice.recognition_type_id
            ),
            None,
        )
        if type_policy is None or not type_policy.enabled:
            raise ManualExecutionError(
                "the pinned RecognitionType policy is unavailable",
                code="policy_unavailable",
                status=503,
            )
        attachments = []
        raw_attachments = execution.get("attachments", [])
        if not isinstance(raw_attachments, list) or len(raw_attachments) > self._max_items * 64:
            raise ManualExecutionError(
                "reviewed attachment evidence is invalid", code="plan_unavailable"
            )
        for value in raw_attachments:
            if not isinstance(value, dict):
                raise ManualExecutionError(
                    "reviewed attachment evidence is invalid", code="plan_unavailable"
                )
            try:
                source_value = value["source"]
                destination_value = value["destination"]
                attachments.append(
                    AttachmentPlan(
                        StorageLocation(source_value["storageId"], source_value["path"]),
                        StorageLocation(destination_value["storageId"], destination_value["path"]),
                        AttachmentType(value["type"]),
                        operation,
                        str(value.get("suffix", "")),
                        value.get("language"),
                        value.get("blockedReason"),
                    )
                )
            except (KeyError, TypeError, ValueError) as error:
                raise ManualExecutionError(
                    "reviewed attachment evidence is invalid", code="plan_unavailable"
                ) from error
        rollback_doc = execution.get("rollback")
        configured_rollback = type_policy.organize_policy.rollback
        rollback = RollbackPolicy(
            bool(rollback_doc.get("enabled"))
            if isinstance(rollback_doc, dict)
            else configured_rollback.enabled,
            bool(rollback_doc.get("cleanupCreatedDirectories"))
            if isinstance(rollback_doc, dict)
            else configured_rollback.cleanup_created_directories,
        )
        cleanup_doc = execution.get("sourceDirectoryCleanup")
        cleanup = type_policy.organize_policy.source_directory_cleanup
        if isinstance(cleanup_doc, dict):
            try:
                cleanup = DirectoryCleanupPolicy(
                    DirectoryCleanupMode(cleanup_doc.get("mode", "none")),
                    int(cleanup_doc.get("maxParentDirectories", 1)),
                    tuple(cleanup_doc.get("ignorePatterns", ())),
                    int(cleanup_doc.get("maxEntries", 100)),
                )
            except (TypeError, ValueError) as error:
                raise ManualExecutionError(
                    "reviewed source cleanup policy is invalid", code="plan_unavailable"
                ) from error
        identity = self._media_identity(
            document.get("mediaIdentity"), item.choice.recognition_type_id
        )
        plan_status = PlanStatus.NOOP if operation is PlanOperation.SKIP else PlanStatus.READY
        plan_id = execution.get("planId") or document.get("planId")
        if not isinstance(plan_id, str) or not plan_id.strip():
            raise ManualExecutionError("reviewed plan identity is missing", code="plan_unavailable")
        if execution.get("planId") not in {None, plan_id} or document.get("planId") not in {
            None,
            plan_id,
        }:
            raise ManualExecutionError("reviewed plan identity is inconsistent", code="plan_stale")
        return OrganizePlan(
            source_storage_id,
            target_storage_id,
            source,
            target,
            str(document.get("recognitionType") or item.choice.recognition_type_id),
            str(policies.get("namingPolicyId") or item.choice.naming_policy_id),
            str(policies.get("classificationPolicyId") or item.choice.classification_policy_id),
            str(policies.get("organizePolicyId") or item.choice.organize_policy_id),
            (),
            operation,
            identity,
            None,
            None,
            (),
            (),
            plan_status,
            plan_id,
            link_operation,
            str(execution.get("mediaLibraryRoot") or ""),
            str(execution.get("relativeDestination") or ""),
            source_location,
            None,
            destination_location,
            bool(execution.get("overwriteAuthorized", False)),
            tuple(attachments),
            rollback,
            str(execution.get("sourceLibraryRoot") or ""),
            cleanup,
        )

    @staticmethod
    def _media_identity(value, recognition_type):
        if not isinstance(value, dict):
            return None
        try:
            media_type = MediaType(value["mediaType"])
            episodes = tuple(int(item) for item in value.get("episodes", ()))
            return MediaIdentity(
                provider=value["provider"],
                provider_id=value["providerId"],
                media_type=media_type,
                title=value["title"],
                original_title=value.get("originalTitle"),
                year=value.get("year"),
                season=value.get("season"),
                episode=value.get("episode"),
                episodes=episodes,
                episode_title=value.get("episodeTitle"),
                genres=tuple(value.get("genres", ())),
                countries=tuple(value.get("countries", ())),
                languages=tuple(value.get("languages", ())),
                matched_by=value.get("matchedBy"),
                recognition_type_id=recognition_type,
            )
        except (KeyError, TypeError, ValueError) as error:
            raise ManualExecutionError(
                "reviewed media identity is invalid", code="plan_unavailable"
            ) from error

    @staticmethod
    def _validate_runtime_policy(plan, item, runtime):
        policy_document = item.plan.get("policies", {})
        if not isinstance(policy_document, dict):
            raise ManualExecutionError(
                "reviewed policy identity is invalid", code="plan_unavailable"
            )
        type_policy = next(
            (
                value
                for value in runtime.strategy.recognition_type_policies
                if value.recognition_type_id == item.choice.recognition_type_id
            ),
            None,
        )
        if type_policy is None or (
            policy_document.get("recognitionTypePolicyId") != type_policy.policy_id
            or policy_document.get("metadataPolicyId") != type_policy.metadata_policy_id
            or plan.naming_policy_id != type_policy.naming_policy_id
            or plan.classification_policy_id != type_policy.classification_policy_id
            or plan.organize_policy_id != type_policy.organize_policy.policy_id
        ):
            raise ManualExecutionError(
                "the reviewed policy authority no longer matches the pinned snapshot",
                code="policy_stale",
                next_action="request a fresh Preview under the current permitted snapshot",
            )
        if plan.recognition_type_id != item.choice.recognition_type_id:
            raise ManualExecutionError(
                "RecognitionType changed in the reviewed plan", code="plan_stale"
            )
        configured_operation = type_policy.organize_policy.operation
        expected_operation = {
            OrganizeOperationType.MOVE: PlanOperation.MOVE,
            OrganizeOperationType.COPY: PlanOperation.COPY,
            OrganizeOperationType.HARD_LINK: PlanOperation.LINK,
            OrganizeOperationType.SOFT_LINK: PlanOperation.LINK,
        }.get(configured_operation)
        if plan.operation not in {PlanOperation.NOOP, PlanOperation.SKIP} and (
            expected_operation is None or plan.operation is not expected_operation
        ):
            raise ManualExecutionError(
                "the reviewed operation no longer matches the pinned OrganizePolicy",
                code="policy_stale",
                next_action="request a fresh Preview under the current permitted snapshot",
            )
        if plan.operation is PlanOperation.LINK and plan.link_operation is not configured_operation:
            raise ManualExecutionError(
                "the reviewed link operation no longer matches the pinned OrganizePolicy",
                code="policy_stale",
                next_action="request a fresh Preview under the current permitted snapshot",
            )

    def _validate_current_storage(self, plan, item, authority, storages):
        try:
            source_storage = storages[item.source.storage_id]
            target_storage = storages[plan.target_storage_id]
        except KeyError as error:
            raise ManualExecutionError(
                "reviewed Storage is unavailable", code="storage_unavailable", status=503
            ) from error
        if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}:
            return
        try:
            self._assert_reviewed_source_unchanged(item, source_storage)
            required = _required_capabilities(plan)
            missing = []
            for capability in required:
                storage = source_storage if capability == "can_delete" else target_storage
                if capability == "same_storage_link":
                    missing.append(capability)
                elif not getattr(storage.capabilities, capability, False):
                    missing.append(capability)
            if missing:
                raise ManualExecutionError(
                    "current Storage capabilities no longer satisfy the reviewed plan",
                    code="capability_gap",
                    next_action="repair the Storage capability or request a fresh Preview",
                    details={"missing": missing},
                )
            target_path = (
                plan.destination_location.path if plan.destination_location else plan.target
            )
            target_exists = target_storage.exists(target_path)
            if (
                target_exists
                and not plan.overwrite_authorized
                and plan.operation not in {PlanOperation.SKIP, PlanOperation.NOOP}
            ):
                raise ManualExecutionError(
                    "reviewed destination changed before admission",
                    code="destination_changed",
                    next_action="inspect the destination and request a fresh Preview",
                )
            if plan.overwrite_authorized and not authority.allow_overwrite:
                raise ManualExecutionError(
                    "overwrite authority is not present for this reviewed plan",
                    code="overwrite_authority_required",
                )
            # Attachment runtime failures are independent warnings after primary verification.
            # Their exact paths/operation remain bound by the reviewed plan and Executor checks.
            if plan.source_directory_cleanup.mode is not DirectoryCleanupMode.NONE:
                if not authority.allow_source_cleanup:
                    raise ManualExecutionError(
                        "source cleanup authority is not present for this reviewed plan",
                        code="source_cleanup_authority_required",
                    )
                if not source_storage.capabilities.can_delete:
                    raise ManualExecutionError(
                        "source cleanup requires current delete capability",
                        code="capability_gap",
                    )
        except ManualExecutionError:
            raise
        except Exception as error:
            raise ManualExecutionError(
                "current Storage state could not be safely revalidated",
                code="storage_unavailable",
                status=503,
            ) from error

    @staticmethod
    def _assert_reviewed_source_unchanged(item, source_storage) -> None:
        """Validate the exact Preview source directly against live Storage.

        The reviewed Storage ID, relative source path and Storage-derived
        fingerprint are persisted in the Preview. Execution re-observes that exact
        live source instead of trusting any remembered directory entry, so a
        replaced file can never be acted on under the reviewed evidence.
        """

        source = item.source
        reviewed_fingerprint = getattr(item, "source_fingerprint", None)
        if (
            not isinstance(reviewed_fingerprint, str)
            or not reviewed_fingerprint
            or source.fingerprint != reviewed_fingerprint
        ):
            raise ManualExecutionError(
                "the reviewed source fingerprint evidence is unavailable or inconsistent",
                code="source_unverified",
                next_action="request a fresh Preview for the current source",
            )
        path = source.path
        try:
            entry = source_storage.stat(path)
        except StorageError as error:
            code = getattr(error.code, "value", None)
            if code == StorageErrorCode.NOT_FOUND.value:
                raise ManualExecutionError(
                    "reviewed source disappeared before admission",
                    code="source_missing",
                    next_action="refresh Files and request a fresh Preview",
                ) from error
            raise ManualExecutionError(
                "the reviewed source Storage is unavailable for read-only admission",
                code="storage_unavailable",
                status=503,
            ) from error
        except (OSError, ValueError, KeyError) as error:
            raise ManualExecutionError(
                "the reviewed source Storage is unavailable for read-only admission",
                code="storage_unavailable",
                status=503,
            ) from error
        if not isinstance(entry, StorageEntry) or entry.entry_type is not StorageEntryType.FILE:
            raise ManualExecutionError(
                "reviewed source is no longer a file in Storage",
                code="source_stale",
                next_action="request a fresh Preview for the current source",
                details={"fileId": getattr(source, "file_id", None)},
            )
        observed = source_fingerprint(source.storage_id, source.resource_library_id, entry)
        if (
            entry.path != path
            or observed.state is not OccurrenceState.VERIFIED
            or observed.value != reviewed_fingerprint
        ):
            raise ManualExecutionError(
                "reviewed source occurrence changed or was replaced after Preview",
                code="source_stale",
                next_action="request a fresh Preview for the current source",
                details={"fileId": getattr(source, "file_id", None)},
            )

    @staticmethod
    def _plan_locks(plan):
        values = {
            (
                plan.source_storage_id,
                plan.source_location.path if plan.source_location else plan.source,
            ),
            (
                plan.target_storage_id,
                plan.destination_location.path if plan.destination_location else plan.target,
            ),
        }
        values.update((item.source.storage_id, item.source.path) for item in plan.attachment_plans)
        values.update(
            (item.destination.storage_id, item.destination.path) for item in plan.attachment_plans
        )
        return tuple(sorted(values))

    @staticmethod
    def _mutation_paths(plan: OrganizePlan) -> tuple[tuple[str, str], ...]:
        """Every exact Storage path one plan's mutation may touch."""

        return plan_mutation_paths(plan)

    def _unproved_paths(
        self, execution: ManualExecution, *, exclude: ManualExecutionItem | None = None
    ) -> tuple[tuple[str, str], ...]:
        """Paths whose last recorded effect of this Task is unverified.

        Only an item that actually reached a Storage mutation and recorded its
        own Result can hold an unproved effect; a never-started sibling has
        none, and the item currently being decided is excluded so its own
        recorded history stays with the item-level replay protection.  The
        durable Results of the whole Task participate, so an unknown cleanup
        deletion recorded by an earlier confirmed subset keeps protecting later
        confirmed files after a restart.
        """

        excluded_ids = {
            value
            for value in (
                getattr(exclude, "item_id", None),
                getattr(exclude, "task_item_id", None),
            )
            if value
        }
        values: set[tuple[str, str]] = set()
        for item in execution.items:
            if item.item_id in excluded_ids:
                continue
            if item.effect_certainty not in _UNPROVED_EFFECT_CERTAINTIES:
                continue
            if item.result_id is None and not item.completed_operations:
                continue
            try:
                plan = self._recovery_plan(item)
            except ManualExecutionError:
                continue
            values.update(self._mutation_paths(plan))
            # One cleanup deletion of this item may still be in place; the
            # exact path stays protected from later writes and cleanup.
            values.update(
                (plan.source_storage_id, path)
                for path in unverified_cleanup_paths(item.uncertain_effects)
            )
        reader = getattr(self._repository, "list_results", None)
        if callable(reader):
            for result in reader(execution.task_id):
                if result.item_id in excluded_ids:
                    continue
                if result.effect_certainty not in _UNPROVED_EFFECT_CERTAINTIES:
                    continue
                values.update(result_mutation_paths(result))
        return tuple(sorted(values))

    @staticmethod
    def _path_conflict(
        paths: Sequence[tuple[str, str]], protected: Sequence[tuple[str, str]]
    ) -> bool:
        """Whether any exact path overlaps a protected one in the same Storage."""

        return mutation_paths_conflict(paths, protected)

    def _locks_owned(self, task_id: str, locks: Sequence[tuple[str, str]]) -> bool:
        checker = getattr(self._repository, "lock_owned", None)
        if not callable(checker):
            # Older in-memory adapters do not expose the optional fence query;
            # SQLiteTaskRepository does, and remains the production boundary.
            return True
        try:
            return all(checker(storage_id, path, task_id) for storage_id, path in locks)
        except Exception:
            return False

    @staticmethod
    def _execution_item(authority, preview_item):
        return ManualExecutionItem(
            str(uuid4()),
            "execution-pending",
            "preview-pending",
            preview_item.preview_item_id,
            authority.intent_id,
            preview_item.item_id,
            "task-pending",
            "task-item-pending",
            preview_item.item_version,
            preview_item.source_fingerprint,
            preview_item.plan_fingerprint or "0" * 64,
            preview_item.source,
            preview_item.choice,
            preview_item.plan or {},
            created_at=authority.created_at,
            updated_at=authority.created_at,
            next_action=(
                "admission committed; reconcile this execution before any mutation if startup "
                "is interrupted"
            ),
        )

    def _recovery_plan(self, item: ManualExecutionItem) -> OrganizePlan:
        """Reconstruct only the persisted exact plan needed to record an interruption."""

        document = item.plan
        execution = document.get("executionPlan")
        policies = document.get("policies")
        if not isinstance(execution, dict) or not isinstance(policies, dict):
            raise ManualExecutionError(
                "the persisted exact plan cannot be reconciled safely",
                code="plan_unavailable",
                status=503,
                next_action="inspect the durable execution and request a fresh Preview",
            )
        values = {
            "sourceStorageId": execution.get("sourceStorageId"),
            "targetStorageId": execution.get("targetStorageId"),
            "sourcePath": execution.get("sourcePath"),
            "targetPath": execution.get("targetPath"),
            "planId": execution.get("planId") or document.get("planId"),
        }
        if any(not isinstance(value, str) or not value.strip() for value in values.values()):
            raise ManualExecutionError(
                "the persisted exact plan is incomplete",
                code="plan_unavailable",
                status=503,
                next_action="inspect the durable execution and request a fresh Preview",
            )
        try:
            operation = PlanOperation(execution["operation"])
            source_location = StorageLocation(values["sourceStorageId"], values["sourcePath"])
            destination_location = StorageLocation(values["targetStorageId"], values["targetPath"])
        except (KeyError, TypeError, ValueError) as error:
            raise ManualExecutionError(
                "the persisted exact plan operation or location is invalid",
                code="plan_unavailable",
                status=503,
                next_action="inspect the durable execution and request a fresh Preview",
            ) from error
        link_operation = None
        if execution.get("linkOperation") is not None:
            try:
                link_operation = OrganizeOperationType(execution["linkOperation"])
            except ValueError as error:
                raise ManualExecutionError(
                    "the persisted exact link operation is invalid",
                    code="plan_unavailable",
                    status=503,
                ) from error
        attachments: list[AttachmentPlan] = []
        for value in execution.get("attachments", ()):
            if not isinstance(value, dict):
                continue
            try:
                attachments.append(
                    AttachmentPlan(
                        StorageLocation(value["source"]["storageId"], value["source"]["path"]),
                        StorageLocation(
                            value["destination"]["storageId"], value["destination"]["path"]
                        ),
                        AttachmentType(value["type"]),
                        operation,
                        str(value.get("suffix", "")),
                    )
                )
            except (KeyError, TypeError, ValueError):
                # Admission already validated this document.  If a legacy row is malformed,
                # retain the primary plan and the investigation-only handoff rather than guess.
                continue
        identity = None
        try:
            identity = self._media_identity(
                document.get("mediaIdentity"), item.choice.recognition_type_id
            )
        except ManualExecutionError:
            pass
        return OrganizePlan(
            source_storage_id=values["sourceStorageId"],
            target_storage_id=values["targetStorageId"],
            source=values["sourcePath"],
            target=values["targetPath"],
            recognition_type_id=str(
                document.get("recognitionType") or item.choice.recognition_type_id
            ),
            naming_policy_id=str(policies.get("namingPolicyId") or item.choice.naming_policy_id),
            classification_policy_id=str(
                policies.get("classificationPolicyId") or item.choice.classification_policy_id
            ),
            organize_policy_id=str(
                policies.get("organizePolicyId") or item.choice.organize_policy_id
            ),
            operation=operation,
            media_identity=identity,
            status=PlanStatus.NOOP if operation is PlanOperation.SKIP else PlanStatus.READY,
            plan_id=values["planId"],
            link_operation=link_operation,
            source_location=source_location,
            destination_location=destination_location,
            overwrite_authorized=bool(execution.get("overwriteAuthorized", False)),
            attachment_plans=tuple(attachments),
        )

    def _recovery_storages(
        self, execution: ManualExecution, plans: Mapping[str, OrganizePlan]
    ) -> dict[str, object]:
        values = dict(self._storages)
        # The persisted plan is the only input here; Storage is read only and unavailable Storage
        # must not prevent the durable investigation handoff.
        ids = {
            storage_id
            for plan in plans.values()
            for storage_id in {
                plan.source_storage_id,
                plan.target_storage_id,
                *(value.source.storage_id for value in plan.attachment_plans),
                *(value.destination.storage_id for value in plan.attachment_plans),
            }
        }
        try:
            runtime = self._load_runtime(
                execution.configuration_snapshot_id,
                execution.configuration_snapshot_digest,
            )
            values.update(self._create_storages(runtime, ids))
        except Exception:
            pass
        return values

    @staticmethod
    def _observed_completed_operations(plan: OrganizePlan, storages) -> tuple[str, ...]:
        if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}:
            return ()
        try:
            source = storages[plan.source_storage_id]
            target = storages[plan.target_storage_id]
            source_path = plan.source_location.path if plan.source_location else plan.source
            target_path = (
                plan.destination_location.path if plan.destination_location else plan.target
            )
            if not target.exists(target_path):
                return ()
            if plan.operation is PlanOperation.MOVE and source.exists(source_path):
                return ()
            return (plan.operation.value,)
        except Exception:
            return ()

    @staticmethod
    def _interrupted_result(
        plan: OrganizePlan, *, before_executor: bool, storages
    ) -> ExecutionResult:
        if before_executor:
            return ExecutionResult(
                ExecutionStatus.FAILED,
                plan.operation,
                plan.source,
                plan.target,
                plan_id=plan.plan_id,
                resolved_destination=plan.target,
                errors=(
                    "manual execution was interrupted before OrganizerExecutor started; "
                    "Storage was not mutated",
                ),
                effect_certainty=ExecutionEffectCertainty.NONE,
            )
        return ExecutionResult(
            ExecutionStatus.PARTIAL,
            plan.operation,
            plan.source,
            plan.target,
            completed_operations=ManualOrganizeExecutionService._observed_completed_operations(
                plan, storages
            ),
            plan_id=plan.plan_id,
            resolved_destination=plan.target,
            errors=(
                "manual execution was interrupted before its durable outcome was published; "
                "Storage state requires investigation",
            ),
            effect_certainty=ExecutionEffectCertainty.UNKNOWN,
            uncertain_effects=("process_interruption",),
        )

    @staticmethod
    def _uncertain_publication_result(result: ExecutionResult) -> ExecutionResult:
        uncertain_effects = tuple(dict.fromkeys((*result.uncertain_effects, "result_persistence")))
        errors = tuple(
            dict.fromkeys(
                (
                    *result.errors,
                    "durable result publication failed after OrganizerExecutor; Storage state "
                    "requires investigation",
                )
            )
        )
        return replace(
            result,
            status=ExecutionStatus.PARTIAL,
            errors=errors,
            effect_certainty=ExecutionEffectCertainty.UNKNOWN,
            uncertain_effects=uncertain_effects,
        )

    def _reconcile_unfinished(
        self,
        execution: ManualExecution,
        plan_by_item: Mapping[str, OrganizePlan],
        *,
        uncertain_results: Mapping[str, ExecutionResult] | None = None,
        storages: Mapping[str, object] | None = None,
        audit_action: str,
        audit_details: dict[str, object],
    ) -> ManualExecution:
        reconciler = getattr(self._repository, "reconcile_manual_execution", None)
        if not callable(reconciler):
            raise ManualExecutionError(
                "manual execution reconciliation persistence is unavailable",
                code="execution_unavailable",
                status=503,
                next_action=(
                    "inspect the durable Task and release the execution through an administrator"
                ),
            )
        task = self._repository.get_task(execution.task_id)
        if task is None:
            raise ManualExecutionError(
                "interrupted manual execution Task could not be reloaded",
                code="execution_unavailable",
                status=503,
            )
        storage_values = storages or {}
        overrides = uncertain_results or {}
        final_items: list[ManualExecutionItem] = []
        changed_task_items = []
        results = []
        effects = []
        for item in execution.items:
            if item.status in {
                ManualExecutionItemStatus.SUCCESS,
                ManualExecutionItemStatus.SKIPPED,
                ManualExecutionItemStatus.FAILED,
                ManualExecutionItemStatus.PARTIAL,
                ManualExecutionItemStatus.CANCELLED,
            }:
                final_items.append(item)
                continue
            plan = plan_by_item.get(item.item_id)
            if plan is None:
                raise ManualExecutionError(
                    "interrupted manual execution plan could not be reloaded",
                    code="plan_unavailable",
                    status=503,
                )
            result = overrides.get(item.item_id)
            if result is None:
                result = self._interrupted_result(
                    plan,
                    before_executor=item.status is ManualExecutionItemStatus.ADMITTED,
                    storages=storage_values,
                )
            result_record = self._result_record(execution, item, plan, result)
            item_effects = self._effects(item, plan, result)
            terminal_item = replace(
                item,
                status=self._item_status(result.status),
                stage=(
                    "admission_interrupted"
                    if item.status is ManualExecutionItemStatus.ADMITTED
                    and result.effect_certainty is ExecutionEffectCertainty.NONE
                    else self._item_stage(result)
                ),
                result_id=result_record.result_id,
                effect_certainty=result.effect_certainty.value,
                completed_operations=result.completed_operations,
                uncertain_effects=result.uncertain_effects,
                error=self._result_error(result),
                next_action=self._next_action(result),
                effects=item_effects,
                updated_at=self._clock(),
            )
            task_item = self._repository.get_item(item.task_item_id)
            if task_item is None:
                raise ManualExecutionError(
                    "interrupted manual execution TaskItem could not be reloaded",
                    code="execution_unavailable",
                    status=503,
                )
            terminal_task_item = replace(
                task_item,
                status=self._task_item_status(terminal_item.status),
                stage=terminal_item.stage,
                updated_at=terminal_item.updated_at,
                plan_id=plan.plan_id,
                destination_storage_id=plan.target_storage_id,
                destination_path=plan.target,
                execution_status=result.status.value,
                error=terminal_item.error,
            )
            final_items.append(terminal_item)
            changed_task_items.append(terminal_task_item)
            results.append(result_record)
            effects.extend(item_effects)
        # The durable repository method also protects a late recovery call against a terminal
        # execution.  Do not manufacture a second result when no item is unfinished.
        if not changed_task_items:
            return self.get(execution.execution_id)
        current_items = tuple(final_items)
        aggregate = self._aggregate_execution(current_items)
        has_uncertain = any(
            item.effect_certainty in {"unknown", "attempted_unverified"} for item in current_items
        )
        recovery_error = (
            "manual execution was interrupted before durable outcomes were published; "
            "inspect uncertain effects and do not replay automatically"
            if has_uncertain
            else "manual execution was interrupted before OrganizerExecutor started; "
            "Storage was not mutated"
        )
        updated_at = self._clock()
        final_execution = replace(
            execution,
            items=current_items,
            **aggregate,
            error=recovery_error,
            updated_at=updated_at,
        )
        latest_task_item = changed_task_items[-1]
        final_task = self._task_after_item(
            task, replace(latest_task_item, updated_at=updated_at), current_items, final_execution
        )
        audit = ManualExecutionAuthorizationAudit(
            str(uuid4()),
            execution.authorization_id,
            audit_action,
            updated_at,
            execution.actor,
            execution.execution_id,
            audit_details,
        )
        reconciler(
            final_execution,
            current_items,
            tuple(changed_task_items),
            final_task,
            tuple(results),
            tuple(effects),
            audit,
        )
        return self.get(execution.execution_id)

    def _execute_plan(self, plan, storages, *, protected_paths=(), mutation_authority=None):
        cleanup_paths = tuple(
            path for storage_id, path in protected_paths if storage_id == plan.source_storage_id
        )
        try:
            return self._executor.execute(
                plan,
                storages,
                execute=True,
                source_storage_path=plan.source_location.path
                if plan.source_location
                else plan.source,
                destination_storage_path=plan.destination_location.path
                if plan.destination_location
                else plan.target,
                resolved_destination=plan.target,
                mutation_authority=mutation_authority,
                cleanup_protected_paths=cleanup_paths,
            )
        except Exception:
            # An executor exception after admission is not safe to classify as
            # retryable: the invocation may have crossed the mutation boundary.
            return ExecutionResult(
                ExecutionStatus.PARTIAL,
                plan.operation,
                plan.source,
                plan.target,
                plan_id=plan.plan_id,
                resolved_destination=plan.target,
                errors=(
                    "OrganizerExecutor invocation failed; Storage state requires investigation",
                ),
                effect_certainty=ExecutionEffectCertainty.UNKNOWN,
                uncertain_effects=("executor_invocation",),
            )

    @staticmethod
    def _item_status(status):
        return {
            ExecutionStatus.SUCCESS: ManualExecutionItemStatus.SUCCESS,
            ExecutionStatus.SKIPPED: ManualExecutionItemStatus.SKIPPED,
            ExecutionStatus.FAILED: ManualExecutionItemStatus.FAILED,
            ExecutionStatus.PARTIAL: ManualExecutionItemStatus.PARTIAL,
        }.get(status, ManualExecutionItemStatus.FAILED)

    @staticmethod
    def _task_item_status(status):
        return {
            ManualExecutionItemStatus.SUCCESS: TaskItemStatus.SUCCESS,
            ManualExecutionItemStatus.SKIPPED: TaskItemStatus.SKIPPED,
            ManualExecutionItemStatus.FAILED: TaskItemStatus.FAILED,
            ManualExecutionItemStatus.PARTIAL: TaskItemStatus.PARTIAL,
        }.get(status, TaskItemStatus.FAILED)

    @staticmethod
    def _item_stage(result):
        if result.effect_certainty in {
            ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
            ExecutionEffectCertainty.UNKNOWN,
        }:
            return "uncertain_effects"
        if result.primary_completed and result.status is ExecutionStatus.PARTIAL:
            return "primary_completed_with_warnings"
        if result.status is ExecutionStatus.SUCCESS:
            return "completed"
        if result.status is ExecutionStatus.SKIPPED:
            return "skipped"
        return "failed"

    @staticmethod
    def _result_error(result):
        if not result.errors:
            return None
        return _safe_error("; ".join(result.errors))

    @staticmethod
    def _next_action(result):
        if result.primary_completed and result.attachment_results:
            return (
                "primary verified complete; inspect per-attachment guidance; "
                "never replay the primary"
            )
        if result.status is ExecutionStatus.SUCCESS:
            return "inspect the verified Result; no recovery replay is required"
        if result.status is ExecutionStatus.SKIPPED:
            return "item was skipped without mutation; request a fresh Preview only if needed"
        if result.effect_certainty is ExecutionEffectCertainty.NONE:
            return "inspect the pre-mutation failure, repair it, then request a fresh Preview"
        return (
            "investigate current Storage state and the Processing Checkpoint; "
            "automatic replay is refused"
        )

    def _result_record(self, execution, item, plan, result):
        identity = plan.media_identity
        policies = item.plan.get("policies", {})
        source = getattr(item, "source", None)
        source_occurrence_id = getattr(source, "occurrence_id", None)
        source_fingerprint = getattr(source, "fingerprint", None)
        source_fingerprint_state = (
            "verified"
            if getattr(source, "occurrence_state", "legacy") == "verified"
            and source_fingerprint is not None
            else "unverified"
        )
        return PersistentResultRecord(
            str(uuid4()),
            execution.task_id,
            item.task_item_id,
            plan.source_storage_id,
            plan.source_location.path if plan.source_location else plan.source,
            plan.target_storage_id,
            plan.destination_location.path if plan.destination_location else plan.target,
            plan.recognition_type_id,
            identity.provider if identity else None,
            identity.provider_id if identity else None,
            policies.get("metadataPolicyId") if isinstance(policies, dict) else None,
            plan.naming_policy_id,
            plan.classification_policy_id,
            plan.organize_policy_id,
            result.operation.value,
            result.status.value,
            self._clock(),
            identity.title if identity else None,
            self._result_error(result),
            result.completed_operations,
            len(plan.attachment_plans),
            0,
            "manual_execution",
            result.cleanup_status.value,
            len(result.cleanup_steps),
            result.effect_certainty.value,
            result.uncertain_effects,
            # The durable Result keeps the exact admitted live-Storage
            # occurrence, so a later review can only ever compare against the
            # occurrence this Result actually executed.
            source_occurrence_id=source_occurrence_id,
            source_fingerprint=source_fingerprint,
            source_fingerprint_state=source_fingerprint_state,
            primary_completed=result.primary_completed,
            attachment_results=result.attachment_results,
            source_observed_at=getattr(source, "observed_at", None),
        )

    def _effects(self, item, plan, result):
        values: list[ManualExecutionEffect] = []
        certainty = result.effect_certainty.value
        verified = result.effect_certainty is ExecutionEffectCertainty.VERIFIED_COMPLETE
        attachment_by_source = {value.source.path: value for value in plan.attachment_plans}
        outcome_by_source = {value["source_path"]: value for value in result.attachment_results}
        for operation in result.completed_operations:
            source_path = plan.source_location.path if plan.source_location else plan.source
            destination_path = (
                plan.destination_location.path if plan.destination_location else plan.target
            )
            details: dict[str, object] = {}
            action = operation
            operation_verified = verified or (
                result.primary_completed and operation == plan.operation.value
            )
            if operation.startswith("ATTACHMENT:"):
                parts = operation.split(":", 2)
                attachment = attachment_by_source.get(parts[2]) if len(parts) == 3 else None
                if attachment is None and len(parts) == 3:
                    attachment = attachment_by_source.get(parts[2].rsplit(":", 1)[0])
                if attachment is not None:
                    source_path = attachment.source.path
                    destination_path = attachment.destination.path
                    details["attachmentType"] = attachment.attachment_type.value
                    outcome = outcome_by_source.get(attachment.source.path)
                    if outcome is not None:
                        operation_verified = outcome["effect_certainty"] == "verified_complete"
                        details["attachmentStatus"] = outcome["status"]
                        details["attachmentReason"] = outcome["reason"]
            elif operation == "CREATE_DIRECTORY" and result.created_directories:
                destination_path = result.created_directories[
                    min(len(values), len(result.created_directories) - 1)
                ]
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    len(values),
                    action[:128],
                    plan.source_storage_id,
                    source_path,
                    plan.target_storage_id,
                    destination_path,
                    operation_verified,
                    "verified_complete" if operation_verified else certainty,
                    details,
                    self._clock(),
                )
            )
        for step in result.cleanup_steps:
            if len(values) >= _MAX_EFFECTS:
                break
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    len(values),
                    step.action,
                    plan.source_storage_id,
                    step.path,
                    plan.source_storage_id,
                    step.path,
                    bool(step.success and verified),
                    certainty,
                    {"reason": step.reason} if step.reason else {},
                    self._clock(),
                )
            )
        for step in result.rollback_steps:
            if len(values) >= _MAX_EFFECTS:
                break
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    len(values),
                    step.action,
                    step.storage_id,
                    step.source,
                    step.storage_id,
                    step.destination,
                    bool(step.success and verified),
                    certainty,
                    {"rollback": True, "error": step.error} if step.error else {"rollback": True},
                    self._clock(),
                )
            )
        if not values and result.effect_certainty in {
            ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
            ExecutionEffectCertainty.UNKNOWN,
        }:
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    0,
                    "UNCERTAIN_EXECUTOR_INVOCATION",
                    plan.source_storage_id,
                    plan.source,
                    plan.target_storage_id,
                    plan.target,
                    False,
                    certainty,
                    {"automaticReplay": False},
                    self._clock(),
                )
            )
        return tuple(values[:_MAX_EFFECTS])

    @staticmethod
    def _aggregate_execution(items):
        terminal = all(
            value.status
            in {
                ManualExecutionItemStatus.SUCCESS,
                ManualExecutionItemStatus.SKIPPED,
                ManualExecutionItemStatus.FAILED,
                ManualExecutionItemStatus.PARTIAL,
                ManualExecutionItemStatus.CANCELLED,
            }
            for value in items
        )
        failures = sum(
            value.status in {ManualExecutionItemStatus.FAILED, ManualExecutionItemStatus.PARTIAL}
            for value in items
        )
        uncertain = any(
            value.effect_certainty in {"unknown", "attempted_unverified"} for value in items
        )
        if not terminal:
            status = ManualExecutionStatus.RUNNING
            action = "inspect each independent execution item after it completes"
            completed = None
        elif failures == 0:
            status = ManualExecutionStatus.COMPLETED
            action = "inspect verified Results; no recovery replay is required"
            completed = True
        elif uncertain:
            status = ManualExecutionStatus.PARTIAL_SUCCESS
            action = "investigate uncertain effects through each Processing Checkpoint"
            completed = True
        elif any(value.status is ManualExecutionItemStatus.PARTIAL for value in items):
            status = ManualExecutionStatus.PARTIAL_SUCCESS
            action = "inspect independent partial outcomes; do not replay verified primary files"
            completed = True
        elif failures == len(items):
            status = ManualExecutionStatus.FAILED
            action = "inspect pre-mutation failures and request fresh Previews"
            completed = True
        else:
            status = ManualExecutionStatus.PARTIAL_SUCCESS
            action = "inspect independent failed items and their Processing Checkpoints"
            completed = True
        return {
            "status": status,
            "next_action": action,
            "completed_at": datetime.now(UTC) if completed else None,
        }

    def _durable_task_items(self, task_id: str, *, overrides=()):
        """Every concrete source this Task already owns, with this pass overlaid.

        The repository read is the durable population of the whole Task (one row
        per concrete source).  ``overrides`` replaces the rows this pass is about
        to publish, so the aggregate committed in the same transaction already
        accounts for them without a second write.
        """

        values = {item.item_id: item for item in self._repository.list_items(task_id)}
        for item in overrides:
            values[item.item_id] = item
        return tuple(values.values())

    def _task_after_item(self, task, task_item, items, execution, *, durable_items=None):
        """Publish one Task aggregate after this execution's item outcome.

        A Task admitted by the scheduling kernel may own more than one
        explicitly confirmed execution, so its totals and its status are derived
        from the *whole* durable source population (``durable_items``) — a later
        confirmation of another subset can neither shrink the total to that
        subset nor overwrite an earlier sibling's recorded outcome.  The legacy
        synchronous path keeps deriving the aggregate from this execution's own
        items, exactly as it did before.
        """

        if durable_items is not None:
            population = tuple(durable_items)
            status = task_work_status(population)
            total_items, completed_items, failed_items = task_item_counts(population)
            return replace(
                task,
                status=status,
                updated_at=task_item.updated_at,
                completed_at=(
                    task_item.updated_at
                    if status
                    in {
                        PersistentTaskStatus.COMPLETED,
                        PersistentTaskStatus.COMPLETED,
                        PersistentTaskStatus.FAILED,
                        PersistentTaskStatus.CANCELLED,
                    }
                    else None
                ),
                total_items=total_items,
                completed_items=completed_items,
                failed_items=failed_items,
                error=execution.error,
            )
        terminal = all(
            value.status
            in {
                ManualExecutionItemStatus.SUCCESS,
                ManualExecutionItemStatus.SKIPPED,
                ManualExecutionItemStatus.FAILED,
                ManualExecutionItemStatus.PARTIAL,
                ManualExecutionItemStatus.CANCELLED,
            }
            for value in items
        )
        # Slice 48 RO-3: the Task's ``completed_items`` is *ended processing
        # attempts*, not a success count.  A failed, partial, skipped or
        # individually cancelled file finished its own attempt, so it belongs
        # to the processing progress while its own outcome stays on the item.
        ended_statuses = {
            ManualExecutionItemStatus.SUCCESS,
            ManualExecutionItemStatus.SKIPPED,
            ManualExecutionItemStatus.FAILED,
            ManualExecutionItemStatus.PARTIAL,
            ManualExecutionItemStatus.CANCELLED,
        }
        completed_items = sum(value.status in ended_statuses for value in items)
        failed_items = sum(
            value.status in {ManualExecutionItemStatus.FAILED, ManualExecutionItemStatus.PARTIAL}
            for value in items
        )
        # Slice 48 RO-1: the flow outcome is never the files' sum.  Once every
        # item of this execution recorded its own outcome the flow completed —
        # including all-failed/partial/cancelled populations — while each
        # file's own result stays on its record.
        status = PersistentTaskStatus.RUNNING if not terminal else PersistentTaskStatus.COMPLETED
        return replace(
            task,
            status=status,
            updated_at=task_item.updated_at,
            completed_at=task_item.updated_at if terminal else None,
            total_items=len(items),
            completed_items=completed_items,
            failed_items=failed_items,
            error=execution.error,
        )


def _required_capabilities(plan: OrganizePlan) -> tuple[str, ...]:
    if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}:
        return ()
    if plan.operation is PlanOperation.MOVE:
        primary = (
            ("can_move",)
            if plan.source_storage_id == plan.target_storage_id
            else (
                "can_copy",
                "can_delete",
            )
        )
    elif plan.operation is PlanOperation.COPY:
        primary = ("can_copy",)
    elif plan.operation is PlanOperation.LINK:
        primary = (
            (
                "can_hard_link"
                if plan.link_operation is OrganizeOperationType.HARD_LINK
                else "can_soft_link"
                if plan.link_operation is OrganizeOperationType.SOFT_LINK
                else "can_hard_link",
            )
            if plan.source_storage_id == plan.target_storage_id
            else ("same_storage_link",)
        )
    else:
        primary = ()
    return tuple(dict.fromkeys(primary))


def _fingerprint(value: object) -> str:
    encoded = json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _safe_error(value: object) -> str:
    return safe_manual_error(value, "manual execution failed")


# Compatibility aliases for callers that use the shorter Preview terminology.
ManualExecutionService = ManualOrganizeExecutionService
ManualOrganizeExecutorService = ManualOrganizeExecutionService
