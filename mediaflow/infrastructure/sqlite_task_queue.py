"""Task queue admission, claim fencing and atomic progress and outcome publication."""

from __future__ import annotations

import json
import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from collections.abc import Callable
from dataclasses import replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from mediaflow.domain.api_tokens import (
    API_TOKEN_RUN_ONCE_ADMISSION,
)
from mediaflow.domain.automation import (
    ProcessingWorker,
    WorkerStatus,
    worker_stale_threshold_seconds,
)
from mediaflow.domain.manual_execution import (
    ManualExecution,
    ManualExecutionItem,
    ManualExecutionStatus,
)
from mediaflow.domain.media_discovery import (
    DiscoveryConflict,
    DiscoveryError,
    DiscoveryIncompleteReason,
    DiscoveryStatus,
    DiscoveryUnavailable,
    MediaDiscovery,
)
from mediaflow.domain.media_evidence import (
    PipelineEvidence,
)
from mediaflow.domain.security import ApiPermission
from mediaflow.domain.source_evidence import (
    SourceVersionEvidence,
)
from mediaflow.domain.task_persistence import (
    EXCLUDING_HISTORY_OUTCOME_STATUSES,
    FAILED_ITEM_STATUSES,
    HISTORY_EXCLUDED_ITEM_STAGE,
    HISTORY_UNAVAILABLE_ITEM_REASON,
    HISTORY_UNAVAILABLE_ITEM_STAGE,
    SETTLED_ITEM_STATUSES,
    SETTLED_TASK_FLOW_STATUSES,
    TECHNICAL_STOP_STAGE,
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    RunDisplayContext,
    TaskItemStatus,
    history_excluded_item_reason,
)
from mediaflow.domain.task_scheduling import (
    MAX_MUTATION_ACTION_LENGTH,
    SHARED_TASK_CAPACITY_FULL_MESSAGE,
    TASK_MUTATION_IN_FLIGHT,
    ScheduledTaskAdmission,
    ScheduledTaskClaim,
    TaskAdmissionConflict,
    TaskClaimFence,
    TaskClaimFenceLost,
    TaskControl,
    TaskControlRejected,
    TaskItemPublication,
    TaskMachineStage,
    TaskMachineWorkRemaining,
    TaskQueueFull,
    TaskQueueState,
    TaskResultConflict,
    TaskSchedulingBypass,
    TaskSchedulingError,
    TaskSchedulingState,
    TaskTrigger,
    TaskWorkerRejected,
    bounded_text,
    require_capacity,
    require_lease_seconds,
    require_preserved_item_source,
    require_result_matches_item_source,
)
from mediaflow.infrastructure.sqlite_resident_services import processing_worker_from_row
from mediaflow.infrastructure.sqlite_run_queries import (
    TASK_ITEM_STAGE_EVIDENCE_SELECT,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_INSERT,
    _TASK_ITEM_UPSERT,
    _TASK_SCHEDULED_PUBLICATION_UPDATE,
    _TASK_SCHEDULING_INSERT,
)
from mediaflow.infrastructure.sqlite_token_authority import require_live_api_token

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories

#: TaskItem states from which a fresh attempt may start under the scheduling
#: kernel.  A processed item that already recorded a success/ignore/dry-run is
#: history, a waiting item needs its decision first, and a processing item is
#: already active; none of those may be started again.  Queued, paused and
#: provably effect-free failed work may continue.
_KERNEL_RESUMABLE_ITEM_STATUSES = frozenset(
    {
        TaskItemStatus.PENDING,
        TaskItemStatus.FAILED,
        # An analyzed item that produced no four-type problem is waiting for the
        # operator's own initial exact confirmation.  The confirmed execution
        # continues that same item; it has no recorded effect or outcome, so
        # resuming it is safe.
        TaskItemStatus.WAITING_CONFIRM,
    }
)


#: Item states that still represent admitted machine work.  A release to
#: human-waiting/paused/terminal is truthful only when every durable sibling is
#: outside this set.
_KERNEL_MACHINE_ITEM_STATUSES = frozenset(
    {
        TaskItemStatus.PENDING,
        TaskItemStatus.PROCESSING,
    }
)


#: The durable TaskItem outcomes that name a *finished* source.  A confirmation
#: admission re-uses the Task's own durable item identity for the same concrete
#: source, so it must never silently re-open one of these: an ignored/executed/
#: failed source keeps its honest recorded outcome unless the operator's own
#: explicit retry first returns it to a pending state.
_SETTLED_ITEM_STATUS_VALUES = frozenset(value.value for value in SETTLED_ITEM_STATUSES)


#: PATCH-20261109-3: the durable flow statuses whose Task can never continue its
#: own remaining scope, matched as raw SQLite values in the ownership reads.
_SETTLED_TASK_FLOW_STATUS_VALUES = frozenset(value.value for value in SETTLED_TASK_FLOW_STATUSES)


#: The only Result certainties that can clear an in-flight mutation boundary:
#: ``none`` proves no effect happened and ``verified_complete`` proves the
#: mutated effect is durable and verified.  Anything else (unknown,
#: attempted_unverified, an unexpected historical value) keeps the boundary.
_KERNEL_BOUNDARY_CLEARING_CERTAINTIES = frozenset({"none", "verified_complete"})


#: The manual-execution statuses a Task release may publish beside it.  An
#: accepted cancellation settles its own cancelled projection; the only other
#: legitimate companion is a terminal projection of a pass whose calls already
#: returned (the Slice 48 technical-stop close).  A running execution never
#: settles a Task, so its row can never stay ``running`` beside a released
#: slot.
_TERMINAL_MANUAL_EXECUTION_STATUSES = frozenset(
    {
        ManualExecutionStatus.COMPLETED.value,
        ManualExecutionStatus.PARTIAL_SUCCESS.value,
        ManualExecutionStatus.FAILED.value,
        ManualExecutionStatus.CANCELLED.value,
    }
)


class SQLiteTaskQueueRepository:
    """Task queue admission, claim fencing and atomic progress and outcome publication."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories
        # Terminal observers run only after the queue's transaction commits.
        self._task_terminal_observers: list[Callable[[object], None]] = []

    def add_task_terminal_observer(self, observer: Callable[[object], None]) -> None:
        """Register one post-commit observer of a settled organizing Task."""

        if not callable(observer):
            raise ValueError("a Task terminal observer must be callable")
        self._task_terminal_observers.append(observer)

    # -- Task scheduling kernel (Slice 47) ----------------------------------
    #
    # One organizing Task owns its own queue eligibility, Worker claim,
    # heartbeat, cooperative control request and in-flight mutation boundary.
    # The ``task_scheduling`` row is keyed by ``task_id`` and exists only
    # because its Task does, so it is never a second managed queue object with
    # its own lifecycle.  A Task that was never admitted here has no row and is
    # never handed to this kernel: absence is not "queued", and no command
    # name, ``pending`` status or current Active configuration is used to infer
    # eligibility for an existing row.
    def admit_scheduled_task(
        self,
        task: PersistentTask,
        state: TaskSchedulingState,
        *,
        capacity: int,
        display: RunDisplayContext | None = None,
        api_token: bool = False,
    ) -> ScheduledTaskAdmission:
        """Commit one queued Task with its slot, evidence and dedupe identity.

        The exact principal/request repeat converges on the work that already
        exists — including while the queue is full — by returning the stored
        Task and its original admission facts.  The same identity with a
        different command/scope/pin/authority is refused instead of merging two
        different requests.  A *new* admission at full capacity writes nothing
        at all: no Task, no display row, no consumed authority, so the caller's
        existing work keeps its state.
        """

        require_capacity(capacity)
        self._require_scheduled_admission_values(task, state)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if api_token:
                    require_live_api_token(
                        self._connection,
                        state.admission_principal,
                        ApiPermission.EXECUTE_MANUAL_ORGANIZE,
                    )
                if state.admission_request_id is not None:
                    existing = self._scheduled_admission_locked(
                        state.admission_principal, state.admission_request_id
                    )
                    if existing is not None:
                        self._require_exact_scheduled_admission(existing, task, state)
                        self._connection.commit()
                        return ScheduledTaskAdmission(existing[0], existing[1], True)
                if self._scheduled_capacity_use_locked() >= capacity:
                    self._connection.rollback()
                    raise TaskQueueFull(SHARED_TASK_CAPACITY_FULL_MESSAGE)
                if api_token:
                    if (
                        state.admission_trigger is not TaskTrigger.RUN_ONCE
                        or not task.execute_authorized
                        or state.admission_request_id is None
                    ):
                        raise ValueError("a Bearer Run once needs an explicit execution admission")
                    try:
                        self._connection.execute(
                            "INSERT INTO admission_request_bindings "
                            "(actor, admission_request_id, kind, target_id, created_at) "
                            "VALUES (?, ?, ?, ?, ?)",
                            (
                                state.admission_principal,
                                state.admission_request_id,
                                API_TOKEN_RUN_ONCE_ADMISSION,
                                task.task_id,
                                task.created_at.isoformat(),
                            ),
                        )
                    except sqlite3.IntegrityError as error:
                        raise TaskAdmissionConflict(
                            "the request identity already admitted different work"
                        ) from error
                self._connection.execute(
                    _TASK_INSERT, self._repositories.records._task_values(task)
                )
                if display is not None:
                    self._repositories.records._insert_run_display_locked(
                        task.task_id, display, task.created_at
                    )
                self._connection.execute(_TASK_SCHEDULING_INSERT, self._scheduling_values(state))
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return ScheduledTaskAdmission(task, state, False)

    def has_api_token_run_once_admission(self, task_id: str) -> bool:
        with self._lock:
            row = self._connection.execute(
                """
                SELECT 1 FROM task_scheduling AS s
                JOIN admission_request_bindings AS b ON b.actor = s.admission_principal
                    AND b.admission_request_id = s.admission_request_id AND b.target_id = s.task_id
                WHERE s.task_id = ? AND s.admission_trigger = ? AND b.kind = ?
                """,
                (task_id, TaskTrigger.RUN_ONCE.value, API_TOKEN_RUN_ONCE_ADMISSION),
            ).fetchone()
        return row is not None

    def find_scheduled_admission(
        self, *, principal: str, request_id: str
    ) -> tuple[PersistentTask, TaskSchedulingState] | None:
        """The durable Task admitted by one exact principal/request identity."""

        with self._lock:
            return self._scheduled_admission_locked(principal, request_id)

    def list_run_once_task_admissions(
        self,
        *,
        principal_id: str | None = None,
        definition_id: str | None = None,
        limit: int = 50,
    ) -> tuple[tuple[PersistentTask, TaskSchedulingState], ...]:
        """Definition-bound Run once admissions whose durable identity is a Task.

        Only the admission-written origin is used; a historical Job-backed Run
        once keeps its own read path.  No display value is inferred from today's
        Active configuration.
        """

        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("Run once list limit must be between 1 and 100")
        query = (
            "SELECT s.task_id FROM task_scheduling s "
            "JOIN operations_run_display d ON d.task_id = s.task_id "
            "WHERE s.admission_trigger=? AND d.origin_definition_id IS NOT NULL "
            + ("AND s.admission_principal=? " if principal_id is not None else "")
            + ("AND d.origin_definition_id=? " if definition_id is not None else "")
            + "ORDER BY s.created_at DESC, s.task_id DESC LIMIT ?"
        )
        parameters = (
            (TaskTrigger.RUN_ONCE.value,)
            + ((principal_id,) if principal_id is not None else ())
            + ((definition_id,) if definition_id is not None else ())
            + (limit,)
        )
        with self._lock:
            rows = self._connection.execute(query, parameters).fetchall()
        values = []
        for row in rows:
            task = self._task_by_id(row["task_id"])
            state = self.get_task_scheduling(row["task_id"])
            if task is not None and state is not None:
                values.append((task, state))
        return tuple(values)

    def _task_by_id(self, task_id: str) -> PersistentTask | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM tasks WHERE task_id=?", (task_id,)
            ).fetchone()
        return self._repositories.records._task(row) if row else None

    def get_task_scheduling(self, task_id: str) -> TaskSchedulingState | None:
        with self._lock:
            return self._scheduled_state_locked(task_id)

    def count_scheduled_capacity_use(self) -> int:
        """Distinct organizing Tasks currently holding one shared slot."""

        with self._lock:
            return self._scheduled_capacity_use_locked()

    def claim_next_scheduled_task(
        self,
        now: datetime,
        *,
        worker_id: str,
        claim_token: str,
        lease_seconds: float,
    ) -> ScheduledTaskClaim | None:
        """Lease the oldest eligible Task to one eligible Worker.

        Selection and ownership both run inside one immediate write
        transaction, so two connections racing for the last eligible Task can
        never both observe it as claimable.  Only queued work (or a claim whose
        Worker never published the running boundary before its lease lapsed)
        is handed out: a Task that already entered a machine stage is never
        taken over by the ordinary claim, no matter how long ago its lease
        elapsed, because timeout/restart alone is not proof that nothing
        happened.  A Task carrying an unverified in-flight mutation is excluded
        absolutely.
        """

        self._repositories.discovery._require_claim_values(worker_id, claim_token, lease_seconds)
        if now.tzinfo is None:
            raise ValueError("Task claim timestamp needs timezone")
        expires_at = now + timedelta(seconds=float(lease_seconds))
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                worker = self._scheduled_worker_locked(worker_id, now)
                row = self._claimable_scheduled_task_locked(worker, now)
                if row is None:
                    self._connection.rollback()
                    return None
                cursor = self._connection.execute(
                    """UPDATE task_scheduling
                    SET queue_state=?, claim_generation=claim_generation+1, claim_token=?,
                        claim_worker_id=?, claimed_at=?, claim_expires_at=?, heartbeat_at=?,
                        updated_at=?
                    WHERE task_id=? AND claim_generation=?
                        AND queue_state IN (?, ?) AND mutation_state IS NULL""",
                    (
                        TaskQueueState.CLAIMED.value,
                        claim_token,
                        worker_id,
                        now.isoformat(),
                        expires_at.isoformat(),
                        now.isoformat(),
                        now.isoformat(),
                        row["task_id"],
                        int(row["claim_generation"]),
                        TaskQueueState.QUEUED.value,
                        TaskQueueState.CLAIMED.value,
                    ),
                )
                if cursor.rowcount != 1:
                    self._connection.rollback()
                    return None
                state = self._scheduled_state_locked(row["task_id"])
                task_row = self._connection.execute(
                    "SELECT * FROM tasks WHERE task_id=?", (row["task_id"],)
                ).fetchone()
                if state is None or task_row is None:
                    raise TaskSchedulingError(
                        "the claimed Task disappeared inside its own claim transaction"
                    )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return ScheduledTaskClaim(self._repositories.records._task(task_row), state)

    def claim_scheduled_task(
        self,
        task_id: str,
        now: datetime,
        *,
        worker_id: str,
        claim_token: str,
        lease_seconds: float,
    ) -> ScheduledTaskClaim | None:
        """Lease one explicitly named eligible Task inside its own transaction.

        A caller that already owns a durable Task identity must not take an
        unrelated queued Task just because it sorts first.  The Worker
        eligibility, admitted pin, queue eligibility, expired-claim takeover and
        ownership generation are the exact same rules as the global claim, but
        the candidate set is the named Task only.  A live claim held by another
        Worker, a running/settled Task, a missing pin match or an in-flight
        mutation all answer ``None``; nothing is stolen or reset.
        """

        bounded_text(task_id, "claim Task identity", maximum=200)
        self._repositories.discovery._require_claim_values(worker_id, claim_token, lease_seconds)
        if now.tzinfo is None:
            raise ValueError("Task claim timestamp needs timezone")
        expires_at = now + timedelta(seconds=float(lease_seconds))
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                worker = self._scheduled_worker_locked(worker_id, now)
                row = self._claimable_scheduled_task_locked(worker, now, task_id=task_id)
                if row is None:
                    self._connection.rollback()
                    return None
                cursor = self._connection.execute(
                    """UPDATE task_scheduling
                    SET queue_state=?, claim_generation=claim_generation+1, claim_token=?,
                        claim_worker_id=?, claimed_at=?, claim_expires_at=?, heartbeat_at=?,
                        updated_at=?
                    WHERE task_id=? AND claim_generation=?
                        AND queue_state IN (?, ?) AND mutation_state IS NULL""",
                    (
                        TaskQueueState.CLAIMED.value,
                        claim_token,
                        worker_id,
                        now.isoformat(),
                        expires_at.isoformat(),
                        now.isoformat(),
                        now.isoformat(),
                        row["task_id"],
                        int(row["claim_generation"]),
                        TaskQueueState.QUEUED.value,
                        TaskQueueState.CLAIMED.value,
                    ),
                )
                if cursor.rowcount != 1:
                    self._connection.rollback()
                    return None
                state = self._scheduled_state_locked(row["task_id"])
                task_row = self._connection.execute(
                    "SELECT * FROM tasks WHERE task_id=?", (row["task_id"],)
                ).fetchone()
                if state is None or task_row is None:
                    raise TaskSchedulingError(
                        "the claimed Task disappeared inside its own claim transaction"
                    )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return ScheduledTaskClaim(self._repositories.records._task(task_row), state)

    def heartbeat_scheduled_claim(
        self, fence: TaskClaimFence, *, lease_seconds: float
    ) -> TaskSchedulingState | None:
        """Extend exactly this Worker's live claim generation.

        The heartbeat names the Worker, the token *and* the generation.  A
        successor claim always mints a new generation/token, so refreshing the
        same generation after its lease elapsed cannot revive a lost owner and
        cannot race a takeover: the takeover transaction either committed first
        (and this update matches nothing) or sees the renewed expiry and waits.
        This keeps one genuinely long Provider/Storage call from being treated
        as a dead owner while nobody else has taken the work.  It never touches
        ``control_revision`` or ``control_request``: a normal heartbeat can
        never make a legitimate pause/cancel look stale.
        """

        if not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is required")
        expires_at = fence.now + timedelta(seconds=require_lease_seconds(lease_seconds))
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE task_scheduling
                SET claim_expires_at=?, heartbeat_at=?, updated_at=?
                WHERE task_id=? AND claim_token=? AND claim_worker_id=?
                    AND claim_generation=? AND queue_state=?""",
                (
                    expires_at.isoformat(),
                    fence.now.isoformat(),
                    fence.now.isoformat(),
                    fence.task_id,
                    fence.claim_token,
                    fence.worker_id,
                    fence.generation,
                    TaskQueueState.CLAIMED.value,
                ),
            )
            if cursor.rowcount != 1:
                return None
            return self._scheduled_state_locked(fence.task_id)

    def begin_scheduled_work(
        self, fence: TaskClaimFence, *, stage: TaskMachineStage
    ) -> TaskSchedulingState | None:
        """Publish the running boundary of one claimed Task, inside the fence.

        A queued Task becomes ``running`` only here — under the Worker's claim —
        never inside the admitting request, and only while the Task is still
        pending.  The admitted command, authority, scope, limit and pin are
        untouched.
        """

        stage = TaskMachineStage(stage)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if not self._scheduled_claim_locked(fence):
                    self._connection.rollback()
                    return None
                now = fence.now.isoformat()
                cursor = self._connection.execute(
                    """UPDATE tasks SET status=?, updated_at=?, started_at=COALESCE(started_at, ?)
                    WHERE task_id=? AND status=?""",
                    (
                        PersistentTaskStatus.RUNNING.value,
                        now,
                        now,
                        fence.task_id,
                        PersistentTaskStatus.PENDING.value,
                    ),
                )
                if cursor.rowcount != 1:
                    self._connection.rollback()
                    return None
                self._connection.execute(
                    "UPDATE task_scheduling SET machine_stage=?, updated_at=? WHERE task_id=?",
                    (stage.value, now, fence.task_id),
                )
                state = self._scheduled_state_locked(fence.task_id)
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return state

    def request_scheduled_control(
        self, task_id: str, control: TaskControl, *, now: datetime
    ) -> TaskSchedulingState:
        """Store one cooperative control request without releasing anything.

        The request is durable evidence of the operator's intent; the Task keeps
        its slot until its current owner acknowledges the boundary.  A repeated
        identical request is idempotent, a cancel escalates an earlier pause,
        and an accepted cancel can never be downgraded back to a pause.
        """

        control = TaskControl(control)
        if now.tzinfo is None:
            raise ValueError("Task control timestamp needs timezone")
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                state = self._scheduled_state_locked(task_id)
                if state is None:
                    raise TaskControlRejected(
                        f"task {task_id!r} was not admitted by the Task scheduling kernel"
                    )
                if state.control_request is control:
                    # A repeated pause/cancel is the same durable intent, even
                    # after it settled.  Returning the stored state keeps the
                    # request/acknowledgement history idempotent.
                    self._connection.commit()
                    return state
                if state.queue_state is TaskQueueState.SETTLED:
                    raise TaskControlRejected(
                        f"task {task_id!r} has already finished; there is nothing to stop"
                    )
                if state.control_request is TaskControl.CANCEL:
                    raise TaskControlRejected(
                        "a cancel was already accepted for this Task; it cannot be downgraded "
                        "to a pause"
                    )
                self._connection.execute(
                    """UPDATE task_scheduling
                    SET control_request=?, control_requested_at=?,
                        control_revision=control_revision+1, updated_at=?
                    WHERE task_id=?""",
                    (control.value, now.isoformat(), now.isoformat(), task_id),
                )
                state = self._scheduled_state_locked(task_id)
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        assert state is not None
        return state

    def request_scheduled_discovery_control(
        self,
        discovery: MediaDiscovery,
        *,
        control: TaskControl,
        expected_version: int,
        now: datetime,
    ) -> MediaDiscovery:
        """Record one pause/cancel for a kernel-managed Files work and its Task.

        The operator's request is durable before anything is released: the Task
        control fact is stored first, then, only when no Worker owns the claim
        and no Storage mutation is in flight, the Task's safe boundary is here
        and its slot is released together with the discovery display.  A claimed
        Task keeps its slot until its owner acknowledges at the existing safe
        boundary, and the engine settles the same discovery there.  No
        authority is consumed and no historical item/Result is rewritten.
        """

        if not isinstance(discovery, MediaDiscovery):
            raise ValueError("media discovery projection is required")
        if discovery.organize_task_id is None:
            raise ValueError("a kernel-managed discovery control requires its organizing Task")
        control = TaskControl(control)
        if now.tzinfo is None:
            raise ValueError("Task control timestamp needs timezone")
        current = self._repositories.discovery.get_media_discovery(discovery.discovery_id)
        if current is None:
            raise DiscoveryUnavailable("the discovery is no longer readable")
        if current.version != expected_version:
            raise DiscoveryConflict(
                "the discovery changed before this control was published",
                details={
                    "discoveryId": discovery.discovery_id,
                    "currentVersion": current.version,
                },
            )
        if current.terminal:
            raise DiscoveryError(
                "a finished discovery cannot be controlled",
                code="discovery_not_open",
                status=409,
                next_action="start a new bounded discovery from Files",
            )
        task_id = current.organize_task_id
        assert task_id is not None
        state = self.request_scheduled_control(task_id, control, now=now)
        if not self._scheduled_control_settles_immediately_locked(state):
            # A live owner or an unproved effect keeps the slot: record the
            # durable request and let the existing safe boundary acknowledge it.
            return self._persist_discovery_control_display(
                current, control, now, expected_version=expected_version
            )
        task_row = self._connection.execute(
            "SELECT * FROM tasks WHERE task_id=?", (task_id,)
        ).fetchone()
        if task_row is None:
            raise LookupError(f"task {task_id!r} was not found")
        task = self._repositories.records._task(task_row)
        items, queue_state = self._scheduled_control_items_locked(task, control, now)
        try:
            released = self.release_scheduled_claim(
                None,
                task=self._scheduled_control_task(task, control, now),
                items=items,
                queue_state=queue_state,
                stage=None,
                expected_control_revision=state.control_revision,
                discovery=current,
            )
        except TaskControlRejected:
            released = None
        if released is None:
            # A concurrent claim won the boundary between the request and the
            # release: keep the durable request and record the display only.
            return self._persist_discovery_control_display(
                current, control, now, expected_version=expected_version
            )
        loaded = self._repositories.discovery.get_media_discovery(discovery.discovery_id)
        return loaded if loaded is not None else current

    def request_scheduled_task_control(
        self,
        task_id: str,
        *,
        control: TaskControl,
        expected_version: str | None,
        now: datetime,
    ) -> PersistentTask:
        """Record one Task Center pause/cancel for a kernel-managed Task.

        This is the same Task control boundary the Files surface uses: the
        request is durable first, and a Task with no live owner settles its slot
        immediately at the safe boundary.  A Task that owns a discovery syncs
        that display in the same transaction.
        """

        control = TaskControl(control)
        if now.tzinfo is None:
            raise ValueError("Task control timestamp needs timezone")
        current = self._repositories.records.get_task(task_id)
        if current is None:
            raise LookupError(f"task {task_id!r} was not found")
        if expected_version is not None and expected_version != current.updated_at.isoformat():
            raise TaskControlRejected("the Task changed before this control was submitted")
        state = self.request_scheduled_control(task_id, control, now=now)
        discovery = self._repositories.discovery.get_media_discovery_for_task(task_id)
        if not self._scheduled_control_settles_immediately_locked(state):
            return current
        items, queue_state = self._scheduled_control_items_locked(current, control, now)
        self.release_scheduled_claim(
            None,
            task=self._scheduled_control_task(current, control, now),
            items=items,
            queue_state=queue_state,
            stage=None,
            expected_control_revision=state.control_revision,
            discovery=discovery,
        )
        return self._repositories.records.get_task(task_id) or current

    @staticmethod
    def _scheduled_control_settles_immediately_locked(state: TaskSchedulingState) -> bool:
        """Whether a queued/human-waiting/paused Task has no live owner now."""

        return (
            state.claim_token is None
            and not state.mutation_in_flight
            and state.queue_state in {TaskQueueState.QUEUED, TaskQueueState.WAITING_HUMAN}
        )

    def _scheduled_control_items_locked(
        self, task: PersistentTask, control: TaskControl, now: datetime
    ) -> tuple[tuple[PersistentTaskItem, ...], TaskQueueState]:
        from dataclasses import replace

        if True:
            wanted = {
                TaskItemStatus.PENDING,
                TaskItemStatus.PROCESSING,
                TaskItemStatus.WAITING_CONFIRM,
                TaskItemStatus.WAITING_RECOGNITION,
                TaskItemStatus.WAITING_METADATA,
                TaskItemStatus.WAITING_METADATA_CORRECTION,
                TaskItemStatus.WAITING_CLASSIFICATION,
            }
            target = TaskItemStatus.CANCELLED
            stage = "cancelled"
            error = "task cancelled"
            queue_state = TaskQueueState.SETTLED
        items = tuple(
            replace(item, status=target, stage=stage, updated_at=now, error=error)
            for item in self._repositories.records.list_items(task.task_id)
            if item.status in wanted
        )
        return (items, queue_state)

    @staticmethod
    def _scheduled_control_task(
        task: PersistentTask, control: TaskControl, now: datetime
    ) -> PersistentTask:
        from dataclasses import replace

        return replace(
            task,
            status=PersistentTaskStatus.CANCELLED,
            updated_at=now,
            completed_at=now,
            error="task cancelled",
        )

    def _refresh_task_item_counts_locked(self, task_id: str) -> None:
        """Re-derive one kernel Task's totals from its durable concrete sources.

        A Task may own several explicitly confirmed subsets, so its published
        aggregate is the whole TaskItem population rather than the execution that
        happens to be confirming right now. As in task_item_counts, processing
        progress counts every ended attempt, independently of its outcome.
        """

        completed = tuple(sorted(value.value for value in SETTLED_ITEM_STATUSES))
        failed = tuple(sorted(value.value for value in FAILED_ITEM_STATUSES))
        completed_marks = ", ".join("?" for _ in completed)
        failed_marks = ", ".join("?" for _ in failed)
        row = self._connection.execute(
            "SELECT COUNT(*) AS total_items, "
            f"COALESCE(SUM(CASE WHEN status IN ({completed_marks}) THEN 1 ELSE 0 END), 0) "
            "AS completed_items, "
            f"COALESCE(SUM(CASE WHEN status IN ({failed_marks}) THEN 1 ELSE 0 END), 0) "
            "AS failed_items "
            "FROM task_items WHERE task_id=?",
            (*completed, *failed, task_id),
        ).fetchone()
        self._connection.execute(
            "UPDATE tasks SET total_items=?, completed_items=?, failed_items=? WHERE task_id=?",
            (
                int(row["total_items"] or 0),
                int(row["completed_items"] or 0),
                int(row["failed_items"] or 0),
                task_id,
            ),
        )

    def _persist_discovery_control_display(
        self,
        discovery: MediaDiscovery,
        control: TaskControl,
        now: datetime,
        *,
        expected_version: int,
    ) -> MediaDiscovery:
        """Write only the discovery's operator-visible control flag.

        Used when a live owner keeps the slot: the durable Task request was
        already stored, so the display row must not claim the safe boundary has
        been reached yet.
        """

        updated = self._control_discovery_projection(discovery, control, now)
        return self._repositories.discovery.update_media_discovery(
            updated, expected_version=expected_version
        )

    def _publish_discovery_control_locked(
        self,
        discovery: MediaDiscovery,
        control: TaskControl,
        now: datetime,
    ) -> None:
        """Settle the linked discovery's display under the Task release."""

        # Cancelling the Task cancels *this* bounded preparation, whatever
        # stage it reached.  An analysis that already produced its exact
        # summary is no exception: the work it belonged to is final, so the
        # admission must not keep presenting itself as a live, confirmable
        # summary — or keep owning the concrete source against a later,
        # deliberate organizing request.  Known findings, the counters and
        # the linked plan rows are preserved exactly as recorded; only the
        # operator-visible stage and the cancellation fact change.
        self._connection.execute(
            "UPDATE media_discoveries SET status=?, version=version+1, "
            "cancel_requested=1, claim_worker_id=NULL, claim_token=NULL, "
            "claim_expires_at=NULL, updated_at=?, "
            "progress_json = CASE WHEN json_valid(progress_json) THEN json_set("
            "progress_json, '$.phase', ?, '$.message', ?) ELSE progress_json END "
            "WHERE discovery_id=? AND status NOT IN (?, ?)",
            (
                DiscoveryStatus.CANCELLED.value,
                now.isoformat(),
                "cancelled",
                (
                    "this organizing work was cancelled by the operator; its known "
                    "findings and summary are preserved as history and no further "
                    "analysis or execution is admitted for it"
                ),
                discovery.discovery_id,
                DiscoveryStatus.FAILED.value,
                DiscoveryStatus.CANCELLED.value,
            ),
        )

    @staticmethod
    def _control_discovery_projection(
        discovery: MediaDiscovery,
        control: TaskControl,
        now: datetime,
    ) -> MediaDiscovery:
        from dataclasses import replace

        return replace(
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

    def release_scheduled_claim(
        self,
        fence: TaskClaimFence | None,
        *,
        task: PersistentTask,
        items: tuple[PersistentTaskItem, ...],
        queue_state: TaskQueueState,
        stage: TaskMachineStage | None,
        expected_control_revision: int | None = None,
        discovery: MediaDiscovery | None = None,
        manual_execution: ManualExecution | None = None,
        manual_execution_items: tuple[ManualExecutionItem, ...] = (),
        initial_execution_stage: str | None = None,
        close_recorded_unknown_boundary: bool = False,
    ) -> TaskSchedulingState | None:
        """Publish one truthful queue transition and give the slot back.

        The Task aggregate, each affected TaskItem and the scheduling row commit
        together, so a reloaded projection can never show a released slot beside
        a Task that still claims machine work.  When ``discovery`` names the
        linked Files preparation, its display row is settled in the same
        transaction, so an acknowledged pause/cancel can never leave the Task
        and its discovery disagreeing about the same work.  The release is
        refused while the Task still carries an unverified in-flight mutation: a
        requested pause or cancel keeps its slot until that boundary is proved,
        and no control can force an in-flight effect to be forgotten.

        ``close_recorded_unknown_boundary`` names the one legitimate exception
        inside that same transaction (Slice 47 capacity rule): when the pass's
        own runner has already returned, every durable item is terminal or
        human-waiting, and the marked item's attempt published its Result, the
        boundary is a *recorded* unknown effect rather than a call still in
        flight.  The one-slot-per-Task rule then releases the slot without
        touching that Result, its unknown effects or the Task's recorded
        history.  A queued/processing sibling, a marker without a published
        Result or any other unproved state still keeps the claim and the slot.

        ``manual_execution``/``manual_execution_items`` publish one settled
        manual execution projection in the same transaction: either an accepted
        cancellation's cancelled projection, or — for a non-cancel release — a
        terminal projection of a pass whose calls already returned (the Slice 48
        technical-stop close).  A running execution projection is refused, so a
        released Task can never leave its execution row claiming to be alive.

        ``initial_execution_stage`` freezes the bounded, write-once evidence of
        an automatic Task's FIRST execution stage in the same transaction: the
        stage's own end status, its real window and the exact item evidence it
        published.  A later continuation of the same Task never rewrites that
        row, so the Automation records read keeps expressing the original stage
        while the Task aggregate moves on.  A stage that never started (no
        ``started_at``) is never frozen — there is no executed stage to prove,
        and inventing one would fabricate history.
        """

        queue_state = TaskQueueState(queue_state)
        if queue_state not in {
            TaskQueueState.WAITING_HUMAN,
            TaskQueueState.SETTLED,
        }:
            raise ValueError("a released Task must settle or wait for a human")
        if initial_execution_stage is not None and not isinstance(initial_execution_stage, str):
            raise ValueError("the initial execution stage label must be a string or None")
        if fence is not None and not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is invalid")
        if stage is not None:
            stage = TaskMachineStage(stage)
        if not isinstance(task, PersistentTask):
            raise ValueError("the resulting Task projection is required")
        if fence is not None and task.task_id != fence.task_id:
            # The Task identity and the ownership generation must name the same
            # durable work.  Never rewrite one side to "repair" a mismatched
            # pair: a Worker holding Task B's claim may not publish Task A.
            raise TaskSchedulingError(
                "the published Task does not match the claim fence; a Worker may only "
                "publish its own Task"
            )
        for item in items:
            if item.task_id != task.task_id:
                raise TaskSchedulingError(
                    "a released TaskItem must belong to the Task being released"
                )
        if manual_execution is not None:
            if not isinstance(manual_execution, ManualExecution):
                raise ValueError("the released manual execution projection is invalid")
            if manual_execution.task_id != task.task_id:
                raise TaskSchedulingError(
                    "a released manual execution must belong to the Task being released"
                )
        for item in manual_execution_items:
            if not isinstance(item, ManualExecutionItem):
                raise ValueError("a released manual execution item projection is invalid")
            if manual_execution is None or item.execution_id != manual_execution.execution_id:
                raise TaskSchedulingError(
                    "released manual execution items must belong to the released execution"
                )
        now = fence.now if fence is not None else task.updated_at
        if now.tzinfo is None:
            raise ValueError("Task release timestamp needs timezone")
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                state = self._scheduled_state_locked(task.task_id)
                if state is None:
                    raise TaskControlRejected(
                        f"task {task.task_id!r} was not admitted by the Task scheduling kernel"
                    )
                if (
                    state.mutation_in_flight
                    and close_recorded_unknown_boundary
                    and self._recorded_unknown_boundary_is_finished_locked(
                        task.task_id, state, queue_state
                    )
                ):
                    # The calls of this finished pass all returned and the
                    # affected attempt recorded its own outcome; the boundary
                    # is history now, not live work.  Clearing the current
                    # handling state never rewrites that Result.
                    self._connection.execute(
                        """UPDATE task_scheduling
                        SET mutation_state=NULL, mutation_item_id=NULL, mutation_action=NULL,
                            updated_at=?
                        WHERE task_id=? AND mutation_item_id=?""",
                        (now.isoformat(), task.task_id, state.mutation_item_id),
                    )
                    state = self._scheduled_state_locked(task.task_id)
                if state is not None and state.mutation_in_flight:
                    raise TaskControlRejected(
                        "this Task still has an unverified in-flight mutation; its slot and "
                        "uncertain effect are retained until that boundary is proved"
                    )
                if (
                    expected_control_revision is not None
                    and state.control_revision != expected_control_revision
                ):
                    raise TaskControlRejected(
                        "the accepted control request changed; read the Task again before "
                        "acknowledging it"
                    )
                if (
                    expected_control_revision is None
                    and state.control_request is TaskControl.CANCEL
                ):
                    # An accepted cancellation is the operator's own final intent:
                    # a concurrent terminal publication never overwrites it.
                    raise TaskControlRejected(
                        "a cancel was already accepted for this Task; acknowledge that "
                        "cancellation instead of publishing a terminal outcome"
                    )
                if fence is not None:
                    if not self._scheduled_claim_locked(fence):
                        self._connection.rollback()
                        return None
                elif state.claim_token is not None:
                    raise TaskControlRejected(
                        "a claimed Task is only released by its current claim owner"
                    )
                # A release says the whole Task has no more machine work.  That
                # is only true when *every* durable sibling agrees, not just the
                # items this caller happened to pass: a queued/processing item
                # left outside the parameter still holds real work and its slot.
                self._require_no_machine_items_locked(task.task_id, items, queue_state)
                self._require_scheduled_authority_locked(task)
                self._connection.execute(
                    _TASK_SCHEDULED_PUBLICATION_UPDATE,
                    self._scheduled_publication_values(task),
                )
                for item in items:
                    if self._scheduled_item_is_superseded_locked(task.task_id, item.item_id):
                        # Slice 47 AC-23: a newer explicitly confirmed Task owns
                        # this source.  The recorded outcome still counts in the
                        # aggregate this release publishes, but the previous
                        # owner neither re-publishes the row nor starts it.
                        continue
                    self._require_scheduled_item_locked(
                        task.task_id, item, stage=TaskItemPublication.PROGRESS
                    )
                    bound = self._repositories.records._bind_item_to_current_occurrence(item)
                    self._connection.execute(
                        _TASK_ITEM_UPSERT, self._repositories.records._item_values(bound)
                    )
                if manual_execution is not None:
                    if (
                        state.control_request is not TaskControl.CANCEL
                        and manual_execution.status.value not in _TERMINAL_MANUAL_EXECUTION_STATUSES
                    ):
                        raise TaskControlRejected(
                            "a released manual execution must settle an accepted cancel or "
                            "carry a terminal technically-ended projection; a running "
                            "execution never settles a Task"
                        )
                    cursor = self._connection.execute(
                        "UPDATE manual_executions SET status=?, next_action=?, error=?, "
                        "updated_at=?, completed_at=? WHERE execution_id=?",
                        (
                            manual_execution.status.value,
                            manual_execution.next_action,
                            manual_execution.error,
                            manual_execution.updated_at.isoformat(),
                            (
                                manual_execution.completed_at.isoformat()
                                if manual_execution.completed_at
                                else None
                            ),
                            manual_execution.execution_id,
                        ),
                    )
                    if cursor.rowcount != 1:
                        raise LookupError(
                            f"manual execution {manual_execution.execution_id!r} was not found"
                        )
                    for item in manual_execution_items:
                        cursor = self._connection.execute(
                            "UPDATE manual_execution_items SET status=?, stage=?, result_id=?, "
                            "effect_certainty=?, completed_operations=?, uncertain_effects=?, "
                            "error=?, next_action=?, updated_at=? "
                            "WHERE execution_item_id=? AND execution_id=?",
                            (
                                item.status.value,
                                item.stage,
                                item.result_id,
                                item.effect_certainty,
                                json.dumps(item.completed_operations, ensure_ascii=False),
                                json.dumps(item.uncertain_effects, ensure_ascii=False),
                                item.error,
                                item.next_action,
                                item.updated_at.isoformat(),
                                item.execution_item_id,
                                manual_execution.execution_id,
                            ),
                        )
                        if cursor.rowcount != 1:
                            raise LookupError(
                                f"manual execution item {item.execution_item_id!r} was not found"
                            )
                # Freeze the bounded, write-once evidence of this Task's FIRST
                # automatic execution stage in the same claim-fenced
                # transaction that publishes its end.  The item states above are
                # already final here, so the frozen counts describe exactly what
                # this stage published; a later continuation of the same Task
                # never rewrites the row.
                if initial_execution_stage is not None and task.started_at is not None:
                    self._record_initial_execution_locked(
                        task.task_id,
                        initial_execution_stage,
                        task.started_at,
                        now,
                    )
                # Retire exactly this round's short-lived execution locks in the
                # same transaction that gives the claim back.  A new owner can
                # only acquire its own generation after this commit, so a late
                # cleanup can never delete the next round's lock.  Durable
                # source ownership lives on the items and is untouched.
                self._connection.execute("DELETE FROM file_locks WHERE task_id=?", (task.task_id,))
                acknowledged_at = (
                    now if state.control_request is not None else state.control_acknowledged_at
                )
                self._connection.execute(
                    """UPDATE task_scheduling
                    SET queue_state=?, machine_stage=?, claim_token=NULL,
                        claim_worker_id=NULL, claimed_at=NULL, claim_expires_at=NULL,
                        heartbeat_at=NULL, control_acknowledged_at=?, updated_at=?
                    WHERE task_id=?""",
                    (
                        queue_state.value,
                        stage.value if stage is not None else None,
                        acknowledged_at.isoformat() if acknowledged_at is not None else None,
                        now.isoformat(),
                        task.task_id,
                    ),
                )
                if discovery is not None and state.control_request is not None:
                    self._publish_discovery_control_locked(discovery, state.control_request, now)
                state = self._scheduled_state_locked(task.task_id)
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        if queue_state is TaskQueueState.SETTLED:
            self._publish_settled_task(task.task_id)
        return state

    def _publish_settled_task(self, task_id: str) -> None:
        """Offer one settled Task outcome to its post-commit observers.

        The terminal row is already committed when this runs, so an observer can
        neither abort nor roll back the media/Task result.  Every observer is
        isolated: one publisher fault must not stop the others, and none may
        turn a durable terminal outcome into a retryable failure.
        """

        observers = tuple(self._task_terminal_observers)
        if not observers:
            return
        task = self._repositories.records.get_task(task_id)
        if task is None:
            return
        for observer in observers:
            try:
                observer(task)
            except Exception:
                continue

    def _record_initial_execution_locked(
        self,
        task_id: str,
        stage_status: str,
        started_at: datetime,
        finished_at: datetime,
    ) -> None:
        """Freeze one automatic Task's first-stage evidence inside the open write.

        The caller already holds the claim-fenced publication transaction, so
        the frozen row and the stage end it describes commit (or fail) together.
        The aggregate is computed by the exact same per-item evidence vocabulary
        the Automation records read uses, so the frozen counts can never
        disagree with the read model that consumes them.  The write is
        write-once: a Task that already carries its first-stage row keeps it, so
        a later continuation pass, retry or re-settlement of the same Task never
        rewrites the original stage's outcome or times.
        """

        if started_at.tzinfo is None or finished_at.tzinfo is None:
            raise ValueError("initial execution stage instants need timezone")
        settled = "('success', 'failed', 'partial', 'skipped', 'ignored', 'cancelled')"
        self._connection.execute(
            f"""
            INSERT INTO task_initial_executions (
                task_id, stage_status, started_at, finished_at,
                item_count, success_count, uncertain_count, partial_effect_count,
                skipped_count, cancelled_count, failed_count, attachment_failed_count,
                unreadable_count, waiting_count, recorded_at
            )
            SELECT ?, ?, ?, ?, aggregate.*, ? FROM (
                SELECT COUNT(*) AS item_count,
                    COALESCE(SUM(succeeded), 0) AS success_count,
                    COALESCE(SUM(uncertain), 0) AS uncertain_count,
                    COALESCE(SUM(partial_effect), 0) AS partial_effect_count,
                    COALESCE(SUM(CASE WHEN disposition IN ('skipped', 'ignored')
                        THEN 1 ELSE 0 END), 0) AS skipped_count,
                    COALESCE(SUM(CASE WHEN disposition = 'cancelled'
                        THEN 1 ELSE 0 END), 0) AS cancelled_count,
                    COALESCE(SUM(CASE WHEN disposition IN ('failed', 'partial')
                        THEN 1 ELSE 0 END), 0) AS failed_count,
                    COALESCE(SUM(attachment_failed), 0) AS attachment_failed_count,
                    COALESCE(SUM(CASE WHEN unreadable OR attachment_unreadable
                        OR disposition NOT IN {settled}
                        THEN 1 ELSE 0 END), 0) AS unreadable_count,
                    COALESCE(SUM(CASE WHEN disposition NOT IN {settled}
                        THEN 1 ELSE 0 END), 0) AS waiting_count
                FROM (
                    SELECT i.task_id, {TASK_ITEM_STAGE_EVIDENCE_SELECT}
                    FROM task_items i LEFT JOIN (
                        SELECT results.*, ROW_NUMBER() OVER (
                            PARTITION BY task_id, item_id
                            ORDER BY created_at DESC, result_id DESC
                        ) AS latest_rank
                        FROM task_results results WHERE results.task_id = ?
                    ) r ON r.task_id = i.task_id AND r.item_id = i.item_id AND r.latest_rank = 1
                    WHERE i.task_id = ?
                ) item_evidence
            ) aggregate
            WHERE NOT EXISTS (
                SELECT 1 FROM task_initial_executions existing WHERE existing.task_id = ?
            )
            """,
            (
                task_id,
                stage_status,
                started_at.isoformat(),
                finished_at.isoformat(),
                finished_at.isoformat(),
                task_id,
                task_id,
                task_id,
            ),
        )

    def yield_scheduled_claim(
        self,
        fence: TaskClaimFence,
        *,
        task: PersistentTask,
        items: tuple[PersistentTaskItem, ...],
        stage: TaskMachineStage,
        queue_eligible_at: datetime | None,
    ) -> TaskSchedulingState | None:
        """Return this pass's claim while the same Task keeps its queued slot.

        Only the current owner may yield.  The Task aggregate is published under
        the same fence, every supplied item must belong to it, and the shared
        slot is deliberately *not* released: this is bounded machine work that
        needs another pass, not a human wait, a pause or a terminal outcome.
        A pending control request is settled by its acknowledgement path instead
        of being silently ignored here.
        """

        if not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is required")
        if not isinstance(task, PersistentTask):
            raise ValueError("the yielded Task projection is required")
        if task.task_id != fence.task_id:
            raise TaskSchedulingError("the yielded Task does not match the claim fence")
        stage = TaskMachineStage(stage)
        if queue_eligible_at is not None and queue_eligible_at.tzinfo is None:
            raise ValueError("Task queue eligibility instant needs timezone")
        for item in items:
            if item.task_id != task.task_id:
                raise TaskSchedulingError("a yielded TaskItem must belong to the yielded Task")
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if not self._scheduled_claim_locked(fence):
                    self._connection.rollback()
                    return None
                state = self._scheduled_state_locked(fence.task_id)
                if state is None:
                    raise TaskControlRejected(
                        f"task {fence.task_id!r} was not admitted by the Task scheduling kernel"
                    )
                if state.mutation_in_flight:
                    raise TaskControlRejected(
                        "this Task still has an unverified in-flight mutation; it cannot be yielded"
                    )
                if state.control_request is not None:
                    raise TaskControlRejected(
                        "a control request is pending; acknowledge it at the safe boundary"
                    )
                self._require_scheduled_authority_locked(task)
                self._connection.execute(
                    _TASK_SCHEDULED_PUBLICATION_UPDATE,
                    self._scheduled_publication_values(task),
                )
                self._connection.execute(
                    """UPDATE task_scheduling
                    SET queue_state=?, machine_stage=?, queue_eligible_at=?,
                        claimed_at=NULL, claim_expires_at=NULL, heartbeat_at=NULL,
                        updated_at=?
                    WHERE task_id=? AND claim_token=? AND claim_generation=?""",
                    (
                        TaskQueueState.QUEUED.value,
                        stage.value,
                        queue_eligible_at.isoformat() if queue_eligible_at else None,
                        fence.now.isoformat(),
                        fence.task_id,
                        fence.claim_token,
                        fence.generation,
                    ),
                )
                state = self._scheduled_state_locked(fence.task_id)
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return state

    def requeue_scheduled_task(
        self,
        *,
        task_id: str,
        expected_snapshot_id: str | None,
        expected_snapshot_digest: str | None,
        expected_control_revision: int | None,
        capacity: int,
        now: datetime,
        stage: TaskMachineStage | None = None,
        queue_eligible_at: datetime | None = None,
        continuation_actor: str | None = None,
        api_token_id: str | None = None,
    ) -> TaskSchedulingState:
        """Re-admit human-waiting or safely paused work of the same Task.

        Re-entry checks the durable state, the accepted control revision and the
        Task's original configuration pin, then re-checks the shared capacity in
        the same transaction as the transition.  At full capacity nothing is
        written: the waiting/paused state, saved choices, summary, results and
        consumed authority stay exactly as they were and no automatic
        continuation is registered.  The claim generation advances, so a frame
        from the previous claim can never publish again, and neither the
        authority nor the pin is refreshed.  ``continuation_actor``, when given,
        records the authenticated operator who requested this exact re-entry
        without changing the Task's original admission principal.
        """

        require_capacity(capacity)
        if now.tzinfo is None:
            raise ValueError("Task requeue timestamp needs timezone")
        if (expected_snapshot_id is None) != (expected_snapshot_digest is None):
            raise ValueError("Task configuration pin identity must be a complete pair")
        if queue_eligible_at is not None and queue_eligible_at.tzinfo is None:
            raise ValueError("Task queue eligibility instant needs timezone")
        if stage is not None:
            stage = TaskMachineStage(stage)
        if continuation_actor is not None:
            continuation_actor = bounded_text(
                continuation_actor, "Task continuation actor", maximum=128
            )
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if api_token_id is not None:
                    require_live_api_token(
                        self._connection, api_token_id, ApiPermission.SUBMIT_DRY_RUN
                    )
                state = self._scheduled_state_locked(task_id)
                if state is None:
                    raise TaskControlRejected(
                        f"task {task_id!r} was not admitted by the Task scheduling kernel"
                    )
                if state.queue_state is not TaskQueueState.WAITING_HUMAN:
                    raise TaskControlRejected(
                        "only human-waiting or decision-pending work can be re-queued"
                    )
                if state.mutation_in_flight:
                    raise TaskControlRejected(
                        "this Task has an unverified in-flight mutation; it is never re-queued "
                        "as if nothing happened"
                    )
                if state.control_request is TaskControl.CANCEL:
                    # Even the newest control revision cannot turn an accepted
                    # cancellation back into runnable work.  A fresh organizing
                    # request is a new admission, not a resume of this Task.
                    raise TaskControlRejected(
                        "a cancel was already accepted for this Task; it is not re-queued"
                    )
                if (
                    expected_control_revision is not None
                    and state.control_revision != expected_control_revision
                ):
                    raise TaskControlRejected(
                        "the accepted control request changed; read the Task again"
                    )
                task_row = self._connection.execute(
                    "SELECT * FROM tasks WHERE task_id=?", (task_id,)
                ).fetchone()
                if task_row is None:
                    raise LookupError(f"task {task_id!r} was not found")
                task = self._repositories.records._task(task_row)
                if task.status is PersistentTaskStatus.CANCELLED:
                    raise TaskControlRejected(
                        "a cancelled Task is not re-queued; that is a new organizing request"
                    )
                if (task.configuration_snapshot_id, task.configuration_snapshot_digest) != (
                    expected_snapshot_id,
                    expected_snapshot_digest,
                ):
                    raise TaskControlRejected(
                        "the admitted configuration pin changed; this Task's remaining work "
                        "cannot be continued under a different context"
                    )
                if self._scheduled_capacity_use_locked() >= capacity:
                    self._connection.rollback()
                    raise TaskQueueFull(SHARED_TASK_CAPACITY_FULL_MESSAGE)
                self._connection.execute(
                    """UPDATE tasks SET status=?, updated_at=?, completed_at=NULL, error=NULL
                    WHERE task_id=?""",
                    (
                        PersistentTaskStatus.PENDING.value,
                        now.isoformat(),
                        task_id,
                    ),
                )
                self._connection.execute(
                    """UPDATE task_scheduling
                    SET queue_state=?, machine_stage=?, queue_eligible_at=?,
                        claim_generation=claim_generation+1, claim_token=NULL,
                        claim_worker_id=NULL, claimed_at=NULL, claim_expires_at=NULL,
                        heartbeat_at=NULL, control_request=NULL, control_requested_at=NULL,
                        control_acknowledged_at=NULL, continuation_actor=?, updated_at=?
                    WHERE task_id=?""",
                    (
                        TaskQueueState.QUEUED.value,
                        stage.value if stage is not None else None,
                        queue_eligible_at.isoformat() if queue_eligible_at else None,
                        continuation_actor,
                        now.isoformat(),
                        task_id,
                    ),
                )
                state = self._scheduled_state_locked(task_id)
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        assert state is not None
        return state

    def requeue_scheduled_analysis(
        self,
        task_id: str,
        discovery: MediaDiscovery,
        *,
        expected_version: int,
        capacity: int,
        now: datetime,
        stage: TaskMachineStage = TaskMachineStage.ANALYSIS,
        api_token_id: str | None = None,
        additional_token_permissions: tuple[ApiPermission, ...] = (),
    ) -> MediaDiscovery:
        """Re-register one human-waiting Task's analysis and its discovery atomically.

        An operator-triggered re-analysis (a saved four-type decision, an
        explicit re-analysis or a resume) must move the *same* Task back to
        queued machine work and publish the discovery's ``analyzing`` stage in
        one transaction.  The shared capacity is re-checked here, so a full queue
        leaves the waiting state, saved choices, summary and consumed authority
        exactly as they were and raises :class:`TaskQueueFull`.
        """

        require_capacity(capacity)
        if now.tzinfo is None:
            raise ValueError("analysis requeue timestamp needs timezone")
        if discovery.organize_task_id != task_id:
            raise ValueError("analysis requeue discovery does not belong to its Task")
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if api_token_id is not None:
                    require_live_api_token(
                        self._connection,
                        api_token_id,
                        ApiPermission.SUBMIT_DRY_RUN,
                        *additional_token_permissions,
                    )
                state = self._scheduled_state_locked(task_id)
                if state is None:
                    raise TaskControlRejected(
                        f"task {task_id!r} was not admitted by the Task scheduling kernel"
                    )
                if state.queue_state is not TaskQueueState.WAITING_HUMAN:
                    raise TaskControlRejected(
                        "only human-waiting or decision-pending work can re-enter analysis"
                    )
                if state.mutation_in_flight:
                    raise TaskControlRejected(
                        "this Task has an unverified in-flight mutation; it is never re-analyzed"
                    )
                if state.control_request is TaskControl.CANCEL:
                    raise TaskControlRejected(
                        "a cancel was already accepted for this Task; it is not re-analyzed"
                    )
                task_row = self._connection.execute(
                    "SELECT * FROM tasks WHERE task_id=?", (task_id,)
                ).fetchone()
                if task_row is None:
                    raise LookupError(f"task {task_id!r} was not found")
                task = self._repositories.records._task(task_row)
                if task.status is PersistentTaskStatus.CANCELLED:
                    raise TaskControlRejected(
                        "a cancelled Task is not re-analyzed; that is a new organizing request"
                    )
                if self._scheduled_capacity_use_locked() >= capacity:
                    self._connection.rollback()
                    raise TaskQueueFull(SHARED_TASK_CAPACITY_FULL_MESSAGE)
                cursor = self._connection.execute(
                    "UPDATE media_discoveries SET status=?, version=?, progress_json=?, "
                    "preview_id=?, error=?, updated_at=?, "
                    "claim_worker_id=NULL, claim_token=NULL, claim_expires_at=NULL "
                    "WHERE discovery_id=? AND version=?",
                    (
                        discovery.status.value,
                        discovery.version,
                        json.dumps(
                            discovery.progress.document(), ensure_ascii=False, sort_keys=True
                        ),
                        discovery.preview_id,
                        discovery.error,
                        discovery.updated_at.isoformat(),
                        discovery.discovery_id,
                        expected_version,
                    ),
                )
                if cursor.rowcount != 1:
                    current = self._repositories.discovery._load_media_discovery_locked(
                        discovery.discovery_id
                    )
                    raise DiscoveryConflict(
                        "the discovery changed before this analysis was published",
                        details={
                            "discoveryId": discovery.discovery_id,
                            "currentVersion": current.version if current is not None else None,
                        },
                    )
                self._connection.execute(
                    "UPDATE tasks SET status=?, updated_at=?, completed_at=NULL, error=NULL "
                    "WHERE task_id=?",
                    (PersistentTaskStatus.PENDING.value, now.isoformat(), task_id),
                )
                self._connection.execute(
                    """UPDATE task_scheduling
                    SET queue_state=?, machine_stage=?, queue_eligible_at=NULL,
                        claim_generation=claim_generation+1, claim_token=NULL,
                        claim_worker_id=NULL, claimed_at=NULL, claim_expires_at=NULL,
                        heartbeat_at=NULL, control_request=NULL, control_requested_at=NULL,
                        control_acknowledged_at=NULL, updated_at=?
                    WHERE task_id=?""",
                    (
                        TaskQueueState.QUEUED.value,
                        TaskMachineStage(stage).value,
                        now.isoformat(),
                        task_id,
                    ),
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return self._repositories.discovery.get_media_discovery(discovery.discovery_id)

    def upsert_scheduled_item(
        self,
        fence: TaskClaimFence,
        item: PersistentTaskItem,
        *,
        stage: TaskItemPublication = TaskItemPublication.PROGRESS,
    ) -> bool:
        """Publish one TaskItem start/progress only while the claim is current."""

        if not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is required")
        stage = TaskItemPublication(stage)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if not self._scheduled_claim_locked(fence):
                    self._connection.rollback()
                    return False
                self._require_scheduled_item_locked(fence.task_id, item, stage=stage)
                bound = self._repositories.records._bind_item_to_current_occurrence(item)
                self._connection.execute(
                    _TASK_ITEM_UPSERT, self._repositories.records._item_values(bound)
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return True

    def begin_scheduled_item_with_ownership(
        self,
        fence: TaskClaimFence,
        item: PersistentTaskItem,
        *,
        source_version: SourceVersionEvidence | None = None,
        stage: TaskItemPublication = TaskItemPublication.START,
        exclude_failed_history: bool = False,
    ) -> tuple[bool, dict[str, object] | None]:
        """Start one scheduled TaskItem only while its source is still free.

        Task47.3: the kernel-managed item start previously re-checked cross-Task
        source ownership *before* the claim-fenced write, so two concurrent
        Workers of two legitimate admissions could both pass that read and then
        each register the same verified source as their own unfinished work.
        This is the deciding boundary instead: one ``BEGIN IMMEDIATE``
        transaction resolves the live claim, the shared source ownership and
        this attempt's item write together, reusing exactly the identity,
        version, discovery-reservation and legal-lineage rules of
        ``claim_task_item_with_ownership`` plus the scheduled attempt/outcome
        protections of ``_require_scheduled_item_locked``.

        Task47.5 P1: with ``exclude_failed_history`` this same transaction also
        answers the automatic entrance's per-source history question.  Reading
        that history earlier — in the application service, before this write —
        left a gap in which a deliberate manual organize could record a new
        ``PARTIAL``/``FAILED`` outcome for the very same version; this pass then
        went on to process and mutate a file its own rule had to exclude.  Here
        the ownership decision, the latest applicable formal outcome and the
        terminal not-processed row are one commit: the exclusion consumes no
        attempt for execution, calls no Provider and mutates no Storage, and an
        unreadable history records the fail-closed row instead of proceeding.

        Returns ``(True, None)`` after the item row is committed, ``(False,
        owner)`` when another unfinished work owns the source (nothing written)
        and ``(False, None)`` when this Worker no longer owns the claim (nothing
        written).  No Storage/Provider call happens inside the transaction, so a
        slow provider can never hold the write lock.
        """

        if not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is required")
        if item.source_storage_path is None:
            raise ValueError("Task item source Storage identity is required")
        stage = TaskItemPublication(stage)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if not self._scheduled_claim_locked(fence):
                    self._connection.rollback()
                    return False, None
                owner = self._repositories.ownership._find_owned_source_work_locked(
                    storage_id=item.storage_id,
                    source_path=item.source_path,
                    storage_path=item.source_storage_path,
                    resource_library_id=item.resource_library_id,
                    source_fingerprint=item.source_fingerprint,
                    source_version=source_version,
                    exclude_task_id=item.task_id,
                )
                if owner is not None:
                    self._connection.rollback()
                    return False, owner
                gated = (
                    self._scheduled_history_gate_item_locked(
                        item,
                        source_version=source_version,
                    )
                    if exclude_failed_history
                    else None
                )
                written_item = gated if gated is not None else item
                self._require_scheduled_item_locked(fence.task_id, written_item, stage=stage)
                bound = self._repositories.records._bind_item_to_current_occurrence(written_item)
                self._connection.execute(
                    _TASK_ITEM_UPSERT, self._repositories.records._item_values(bound)
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return True, None

    def _scheduled_history_gate_item_locked(
        self,
        item: PersistentTaskItem,
        *,
        source_version: SourceVersionEvidence | None,
    ) -> PersistentTaskItem | None:
        """The terminal not-processed row this automatic admission must write.

        Called inside ``begin_scheduled_item_with_ownership``'s open
        transaction, so the answer and its durable record commit together.  A
        read failure is fail-closed: the row says the history was unreadable and
        the file was not processed.  ``None`` means the latest applicable formal
        outcome does not exclude this source, so the ordinary start proceeds.
        """

        try:
            outcome = self._repositories.ownership.latest_organize_source_outcome(
                storage_id=item.storage_id,
                source_path=item.source_path,
                storage_path=item.source_storage_path,
                resource_library_id=item.resource_library_id,
                source_fingerprint=item.source_fingerprint,
                source_version=source_version,
                exclude_task_id=item.task_id,
            )
        except Exception:  # noqa: BLE001 - one bounded fail-closed read
            return replace(
                item,
                status=TaskItemStatus.SKIPPED,
                stage=HISTORY_UNAVAILABLE_ITEM_STAGE,
                execution_status=None,
                error=HISTORY_UNAVAILABLE_ITEM_REASON,
                progress=None,
            )
        if outcome is None:
            return None
        status = str(outcome.get("status") or "")
        if status not in EXCLUDING_HISTORY_OUTCOME_STATUSES:
            return None
        return replace(
            item,
            status=TaskItemStatus.SKIPPED,
            stage=HISTORY_EXCLUDED_ITEM_STAGE,
            execution_status=None,
            error=history_excluded_item_reason(status),
            progress=None,
        )

    def begin_scheduled_mutation(self, fence: TaskClaimFence, *, item_id: str, action: str) -> bool:
        """Record the durable boundary immediately before one Storage mutation.

        From this instant the Task is not claimable and not re-queueable, even
        after timeout, lease expiry or restart, until the same owner publishes
        the affected item's outcome.  A Task that already carries an unverified
        boundary is never given a second one, so an unresolved effect cannot be
        overwritten by the next attempt.  Publishing the marked attempt's own
        Result ends that occupancy; a different item still passes its own
        replay checks before it may enter a mutation.
        """

        if not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is required")
        action = bounded_text(action, "Task mutation action", maximum=MAX_MUTATION_ACTION_LENGTH)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if not self._scheduled_claim_locked(fence):
                    self._connection.rollback()
                    return False
                item = self._connection.execute(
                    "SELECT task_id, status, attempts FROM task_items WHERE item_id=?", (item_id,)
                ).fetchone()
                if item is None or item["task_id"] != fence.task_id:
                    raise TaskSchedulingError(
                        "a Task mutation boundary must name one item of this Task"
                    )
                stored_status = TaskItemStatus(item["status"])
                if stored_status is not TaskItemStatus.PROCESSING:
                    raise TaskSchedulingError(
                        "only a processing TaskItem can enter a Storage mutation; a settled or "
                        "waiting item is not started again"
                    )
                if not self._scheduled_item_effect_history_is_replay_safe_locked(item_id):
                    raise TaskSchedulingError(
                        "this TaskItem recorded a non-empty or unverified effect; it is never "
                        "mutated again"
                    )
                state = self._scheduled_state_locked(fence.task_id)
                if state is None:
                    raise TaskClaimFenceLost(
                        f"task {fence.task_id!r} is no longer owned by this Worker"
                    )
                if state.mutation_in_flight:
                    raise TaskSchedulingError(
                        "this Task already has an unverified in-flight mutation; it is never "
                        "re-entered or replayed"
                    )
                self._connection.execute(
                    """UPDATE task_scheduling
                    SET mutation_state=?, mutation_item_id=?, mutation_action=?, updated_at=?
                    WHERE task_id=?""",
                    (
                        TASK_MUTATION_IN_FLIGHT,
                        item_id,
                        action,
                        fence.now.isoformat(),
                        fence.task_id,
                    ),
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return True

    def publish_scheduled_item_outcome(
        self,
        fence: TaskClaimFence,
        item: PersistentTaskItem,
        result: PersistentResultRecord,
        evidence: PipelineEvidence | None,
        *,
        clear_mutation: bool,
    ) -> bool:
        """Publish one item's terminal outcome, Result and evidence atomically.

        Ownership, Task/item identity, the attempt generation and the optional
        in-flight mutation all resolve in this one transaction: a Worker that
        lost its claim writes nothing, a Result can never be re-pointed at
        another Task/item, and an earlier attempt's Result is never replaced.
        ``clear_mutation`` is only the caller's hint.  The marked attempt's own
        durable Result proves its call returned, so it ends that attempt's
        Task-wide occupancy in this same transaction while the Result keeps its
        observed certainty and known steps.  Another item's publication never
        clears the boundary, and an accepted control preserves the old
        safe-close behavior.
        """

        if not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is required")
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if not self._scheduled_claim_locked(fence):
                    self._connection.rollback()
                    return False
                self._require_scheduled_item_locked(
                    fence.task_id, item, stage=TaskItemPublication.OUTCOME
                )
                stored_row = self._connection.execute(
                    "SELECT * FROM task_items WHERE item_id=?", (item.item_id,)
                ).fetchone()
                if stored_row is None:
                    raise TaskSchedulingError(
                        "an outcome publication needs this TaskItem's durable row"
                    )
                stored_item = self._repositories.records._item(stored_row)
                # The Result and evidence are compared with the *durable* item
                # and Task pin, not only with the caller's projections: passing
                # a matching item together with a Result/evidence that describes
                # another source version or configuration never becomes this
                # attempt's verified outcome.
                if result.task_id != fence.task_id or result.item_id != item.item_id:
                    raise TaskSchedulingError(
                        "a published Result must belong to this Task and TaskItem"
                    )
                require_result_matches_item_source(stored_item, result)
                if (
                    result.source_storage_id != stored_item.storage_id
                    or result.source_path != stored_item.source_path
                ):
                    raise TaskSchedulingError(
                        "a published Result must describe this TaskItem's exact source"
                    )
                if evidence is not None and (
                    evidence.task_id != fence.task_id
                    or evidence.item_id != item.item_id
                    or evidence.source_storage_id != stored_item.storage_id
                    or evidence.source_path != stored_item.source_path
                ):
                    raise TaskSchedulingError(
                        "published evidence must belong to this TaskItem's exact source"
                    )
                task_pin_row = self._connection.execute(
                    """SELECT configuration_snapshot_id, configuration_snapshot_digest
                    FROM tasks WHERE task_id=?""",
                    (fence.task_id,),
                ).fetchone()
                if task_pin_row is None:
                    raise LookupError(f"task {fence.task_id!r} was not found")
                if evidence is not None and (
                    evidence.configuration_snapshot_id is not None
                    or evidence.configuration_snapshot_digest is not None
                ):
                    evidence_pin = (
                        evidence.configuration_snapshot_id,
                        evidence.configuration_snapshot_digest,
                    )
                    admitted_pin = (
                        task_pin_row["configuration_snapshot_id"],
                        task_pin_row["configuration_snapshot_digest"],
                    )
                    if evidence_pin != admitted_pin:
                        raise TaskSchedulingError(
                            "published evidence cannot replace this Task's admitted "
                            "configuration pin; the Result is not recorded"
                        )
                try:
                    self._repositories.records._insert_result_locked(result, allow_replace=False)
                except sqlite3.IntegrityError as error:
                    raise TaskResultConflict(
                        "this TaskItem attempt already recorded its Result; a later "
                        "publication never replaces the recorded outcome"
                    ) from error
                bound = self._repositories.records._bind_item_to_current_occurrence(item)
                self._connection.execute(
                    _TASK_ITEM_UPSERT, self._repositories.records._item_values(bound)
                )
                if evidence is not None:
                    self._repositories.records._append_evidence_locked(evidence)
                state = self._scheduled_state_locked(fence.task_id)
                clears_boundary = (
                    state is not None
                    and state.mutation_item_id == item.item_id
                    and result.effect_certainty in _KERNEL_BOUNDARY_CLEARING_CERTAINTIES
                    and not self._result_uncertain_effects_present(result.uncertain_effects)
                    and (
                        result.effect_certainty == "verified_complete"
                        or not result.completed_operations
                    )
                )
                if clears_boundary:
                    self._connection.execute(
                        """UPDATE task_scheduling
                        SET mutation_state=NULL, mutation_item_id=NULL, mutation_action=NULL,
                            updated_at=?
                        WHERE task_id=? AND mutation_item_id=?""",
                        (fence.now.isoformat(), fence.task_id, item.item_id),
                    )
                elif state is not None and state.mutation_item_id == item.item_id:
                    # The marked attempt's own Result is now durable in this
                    # same transaction, so its OrganizerExecutor call has
                    # demonstrably returned and the attempt is over.  Its
                    # exact certainty, known steps and non-replay evidence stay
                    # recorded; an independent sibling of the same Task may
                    # now enter its own mutation, while the recorded paths keep
                    # overlapping work out.  An accepted control preserves the
                    # old safe-close behavior.
                    if state.control_request is None:
                        self._connection.execute(
                            """UPDATE task_scheduling
                            SET mutation_state=NULL, mutation_item_id=NULL,
                                mutation_action=NULL, updated_at=?
                            WHERE task_id=? AND mutation_item_id=?""",
                            (fence.now.isoformat(), fence.task_id, item.item_id),
                        )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return True

    def publish_scheduled_task(self, fence: TaskClaimFence, task: PersistentTask) -> bool:
        """Publish the Task aggregate only while the claim is current.

        Only progress/outcome columns are written.  The admitted command, its
        ``execute_authorized`` fact, the admission instant, the scope, the item
        limit and the immutable configuration pin are the admission's own truth
        and can never be rewritten by a Worker publication.
        """

        if not isinstance(fence, TaskClaimFence):
            raise ValueError("Task claim fence is required")
        if not isinstance(task, PersistentTask):
            raise ValueError("PersistentTask projection is required")
        if task.task_id != fence.task_id:
            raise TaskSchedulingError("the published Task does not match the claim fence")
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if not self._scheduled_claim_locked(fence):
                    self._connection.rollback()
                    return False
                self._require_scheduled_authority_locked(task)
                self._connection.execute(
                    _TASK_SCHEDULED_PUBLICATION_UPDATE,
                    self._scheduled_publication_values(task),
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return True

    def _require_scheduled_admission_values(
        self, task: PersistentTask, state: TaskSchedulingState
    ) -> None:
        """Validate one admission before it reaches any durable write."""

        if not isinstance(task, PersistentTask) or not isinstance(state, TaskSchedulingState):
            raise ValueError("a scheduled admission needs a Task and its scheduling facts")
        if task.task_id != state.task_id:
            raise ValueError("the scheduling facts must belong to the admitted Task")
        if task.status is not PersistentTaskStatus.PENDING:
            raise ValueError("a scheduled admission commits one queued (pending) Task")
        if task.started_at is not None or task.completed_at is not None:
            raise ValueError("a never-started Task cannot already carry a start/finish instant")
        if state.queue_state is not TaskQueueState.QUEUED:
            raise ValueError("a scheduled admission commits exactly one queued Task")
        if (
            state.claim_generation != 0
            or state.claim_token is not None
            or state.claim_worker_id is not None
            or state.claimed_at is not None
            or state.claim_expires_at is not None
            or state.heartbeat_at is not None
        ):
            raise ValueError("a newly admitted Task cannot carry a Worker claim")
        if state.control_request is not None or state.mutation_state is not None:
            raise ValueError("a newly admitted Task cannot carry a control request or mutation")

    def _require_exact_scheduled_admission(
        self,
        existing: tuple[PersistentTask, TaskSchedulingState],
        task: PersistentTask,
        state: TaskSchedulingState,
    ) -> None:
        """One request identity converges only on exactly the same work context."""

        stored_task, stored_state = existing
        same_context = (
            stored_task.command == task.command
            and stored_task.execute_authorized == task.execute_authorized
            and stored_task.scope_path == task.scope_path
            and stored_task.item_limit == task.item_limit
            and stored_task.configuration_snapshot_id == task.configuration_snapshot_id
            and stored_task.configuration_snapshot_digest == task.configuration_snapshot_digest
            and stored_state.admission_trigger is state.admission_trigger
        )
        if not same_context:
            raise TaskAdmissionConflict(
                "this admission request identity already admitted a different work context; "
                "start a new request instead of reusing it"
            )

    def _scheduled_admission_locked(
        self, principal: str, request_id: str
    ) -> tuple[PersistentTask, TaskSchedulingState] | None:
        row = self._connection.execute(
            """SELECT * FROM task_scheduling
            WHERE admission_principal=? AND admission_request_id=?""",
            (principal, request_id),
        ).fetchone()
        if row is None:
            return None
        task_row = self._connection.execute(
            "SELECT * FROM tasks WHERE task_id=?", (row["task_id"],)
        ).fetchone()
        if task_row is None:
            return None
        return (self._repositories.records._task(task_row), self._scheduling_state(row))

    def _scheduled_capacity_use_locked(self) -> int:
        row = self._connection.execute(
            "SELECT COUNT(*) AS used FROM task_scheduling WHERE queue_state IN (?, ?)",
            (TaskQueueState.QUEUED.value, TaskQueueState.CLAIMED.value),
        ).fetchone()
        return int(row["used"]) if row is not None else 0

    def _scheduled_worker_locked(self, worker_id: str, now: datetime) -> ProcessingWorker:
        """The existing Worker registration/schema/staleness eligibility checks."""

        row = self._connection.execute(
            "SELECT * FROM processing_workers WHERE worker_id=?", (worker_id,)
        ).fetchone()
        if row is None or row["status"] == WorkerStatus.STOPPED.value:
            raise TaskWorkerRejected(f"worker {worker_id!r} is not registered or is stopped")
        worker = processing_worker_from_row(row)
        if worker.runtime_schema_version != SCHEMA_VERSION:
            raise TaskWorkerRejected(
                f"worker {worker_id!r} is bound to unsupported runtime schema "
                f"{worker.runtime_schema_version}; expected {SCHEMA_VERSION}"
            )
        threshold = worker_stale_threshold_seconds(worker.heartbeat_interval_seconds)
        if (now - worker.last_heartbeat_at).total_seconds() > threshold:
            raise TaskWorkerRejected(
                f"worker {worker_id!r} has a stale heartbeat; restart the resident worker"
            )
        if not worker.supported_commands:
            raise TaskWorkerRejected(f"worker {worker_id!r} registered no supported command")
        return worker

    def _claimable_scheduled_task_locked(
        self,
        worker: ProcessingWorker,
        now: datetime,
        *,
        task_id: str | None = None,
    ) -> sqlite3.Row | None:
        placeholders = ", ".join("?" for _ in worker.supported_commands)
        parameters: list[object] = [now.isoformat(), now.isoformat()]
        parameters.extend(worker.supported_commands)
        pin_predicate = ""
        if worker.configuration_snapshot_id is not None:
            pin_predicate = (
                " AND tasks.configuration_snapshot_id=? AND tasks.configuration_snapshot_digest=?"
            )
            parameters.extend(
                [worker.configuration_snapshot_id, worker.configuration_snapshot_digest]
            )
        task_predicate = ""
        if task_id is not None:
            task_predicate = " AND task_scheduling.task_id=?"
            parameters.append(task_id)
        return self._connection.execute(
            f"""SELECT task_scheduling.task_id, task_scheduling.claim_generation
            FROM task_scheduling JOIN tasks ON tasks.task_id=task_scheduling.task_id
            WHERE task_scheduling.queue_state IN (?, ?)
                AND tasks.status=?
                AND (task_scheduling.queue_eligible_at IS NULL
                     OR task_scheduling.queue_eligible_at <= ?)
                AND (task_scheduling.claim_token IS NULL
                     OR task_scheduling.claim_expires_at IS NULL
                     OR task_scheduling.claim_expires_at <= ?)
                AND task_scheduling.mutation_state IS NULL
                AND tasks.command IN ({placeholders})
                {pin_predicate}
                {task_predicate}
            ORDER BY COALESCE(task_scheduling.queue_eligible_at, task_scheduling.created_at),
                task_scheduling.created_at, task_scheduling.task_id
            LIMIT 1""",
            (
                TaskQueueState.QUEUED.value,
                TaskQueueState.CLAIMED.value,
                PersistentTaskStatus.PENDING.value,
                *parameters,
            ),
        ).fetchone()

    def _scheduled_claim_locked(self, fence: TaskClaimFence) -> bool:
        """Whether this exact Worker, token and generation still owns the claim."""

        state = self._scheduled_state_locked(fence.task_id)
        if state is None:
            return False
        return state.claim_matches(
            fence.worker_id, fence.claim_token, fence.generation
        ) and state.claim_live_at(fence.now)

    def _scheduled_state_locked(self, task_id: str) -> TaskSchedulingState | None:
        row = self._connection.execute(
            "SELECT * FROM task_scheduling WHERE task_id=?", (task_id,)
        ).fetchone()
        return self._scheduling_state(row) if row is not None else None

    def _scheduled_item_is_superseded_locked(self, task_id: str, item_id: str) -> bool:
        """Whether a newer confirmed organizing Task owns this source now.

        The previous owner's recorded outcome stays readable (and still counts
        in that Task's own aggregate), but the row itself belongs to history and
        is never re-published by the old owner.
        """

        row = self._connection.execute(
            "SELECT superseded_by_task_id FROM task_items WHERE item_id=? AND task_id=?",
            (item_id, task_id),
        ).fetchone()
        return bool(row is not None and row["superseded_by_task_id"])

    def _recorded_unknown_boundary_is_finished_locked(
        self,
        task_id: str,
        state: TaskSchedulingState,
        queue_state: TaskQueueState,
    ) -> bool:
        """Whether an in-flight marker is already a recorded, finished outcome.

        Slice 47 capacity rule, amended by Slice 48 RO-2: one Task holds at most
        one execution slot, and a finished pass gives it back even when one
        recorded Result's effect is unknown — or when the marked attempt ended
        technically and never published a Result at all.  The boundary is only
        closed when the marker names one of this Task's items whose attempt is
        no longer queued/processing and no durable sibling is queued/processing
        either.  Only the current claim owner reaches this check, and only after
        its own pass returned, so the marker's attempt has demonstrably ended;
        a stale marker left by another process can never pass the claim fence
        that guards this transaction.  A processing sibling — genuine machine
        work — still keeps the slot exactly as before; closing the current
        handling state never rewrites any Result, its unknown effects or its
        completed steps, and never manufactures a missing Result.
        """

        item_id = state.mutation_item_id
        if item_id is None:
            return False
        row = self._connection.execute(
            "SELECT status FROM task_items WHERE item_id=? AND task_id=?",
            (item_id, task_id),
        ).fetchone()
        if row is None or row["status"] in _KERNEL_MACHINE_ITEM_STATUSES:
            return False
        return not self._machine_items_count_locked(task_id, (), queue_state)

    def _require_no_machine_items_locked(
        self,
        task_id: str,
        items: tuple[PersistentTaskItem, ...],
        queue_state: TaskQueueState,
    ) -> None:
        """Whether every durable sibling agrees that no machine work remains.

        The caller's item tuple is only an overlay of the rows it intends to
        change.  Rows outside that tuple still hold real queued or processing
        work and keep the Task's slot; trusting ``total_items``/``completed_items``
        or the passed subset would release a mixed batch early.  Rows are read
        inside the same release transaction, so the decision cannot be based on
        a stale in-memory projection.
        """

        remaining = self._machine_items_count_locked(task_id, items, queue_state)
        if remaining:
            raise TaskMachineWorkRemaining(
                "this Task still has queued or processing machine work in "
                f"{remaining} item(s); its slot is kept until every item is human-waiting, "
                "safely paused or settled"
            )

    def _machine_items_count_locked(
        self,
        task_id: str,
        items: tuple[PersistentTaskItem, ...],
        queue_state: TaskQueueState,
    ) -> int:
        rows = self._connection.execute(
            "SELECT item_id, status, stage FROM task_items WHERE task_id=?", (task_id,)
        ).fetchall()
        states = {row["item_id"]: (row["status"], row["stage"]) for row in rows}
        states.update((item.item_id, (item.status.value, item.stage)) for item in items)
        # Saving a Files decision does not admit another analysis pass.
        waits_for_analysis_request = (
            queue_state is TaskQueueState.WAITING_HUMAN
            and self._connection.execute(
                "SELECT 1 FROM media_discoveries WHERE organize_task_id=?", (task_id,)
            ).fetchone()
            is not None
        )
        return sum(
            status in _KERNEL_MACHINE_ITEM_STATUSES
            and not (
                waits_for_analysis_request
                and status == TaskItemStatus.PENDING.value
                and stage.endswith("_resolved")
            )
            for status, stage in states.values()
        )

    def _stored_uncertain_effects(self, value: object) -> bool:
        """Whether one persisted ``uncertain_effects`` document names any effect."""

        if value is None or value == "":
            return False
        try:
            decoded = json.loads(str(value))
        except (TypeError, ValueError):
            return True
        return not isinstance(decoded, list) or bool(decoded)

    def _scheduled_item_effect_history_is_replay_safe_locked(self, item_id: str) -> bool:
        """Whether every recorded Result of this item proves a zero effect.

        Only ``none`` with an empty uncertain-effect list is proof that nothing
        happened.  Unknown/attempted-unverified certainty, a non-empty uncertain
        list or an undecodable document all keep the item non-replayable.
        """

        rows = self._connection.execute(
            """SELECT status, effect_certainty, uncertain_effects, completed_operations
            FROM task_results WHERE item_id=?""",
            (item_id,),
        ).fetchall()
        for row in rows:
            if row["effect_certainty"] != "none":
                return False
            if row["status"] in {"success", "partial"}:
                return False
            if self._stored_uncertain_effects(row["uncertain_effects"]):
                return False
            if not self._stored_effect_list_is_empty(row["completed_operations"]):
                return False
        return True

    @staticmethod
    def _stored_effect_list_is_empty(value: object) -> bool:
        """Whether one persisted operation list is the empty JSON/document list."""

        if value is None or value == "":
            return True
        try:
            decoded = json.loads(str(value))
        except (TypeError, ValueError):
            return False
        return isinstance(decoded, list) and not decoded

    @staticmethod
    def _result_uncertain_effects_present(value: object) -> bool:
        """Whether one in-memory Result document names an uncertain effect."""

        if not value:
            return False
        if isinstance(value, str):
            try:
                decoded = json.loads(value)
            except (TypeError, ValueError):
                return True
            return not isinstance(decoded, list) or bool(decoded)
        try:
            return bool(tuple(value))
        except TypeError:
            return True

    def _require_scheduled_item_locked(
        self, task_id: str, item: PersistentTaskItem, *, stage: TaskItemPublication
    ) -> None:
        """One TaskItem row belongs to exactly one Task, source, attempt and history.

        ``stage`` names which publication is being attempted, because the three
        legitimate ones have different rules: a *start* must advance exactly one
        attempt from a state whose recorded history proves it is safe to
        continue, *progress* must stay inside the current attempt, and an
        *outcome* must match the current processing attempt.  A successful or
        ignored item is never started again, a recorded non-empty/unknown effect
        is never replaid, and a recorded outcome cannot be rewritten back into a
        machine state.  These checks run inside the write transaction, not only
        in the application service, so a direct repository call cannot bypass
        them.
        """

        if item.task_id != task_id:
            raise TaskSchedulingError("a TaskItem publication must belong to the claimed Task")
        row = self._connection.execute(
            "SELECT * FROM task_items WHERE item_id=?", (item.item_id,)
        ).fetchone()
        stored = None
        if row is not None:
            if row["task_id"] != item.task_id:
                raise TaskSchedulingError("this TaskItem identity is bound to another Task")
            if row["storage_id"] != item.storage_id or row["source_path"] != item.source_path:
                raise TaskSchedulingError(
                    "this TaskItem identity is bound to a different source; a publication "
                    "cannot re-point it"
                )
            if row["superseded_by_task_id"]:
                # Slice 47 AC-23: the source was handed off to a newer
                # explicitly confirmed organizing Task.  The previous owner can
                # neither start a further step nor publish another outcome for
                # it; its recorded Result and evidence stay untouched.
                raise TaskSchedulingError(
                    "this TaskItem's source was handed off to a newer confirmed "
                    "organizing Task; the previous owner cannot start it or publish it"
                )
            stored = self._repositories.records._item(row)
            # Every start/progress/outcome is compared with the durable row, not
            # just with the caller's projection: a caller that swaps the item
            # object (or calls the repository directly) still cannot replace a
            # known source occurrence/fingerprint, ResourceLibrary/Storage
            # binding or first observation with another version.
            require_preserved_item_source(stored, item)
            stored_attempts: int | None = stored.attempts
        else:
            stored_attempts = None
        expected = (
            (1 if stored_attempts is None else stored_attempts + 1)
            if stage is TaskItemPublication.START
            else stored_attempts
        )
        if expected is None or item.attempts != expected:
            raise TaskSchedulingError(
                "a TaskItem publication must match the current attempt; this frame is stale"
            )
        if stage is TaskItemPublication.START:
            if stored is not None:
                if stored.status not in _KERNEL_RESUMABLE_ITEM_STATUSES:
                    raise TaskSchedulingError(
                        "this TaskItem already recorded an outcome that is not a supported "
                        "remaining-analysis continuation; it is not started again"
                    )
                if (
                    stored.stage == TECHNICAL_STOP_STAGE
                    or not self._scheduled_item_effect_history_is_replay_safe_locked(item.item_id)
                ):
                    raise TaskSchedulingError(
                        "this TaskItem recorded a non-empty or unverified effect; it is never "
                        "started again"
                    )
            state = self._scheduled_state_locked(task_id)
            if state is not None and state.mutation_item_id == item.item_id:
                raise TaskSchedulingError(
                    "this TaskItem has an unverified in-flight mutation; it is never started again"
                )
            return
        if stored is None:
            raise TaskSchedulingError("a progress/outcome publication needs an existing TaskItem")
        if stage is TaskItemPublication.OUTCOME and stored.status is not TaskItemStatus.PROCESSING:
            raise TaskSchedulingError("only a processing TaskItem can publish its attempt outcome")
        recorded = self._connection.execute(
            "SELECT 1 FROM task_results WHERE item_id=? AND result_id=?",
            (item.item_id, f"{item.item_id}:{item.attempts}"),
        ).fetchone()
        if recorded is not None or stored.status in SETTLED_ITEM_STATUSES:
            expected_item = replace(stored, updated_at=item.updated_at)
            if replace(item, lock_owner_token=None) != expected_item:
                raise TaskSchedulingError(
                    "a TaskItem with a recorded outcome cannot be rewritten by a later publication"
                )

    def _require_scheduled_authority_locked(self, task: PersistentTask) -> None:
        """Refuse any publication that would rewrite the admitted identity."""

        row = self._connection.execute(
            """SELECT command, execute_authorized, created_at, scope_path, item_limit,
                configuration_snapshot_id, configuration_snapshot_digest
            FROM tasks WHERE task_id=?""",
            (task.task_id,),
        ).fetchone()
        if row is None:
            raise LookupError(f"task {task.task_id!r} was not found")
        if (
            row["command"] != task.command
            or bool(row["execute_authorized"]) != task.execute_authorized
            or datetime.fromisoformat(row["created_at"]) != task.created_at
            or row["scope_path"] != task.scope_path
            or row["item_limit"] != task.item_limit
            or row["configuration_snapshot_id"] != task.configuration_snapshot_id
            or row["configuration_snapshot_digest"] != task.configuration_snapshot_digest
        ):
            raise TaskSchedulingError(
                "a scheduling publication cannot change the admitted command, authority, "
                "scope, limit or configuration pin"
            )

    @staticmethod
    def _scheduled_publication_values(task: PersistentTask) -> tuple[object, ...]:
        return (
            task.status.value,
            task.updated_at.isoformat(),
            task.started_at.isoformat() if task.started_at else None,
            task.completed_at.isoformat() if task.completed_at else None,
            task.total_items,
            task.completed_items,
            task.failed_items,
            task.error,
            task.task_id,
        )

    @staticmethod
    def _scheduled_instant(value: object) -> datetime | None:
        return datetime.fromisoformat(str(value)) if value else None

    @classmethod
    def _scheduling_state(cls, row: sqlite3.Row) -> TaskSchedulingState:
        return TaskSchedulingState(
            task_id=row["task_id"],
            queue_state=TaskQueueState(row["queue_state"]),
            machine_stage=(
                TaskMachineStage(row["machine_stage"]) if row["machine_stage"] else None
            ),
            queue_eligible_at=cls._scheduled_instant(row["queue_eligible_at"]),
            admission_trigger=TaskTrigger(row["admission_trigger"]),
            admission_principal=row["admission_principal"],
            admission_request_id=row["admission_request_id"],
            claim_generation=int(row["claim_generation"]),
            claim_token=row["claim_token"],
            claim_worker_id=row["claim_worker_id"],
            claimed_at=cls._scheduled_instant(row["claimed_at"]),
            claim_expires_at=cls._scheduled_instant(row["claim_expires_at"]),
            heartbeat_at=cls._scheduled_instant(row["heartbeat_at"]),
            control_revision=int(row["control_revision"]),
            control_request=(
                TaskControl(row["control_request"]) if row["control_request"] else None
            ),
            control_requested_at=cls._scheduled_instant(row["control_requested_at"]),
            control_acknowledged_at=cls._scheduled_instant(row["control_acknowledged_at"]),
            mutation_state=row["mutation_state"],
            mutation_item_id=row["mutation_item_id"],
            mutation_action=row["mutation_action"],
            continuation_actor=(
                row["continuation_actor"] if "continuation_actor" in row.keys() else None
            ),
            created_at=datetime.fromisoformat(row["created_at"]),
            updated_at=datetime.fromisoformat(row["updated_at"]),
        )

    @staticmethod
    def _scheduling_values(state: TaskSchedulingState) -> tuple[object, ...]:
        """The exact ``TASK_SCHEDULING_COLUMNS`` order of one scheduling row."""

        return (
            state.task_id,
            state.queue_state.value,
            state.machine_stage.value if state.machine_stage else None,
            state.queue_eligible_at.isoformat() if state.queue_eligible_at else None,
            state.admission_trigger.value,
            state.admission_principal,
            state.admission_request_id,
            state.claim_generation,
            state.claim_token,
            state.claim_worker_id,
            state.claimed_at.isoformat() if state.claimed_at else None,
            state.claim_expires_at.isoformat() if state.claim_expires_at else None,
            state.heartbeat_at.isoformat() if state.heartbeat_at else None,
            state.control_revision,
            state.control_request.value if state.control_request else None,
            state.control_requested_at.isoformat() if state.control_requested_at else None,
            state.control_acknowledged_at.isoformat() if state.control_acknowledged_at else None,
            state.mutation_state,
            state.mutation_item_id,
            state.mutation_action,
            state.created_at.isoformat(),
            state.updated_at.isoformat(),
            state.continuation_actor,
        )

    def _reject_scheduling_managed_task(self, task_id: str, operation: str) -> None:
        """Refuse an unfenced legacy publication of a kernel-managed Task."""

        row = self._connection.execute(
            "SELECT 1 FROM task_scheduling WHERE task_id=?", (task_id,)
        ).fetchone()
        if row is not None:
            raise TaskSchedulingBypass(
                f"{operation} cannot publish Task {task_id!r}: the Task scheduling kernel "
                "requires its claim-fenced publication"
            )
