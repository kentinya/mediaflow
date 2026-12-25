from __future__ import annotations

import json
import secrets
import sqlite3
import threading
from collections.abc import Callable, Iterable
from dataclasses import replace
from datetime import datetime
from pathlib import Path

from mediaflow.domain.manual_ignore import (
    ManualIgnoreCandidate,
    ManualIgnoreDecision,
    ManualReviewKind,
)
from mediaflow.domain.manual_recovery import (
    ManualRecoveryPreparation,
    ManualRecoveryPreparationStatus,
)
from mediaflow.domain.manual_safety import (
    redact_evidence_text,
)
from mediaflow.domain.media_discovery import (
    PRIMARY_LIMIT_TASK_ERROR,
    DiscoveryStatus,
    discovery_completed_without_primary_sources,
    discovery_material_refusal,
    discovery_primary_limit_stopped,
)
from mediaflow.domain.media_evidence import (
    PipelineEvidence,
    evidence_from_document,
    redact_pipeline_evidence,
)
from mediaflow.domain.operations_run import (
    OperationsRunStatus,
)
from mediaflow.domain.processing_checkpoint import (
    CheckpointAudit,
    CheckpointBlocker,
    ProcessingCheckpointContext,
)
from mediaflow.domain.recovery import (
    RecoveryAdmissionError,
    RecoveryAdmissionReason,
    RecoveryRequest,
    RecoveryRequestStatus,
)
from mediaflow.domain.task_persistence import (
    MANUAL_ORGANIZE_TASK_COMMAND,
    SETTLED_ITEM_STATUSES,
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    RunDisplayContext,
    TaskItemStatus,
    redact_persistent_result,
    task_work_status,
)
from mediaflow.domain.task_retry import TaskRetryBatchRequest, TaskRetryRequestDecision
from mediaflow.domain.task_scheduling import (
    TaskQueueState,
    TaskSchedulingError,
)
from mediaflow.infrastructure.sqlite_applicability import (
    assert_supported_database,
    evaluate_database_applicability,
    read_database_markers_from_connection,
)
from mediaflow.infrastructure.sqlite_automation_schedule import SQLiteAutomationScheduleMixin
from mediaflow.infrastructure.sqlite_configuration_schema import CONFIGURATION_SCHEMA_VERSION
from mediaflow.infrastructure.sqlite_discovery import SQLiteDiscoveryMixin
from mediaflow.infrastructure.sqlite_identity import SQLiteIdentityMixin
from mediaflow.infrastructure.sqlite_manual_execution import (
    SQLiteManualExecutionMixin,
    _canonical_json,
)
from mediaflow.infrastructure.sqlite_manual_plans import SQLiteManualPlanMixin
from mediaflow.infrastructure.sqlite_notification_deliveries import SQLiteNotificationDeliveryMixin
from mediaflow.infrastructure.sqlite_operational_logs import SQLiteOperationalLogRepository
from mediaflow.infrastructure.sqlite_operations_reads import SQLiteOperationsReadRepository
from mediaflow.infrastructure.sqlite_resident_services import SQLiteResidentServiceRepository
from mediaflow.infrastructure.sqlite_run_queries import (
    command_family_pattern,
    files_decision_awaiting_analysis_sql,
    run_search_identity,
    verified_recovery_follow_up_sql,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    initialize_runtime_schema,
)
from mediaflow.infrastructure.sqlite_source_ownership import SQLiteSourceOwnershipMixin
from mediaflow.infrastructure.sqlite_task_queue import (
    _SETTLED_ITEM_STATUS_VALUES,
    SQLiteTaskQueueMixin,
)
from mediaflow.infrastructure.sqlite_task_reviews import SQLiteTaskReviewMixin
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_ITEM_UPSERT,
    _TASK_SCHEDULED_PUBLICATION_UPDATE,
)

_ATTENTION_TASK_ITEM_STATUSES = (
    TaskItemStatus.WAITING_CONFIRM.value,
    TaskItemStatus.WAITING_RECOGNITION.value,
    TaskItemStatus.WAITING_METADATA.value,
    TaskItemStatus.WAITING_METADATA_CORRECTION.value,
    TaskItemStatus.WAITING_CLASSIFICATION.value,
    TaskItemStatus.FAILED.value,
    TaskItemStatus.PARTIAL.value,
    TaskItemStatus.CANCELLED.value,
)


def _json_text_list(value: object) -> tuple[str, ...]:
    """Decode one persisted bounded string list, tolerating legacy/NULL rows."""

    if value is None:
        return ()
    try:
        parsed = json.loads(value) if isinstance(value, str) else value
    except (TypeError, ValueError):
        return ()
    if not isinstance(parsed, list):
        return ()
    return tuple(item for item in parsed if isinstance(item, str))


def _bounded_scan_error_count(raw: object) -> int | None:
    """The bounded count of scan-level errors kept outside primary items.

    A malformed or legacy JSON value yields ``None`` (unknown), never a
    fabricated zero that would read as "no errors".
    """

    if not isinstance(raw, str) or not raw.strip():
        return 0
    try:
        value = json.loads(raw)
    except (ValueError, TypeError):
        return None
    if isinstance(value, (list, tuple)):
        return len(value)
    return None


def _bounded_int_mapping(raw: object) -> dict[str, int]:
    """A small bounded ``{name: count}`` mapping from persisted scan progress."""

    if not isinstance(raw, str) or not raw.strip():
        return {}
    try:
        value = json.loads(raw)
    except (ValueError, TypeError):
        return {}
    if not isinstance(value, dict):
        return {}
    bounded: dict[str, int] = {}
    for key, number in list(value.items())[:16]:
        if isinstance(key, str) and isinstance(number, int) and not isinstance(number, bool):
            if 0 <= number <= 10**9 and len(key) <= 64:
                bounded[key] = number
    return bounded


_JOB_RUN_STATUS_MAP = {
    "pending": OperationsRunStatus.PENDING,
    "running": OperationsRunStatus.RUNNING,
    "completed": OperationsRunStatus.COMPLETED,
    "failed": OperationsRunStatus.FAILED,
    "cancelled": OperationsRunStatus.CANCELLED,
}

_TASK_RUN_STATUS_MAP = {
    "pending": OperationsRunStatus.PENDING,
    "running": OperationsRunStatus.RUNNING,
    "completed": OperationsRunStatus.COMPLETED,
    "failed": OperationsRunStatus.FAILED,
    "cancelled": OperationsRunStatus.CANCELLED,
}

_RUN_TERMINAL_STATUSES = frozenset(
    {
        OperationsRunStatus.COMPLETED,
        OperationsRunStatus.FAILED,
        OperationsRunStatus.CANCELLED,
    }
)


class SQLiteTaskRepository(
    SQLiteNotificationDeliveryMixin,
    SQLiteTaskReviewMixin,
    SQLiteAutomationScheduleMixin,
    SQLiteManualPlanMixin,
    SQLiteManualExecutionMixin,
    SQLiteDiscoveryMixin,
    SQLiteSourceOwnershipMixin,
    SQLiteTaskQueueMixin,
    SQLiteIdentityMixin,
):
    """Durable task/result/lock adapter sharing the configured runtime SQLite database."""

    def __init__(self, database_path: str | Path, *, read_only: bool = False) -> None:
        self._path = Path(database_path)
        self._database_markers = assert_supported_database(
            self._path,
            current_runtime_version=SCHEMA_VERSION,
            current_configuration_version=CONFIGURATION_SCHEMA_VERSION,
        )
        if read_only:
            self._connection = sqlite3.connect(
                self._path.resolve().as_uri() + "?mode=ro",
                uri=True,
                check_same_thread=False,
            )
        else:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            self._connection = sqlite3.connect(str(self._path), check_same_thread=False)
        self._connection.row_factory = sqlite3.Row
        # The run-inventory document builds its searchable text through this
        # deterministic scalar function, so every connection that can answer
        # a run query publishes exactly the same searchable evidence rules.
        self._connection.create_function(
            "mf_run_search_text", 1, run_search_identity, deterministic=True
        )
        self._lock = threading.RLock()
        self._operations_reads = SQLiteOperationsReadRepository(
            self._connection,
            self._lock,
            item_from_row=self._item,
            result_from_row=self._result,
            evidence_from_row=self._evidence,
        )
        # Keep the runtime repository's existing read interface while the projection
        # owns its queries and uses the runtime connection and lock.
        reads = self._operations_reads
        self.list_operations_runs = reads.list_operations_runs
        self.operations_runs_window = reads.operations_runs_window
        self.operations_runs_page = reads.operations_runs_page
        self.operations_run = reads.operations_run
        self.operations_run_summary = reads.operations_run_summary
        self.automation_run_metrics = reads.automation_run_metrics
        self.automation_latest_admitted_runs = reads.automation_latest_admitted_runs
        self.automation_linked_handling = reads.automation_linked_handling
        self.automation_record_failure_evidence = reads.automation_record_failure_evidence
        self.resolve_operations_run_link = reads.resolve_operations_run_link
        self.is_task_center_run = reads.is_task_center_run
        self.operations_run_with_progress = reads.operations_run_with_progress
        self.operations_run_items_window = reads.operations_run_items_window
        self.operations_run_problem_items_window = reads.operations_run_problem_items_window
        self.operations_problem_files_window = reads.operations_problem_files_window
        self.has_current_four_type_problem = reads.has_current_four_type_problem
        self.has_persisted_recovery_lineage = reads.has_persisted_recovery_lineage
        self.has_resolved_four_type_decision = reads.has_resolved_four_type_decision
        self.has_verified_recovery_follow_up = reads.has_verified_recovery_follow_up
        self.operations_run_records_window = reads.operations_run_records_window

        self._operational_logs = logs = SQLiteOperationalLogRepository(self._connection, self._lock)
        self.append_operational_log = logs.append_operational_log
        self.list_operational_logs = logs.list_operational_logs
        self.list_operational_logs_for_plan = logs.list_operational_logs_for_plan
        self.prune_operational_logs = logs.prune_operational_logs

        self._resident_services = services = SQLiteResidentServiceRepository(
            self._connection, self._lock
        )
        self.register_worker = services.register_worker
        self.heartbeat_worker = services.heartbeat_worker
        self.stop_worker = services.stop_worker
        self.get_worker = services.get_worker
        self.list_workers = services.list_workers
        self.register_resident_service = services.register_resident_service
        self.heartbeat_resident_service = services.heartbeat_resident_service
        self.stop_resident_service = services.stop_resident_service
        self.get_resident_service = services.get_resident_service
        self.list_resident_services = services.list_resident_services
        self.set_resident_service_wait_state = services.set_resident_service_wait_state
        self.get_resident_service_wait_state = services.get_resident_service_wait_state
        self.record_resident_settings_adoption = services.record_resident_settings_adoption
        self.list_resident_settings_adoption = services.list_resident_settings_adoption

        # Post-commit observers for one Task's terminal persistence boundary.
        # They publish the already-supported Webhook events from the settled
        # Task fact; they never write the media result, so a notification fault
        # cannot change what happened or make it replayable.
        self._task_terminal_observers: list[Callable[[object], None]] = []
        if not read_only:
            self._initialize()

    def add_task_terminal_observer(self, observer: Callable[[object], None]) -> None:
        """Register one post-commit observer of a settled organizing Task."""

        if not callable(observer):
            raise ValueError("a Task terminal observer must be callable")
        self._task_terminal_observers.append(observer)

    @property
    def schema_version(self) -> int:
        with self._lock:
            row = self._connection.execute(
                "SELECT version FROM schema_version WHERE component = 'runtime'"
            ).fetchone()
        if row is None:
            raise ValueError("runtime database schema marker is unavailable")
        return int(row["version"])

    def close(self) -> None:
        with self._lock:
            self._connection.close()

    def __enter__(self) -> SQLiteTaskRepository:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def create_task(
        self,
        task: PersistentTask,
        *,
        display: RunDisplayContext | None = None,
    ) -> None:
        """Atomically create the Task row and its optional display evidence.

        When the admitting producer supplies bounded display evidence, the
        ``operations_run_display`` row commits in the same transaction, so a
        newly admitted run can never exist without the business identity its
        operator just chose — and a failed insert can never leave one without
        the other.
        """

        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO tasks (task_id, command, status, execute_authorized, created_at,
                    updated_at, started_at, completed_at, total_items, completed_items,
                    failed_items, error, scope_path, item_limit, configuration_snapshot_id,
                    configuration_snapshot_digest)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                self._task_values(task),
            )
            if display is not None:
                self._insert_run_display_locked(task.task_id, display, task.created_at)

    def update_task(self, task: PersistentTask) -> None:
        with self._lock, self._connection:
            self._reject_scheduling_managed_task(task.task_id, "the generic Task update")
            cursor = self._connection.execute(
                """
                UPDATE tasks SET command=?, status=?, execute_authorized=?, created_at=?,
                    updated_at=?, started_at=?, completed_at=?, total_items=?, completed_items=?,
                    failed_items=?, error=?, scope_path=?, item_limit=?,
                    configuration_snapshot_id=?, configuration_snapshot_digest=?
                    WHERE task_id=?
                """,
                (*self._task_values(task)[1:], task.task_id),
            )
            if cursor.rowcount != 1:
                raise LookupError(f"task {task.task_id!r} is not configured")

    def cancel_task_if_current(
        self,
        task_id: str,
        *,
        updated_at: datetime,
        expected_version: str | None = None,
    ) -> PersistentTask | None:
        """Atomically accept one cooperative Task cancellation.

        The Task and its non-terminal items become cancelled in one transaction.
        A source lock held for an item that is being processed right now is
        deliberately preserved: the handler that owns that item releases the
        confinement lock at its own supported boundary, so this transition never
        releases confinement for work that may still be in flight.  A later
        completion cannot resurrect the durable cancellation because
        :meth:`PersistentTaskCoordinator.finish` keeps the cancelled outcome.
        """

        statement = (
            "UPDATE tasks SET status=?, updated_at=?, completed_at=?, error=? "
            "WHERE task_id=? AND status IN (?, ?)"
        )
        parameters: list[object] = [
            PersistentTaskStatus.CANCELLED.value,
            updated_at.isoformat(),
            updated_at.isoformat(),
            "task cancelled",
            task_id,
            PersistentTaskStatus.PENDING.value,
            PersistentTaskStatus.RUNNING.value,
        ]
        if expected_version is not None:
            statement += " AND updated_at=?"
            parameters.append(expected_version)
        cancellable_items = (
            TaskItemStatus.PENDING.value,
            TaskItemStatus.PROCESSING.value,
        )
        with self._lock, self._connection:
            self._reject_scheduling_managed_task(task_id, "the version-checked cancellation")
            cursor = self._connection.execute(statement, tuple(parameters))
            if cursor.rowcount != 1:
                return None
            in_flight: set[tuple[str, str]] = set()
            for row in self._connection.execute(
                "SELECT * FROM task_items WHERE task_id=?", (task_id,)
            ).fetchall():
                if row["status"] == TaskItemStatus.PROCESSING.value:
                    normalized = self._bounded_lock_path(row["source_path"])
                    if normalized is not None:
                        in_flight.add((row["storage_id"], normalized))
                if row["status"] in cancellable_items:
                    self._connection.execute(
                        "UPDATE task_items SET status=?, stage=?, updated_at=?, error=? "
                        "WHERE item_id=?",
                        (
                            TaskItemStatus.CANCELLED.value,
                            "cancelled",
                            updated_at.isoformat(),
                            "task cancelled",
                            row["item_id"],
                        ),
                    )
            for lock in self._connection.execute(
                "SELECT storage_id, path FROM file_locks WHERE task_id=?", (task_id,)
            ).fetchall():
                if (lock["storage_id"], lock["path"]) in in_flight:
                    # The item is being processed right now; its handler releases
                    # the lock when it reports the item outcome.
                    continue
                self._connection.execute(
                    "DELETE FROM file_locks WHERE storage_id=? AND path=? AND task_id=?",
                    (lock["storage_id"], lock["path"], task_id),
                )
            row = self._connection.execute(
                "SELECT * FROM tasks WHERE task_id=?", (task_id,)
            ).fetchone()
        return self._task(row) if row is not None else None

    def get_task(self, task_id: str) -> PersistentTask | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM tasks WHERE task_id = ?", (task_id,)
            ).fetchone()
        return self._task(row) if row else None

    def list_tasks(
        self,
        *,
        limit: int | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
        status: str | None = None,
        command: str | None = None,
    ) -> tuple[PersistentTask, ...]:
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        query = "SELECT * FROM tasks"
        parameters: tuple[object, ...] = ()
        clauses: list[str] = []
        if status is not None:
            clauses.append("status = ?")
            parameters += (status,)
        if command is not None:
            # A Task command is either a base work kind or a derived
            # ``<kind>:<source identity>`` continuation, so a submitted command
            # filter selects that exact command and its own family.
            clauses.append("(command = ? OR command LIKE ? ESCAPE '\\')")
            parameters += (command, command_family_pattern(command))
        reverse = before is not None
        if after is not None:
            timestamp = after[0].isoformat()
            clauses.append("(created_at < ? OR (created_at = ? AND task_id < ?))")
            parameters += (timestamp, timestamp, after[1])
        elif before is not None:
            timestamp = before[0].isoformat()
            clauses.append("(created_at > ? OR (created_at = ? AND task_id > ?))")
            parameters += (timestamp, timestamp, before[1])
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += (
            " ORDER BY created_at ASC, task_id ASC"
            if reverse
            else " ORDER BY created_at DESC, task_id DESC"
        )
        if limit is not None:
            query += " LIMIT ?"
            parameters += (limit,)
        with self._lock:
            rows = self._connection.execute(query, parameters).fetchall()
        values = tuple(self._task(row) for row in rows)
        return tuple(reversed(values)) if reverse else values

    def _insert_run_display_locked(
        self, task_id: str, display: RunDisplayContext, created_at: datetime
    ) -> None:
        """Persist one run's bounded display evidence inside an open transaction.

        Callers already hold the write transaction that admitted the Task, so the
        display row and the work it describes commit (or fail) together.
        """

        self._connection.execute(
            "INSERT OR REPLACE INTO operations_run_display "
            "(task_id, source_scope, target_scope, search_text, created_at, "
            "origin_definition_id, origin_definition_name, origin_kind) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                task_id,
                display.source_scope,
                display.target_scope,
                display.search_text,
                created_at.isoformat(),
                display.origin_definition_id,
                display.origin_definition_name,
                display.origin_kind,
            ),
        )

    def get_run_display_context(self, task_id: str) -> RunDisplayContext | None:
        """The bounded display/origin evidence recorded with one admission.

        Read-only: a missing row stays explicitly absent instead of being
        backfilled or guessed from today's Active configuration.
        """

        with self._lock:
            row = self._connection.execute(
                "SELECT source_scope, target_scope, origin_definition_id, "
                "origin_definition_name, origin_kind FROM operations_run_display "
                "WHERE task_id=?",
                (task_id,),
            ).fetchone()
        if row is None:
            return None
        return RunDisplayContext(
            source_scope=row["source_scope"],
            target_scope=row["target_scope"],
            origin_definition_id=row["origin_definition_id"],
            origin_definition_name=row["origin_definition_name"],
            origin_kind=row["origin_kind"],
        )

    def upsert_item(self, item: PersistentTaskItem) -> None:
        with self._lock, self._connection:
            self._reject_scheduling_managed_task(item.task_id, "a generic TaskItem upsert")
            item = self._bind_item_to_current_occurrence(item)
            self._connection.execute(
                _TASK_ITEM_UPSERT,
                self._item_values(item),
            )

    def get_item(self, item_id: str) -> PersistentTaskItem | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM task_items WHERE item_id = ?", (item_id,)
            ).fetchone()
        return self._item(row) if row else None

    def list_items(
        self,
        task_id: str,
        *,
        limit: int | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
        statuses: tuple[str, ...] | None = None,
    ) -> tuple[PersistentTaskItem, ...]:
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        query = "SELECT * FROM task_items WHERE task_id = ?"
        parameters: tuple[object, ...] = (task_id,)
        if statuses is not None:
            if not statuses or any(not isinstance(value, str) or not value for value in statuses):
                raise ValueError("task item status filter must be non-empty")
            # A server-side filter over the exact raw statuses the caller's
            # submitted disposition expands to; the page and its filtered
            # count always run against the same predicate.
            query += f" AND status IN ({', '.join('?' for _ in statuses)})"
            parameters += tuple(statuses)
        reverse = before is not None
        if after is not None:
            timestamp = after[0].isoformat()
            query += " AND (created_at > ? OR (created_at = ? AND item_id > ?))"
            parameters += (timestamp, timestamp, after[1])
        elif before is not None:
            timestamp = before[0].isoformat()
            query += " AND (created_at < ? OR (created_at = ? AND item_id < ?))"
            parameters += (timestamp, timestamp, before[1])
        query += (
            " ORDER BY created_at DESC, item_id DESC"
            if reverse
            else " ORDER BY created_at, item_id"
        )
        if limit is not None:
            query += " LIMIT ?"
            parameters += (limit,)
        with self._lock:
            rows = self._connection.execute(query, parameters).fetchall()
        values = tuple(self._item(row) for row in rows)
        return tuple(reversed(values)) if reverse else values

    def list_task_item_status_counts(self, task_ids: Iterable[str]) -> dict[str, dict[str, int]]:
        """Return bounded status/outcome counts for an occurrence page in bulk."""

        values = tuple(dict.fromkeys(task_ids))
        if len(values) > 1000:
            raise ValueError("Task status count page is too large")
        if any(not isinstance(value, str) or not value.strip() for value in values):
            raise ValueError("Task ID is required")
        result = {task_id: {} for task_id in values}
        if not values:
            return result
        placeholders = ", ".join("?" for _ in values)
        with self._lock:
            rows = self._connection.execute(
                f"""SELECT task_id, status, COUNT(*) AS value_count
                FROM task_items WHERE task_id IN ({placeholders})
                GROUP BY task_id, status""",
                values,
            ).fetchall()
            outcome_rows = self._connection.execute(
                f"""WITH latest AS (
                    SELECT item_id, operation, retry_category,
                           ROW_NUMBER() OVER (
                               PARTITION BY item_id ORDER BY created_at DESC, result_id DESC
                           ) AS row_number
                    FROM task_results WHERE task_id IN ({placeholders})
                )
                SELECT i.task_id,
                       SUM(CASE WHEN r.operation='NOOP' THEN 1 ELSE 0 END) AS unchanged_count,
                       SUM(CASE WHEN r.retry_category='unstable_source' THEN 1 ELSE 0 END)
                           AS unstable_count
                FROM task_items i JOIN latest r ON r.item_id=i.item_id
                WHERE i.task_id IN ({placeholders}) AND r.row_number=1
                GROUP BY i.task_id""",
                (*values, *values),
            ).fetchall()
        for row in rows:
            result[row["task_id"]][row["status"]] = int(row["value_count"])
        for row in outcome_rows:
            result[row["task_id"]]["unchanged"] = int(row["unchanged_count"] or 0)
            result[row["task_id"]]["__unstable_source"] = int(row["unstable_count"] or 0)
        return result

    def list_task_items_needing_attention(
        self,
        task_ids: Iterable[str],
        *,
        limit: int = 33,
    ) -> dict[str, tuple[PersistentTaskItem, ...]]:
        """Read a hard-bounded attention window per Task without page N+1 queries."""

        values = tuple(dict.fromkeys(task_ids))
        if len(values) > 1000:
            raise ValueError("Task attention page is too large")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("Task attention limit must be between 1 and 100")
        result = {task_id: () for task_id in values}
        if not values:
            return result
        task_placeholders = ", ".join("?" for _ in values)
        status_placeholders = ", ".join("?" for _ in _ATTENTION_TASK_ITEM_STATUSES)
        query = f"""SELECT * FROM (
            SELECT i.*, ROW_NUMBER() OVER (
                PARTITION BY task_id ORDER BY updated_at DESC, item_id DESC
            ) AS row_number
            FROM task_items i
            WHERE task_id IN ({task_placeholders})
              AND status IN ({status_placeholders})
        ) WHERE row_number <= ? ORDER BY task_id, updated_at DESC, item_id DESC"""
        with self._lock:
            rows = self._connection.execute(
                query,
                (*values, *_ATTENTION_TASK_ITEM_STATUSES, limit),
            ).fetchall()
        grouped: dict[str, list[PersistentTaskItem]] = {task_id: [] for task_id in values}
        for row in rows:
            grouped[row["task_id"]].append(self._item(row))
        return {task_id: tuple(items) for task_id, items in grouped.items()}

    def list_failed_items(self, *, limit=100, task_id=None):
        if not 1 <= limit <= 1000:
            raise ValueError("task retry limit must be between 1 and 1000")
        query = """
            SELECT * FROM task_items
            WHERE status IN ('failed', 'partial')
        """
        parameters: tuple[object, ...] = ()
        if task_id is not None:
            query += " AND task_id = ?"
            parameters += (task_id,)
        query += " ORDER BY updated_at, item_id LIMIT ?"
        parameters += (limit,)
        with self._lock:
            rows = self._connection.execute(query, parameters).fetchall()
        return tuple(self._item(row) for row in rows)

    def request_task_retries(self, requests: tuple[TaskRetryBatchRequest, ...]) -> None:
        if not requests:
            raise ValueError("task retry batch must not be empty")
        with self._lock, self._connection:
            for request in requests:
                decision = request.decision
                item = request.item
                cursor = self._connection.execute(
                    """UPDATE task_items SET status=?, stage=?, updated_at=?
                    WHERE item_id=? AND task_id=? AND status='failed'""",
                    (
                        item.status.value,
                        item.stage,
                        item.updated_at.isoformat(),
                        item.item_id,
                        item.task_id,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ValueError("TaskItem is not failed")
                self._connection.execute(
                    "INSERT INTO task_retry_audit VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        decision.decision_id,
                        decision.task_id,
                        decision.item_id,
                        decision.decided_at.isoformat(),
                        decision.actor,
                        decision.note,
                    ),
                )

    def list_task_retry_audit(self, item_id):
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM task_retry_audit WHERE item_id=?
                ORDER BY decided_at, decision_id""",
                (item_id,),
            ).fetchall()
        return tuple(
            TaskRetryRequestDecision(
                row["decision_id"],
                row["task_id"],
                row["item_id"],
                datetime.fromisoformat(row["decided_at"]),
                row["actor"],
                row["note"],
            )
            for row in rows
        )

    def list_recovery_requests(
        self, item_id: str, *, limit: int = 32
    ) -> tuple[RecoveryRequest, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("recovery request limit must be between 1 and 100")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM recovery_requests WHERE item_id=?
                ORDER BY requested_at, request_id LIMIT ?""",
                (item_id, limit),
            ).fetchall()
        return tuple(self._recovery_request(row) for row in rows)

    def get_recovery_request(self, request_id: str) -> RecoveryRequest | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM recovery_requests WHERE request_id=?", (request_id,)
            ).fetchone()
        return self._recovery_request(row) if row else None

    def get_active_recovery_request(self, item_id: str) -> RecoveryRequest | None:
        with self._lock:
            row = self._connection.execute(
                """SELECT * FROM recovery_requests
                WHERE item_id=? AND status='pending'
                ORDER BY requested_at, request_id LIMIT 1""",
                (item_id,),
            ).fetchone()
        return self._recovery_request(row) if row else None

    def admit_recovery_request(
        self,
        request: RecoveryRequest,
        *,
        expected_checkpoint_version: str,
        checkpoint_projector=None,
    ) -> RecoveryRequest:
        """Atomically record one request and its existing action-specific transition.

        The caller supplies the immutable checkpoint version it presented.  The repository
        re-projects the same bounded context while holding an IMMEDIATE transaction, so a
        concurrent review/result/request cannot be silently overwritten.
        """

        if request.status is not RecoveryRequestStatus.PENDING:
            raise ValueError("recovery request must start pending")
        if not isinstance(expected_checkpoint_version, str) or not expected_checkpoint_version:
            raise RecoveryAdmissionError(
                RecoveryAdmissionReason.INVALID_VERSION,
                "checkpoint version is required",
            )
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    """SELECT i.*, t.command AS task_command, t.status AS task_status,
                        t.execute_authorized AS task_execute_authorized,
                        t.created_at AS task_created_at, t.updated_at AS task_updated_at,
                        t.started_at AS task_started_at, t.completed_at AS task_completed_at,
                        t.total_items AS task_total_items,
                        t.completed_items AS task_completed_items,
                        t.failed_items AS task_failed_items, t.error AS task_error,
                        t.scope_path AS task_scope_path,
                        t.item_limit AS task_item_limit,
                        t.configuration_snapshot_id AS task_configuration_snapshot_id,
                        t.configuration_snapshot_digest AS task_configuration_snapshot_digest
                    FROM task_items i JOIN tasks t ON t.task_id=i.task_id
                    WHERE i.item_id=?""",
                    (request.item_id,),
                ).fetchone()
                if row is None:
                    raise RecoveryAdmissionError(
                        RecoveryAdmissionReason.UNKNOWN_ITEM,
                        "TaskItem was not found",
                    )
                if row["task_id"] != request.task_id:
                    raise RecoveryAdmissionError(
                        RecoveryAdmissionReason.ITEM_TASK_MISMATCH,
                        "TaskItem was not found in the specified Task",
                    )
                existing_row = self._connection.execute(
                    """SELECT * FROM recovery_requests
                    WHERE item_id=? AND status='pending'
                    ORDER BY requested_at, request_id LIMIT 1""",
                    (request.item_id,),
                ).fetchone()
                if existing_row is not None:
                    existing = self._recovery_request(existing_row)
                    self._connection.commit()
                    return existing

                context = self._get_processing_checkpoint_context_locked(
                    request.item_id, result_limit=32, audit_limit=200
                )
                if checkpoint_projector is None:
                    from mediaflow.application.processing_checkpoint import (
                        ProcessingCheckpointService,
                    )

                    current = ProcessingCheckpointService(self)._project(context)
                else:
                    current = checkpoint_projector(context)
                action = next(
                    (value for value in current.actions if value.action_id == request.action_id),
                    None,
                )
                if action is None:
                    raise RecoveryAdmissionError(
                        RecoveryAdmissionReason.INVALID_ACTION,
                        "requested recovery action is unknown",
                        current_checkpoint_version=current.checkpoint_version,
                    )
                if not action.admissible:
                    raise RecoveryAdmissionError(
                        RecoveryAdmissionReason.ACTION_NOT_PERMITTED,
                        "requested recovery action is not permitted",
                        current_checkpoint_version=current.checkpoint_version,
                    )
                if expected_checkpoint_version != current.checkpoint_version:
                    raise RecoveryAdmissionError(
                        RecoveryAdmissionReason.STALE_CHECKPOINT,
                        "checkpoint version is stale; refresh before requesting recovery",
                        current_checkpoint_version=current.checkpoint_version,
                    )
                if (
                    request.checkpoint_version != current.checkpoint_version
                    or request.task_id != current.task_id
                    or request.item_id != current.item_id
                    or request.source_storage_id != current.source_storage_id
                    or request.source_path != current.source_path
                    or request.configuration_snapshot_id != current.configuration.snapshot_id
                    or request.configuration_snapshot_digest
                    != current.configuration.snapshot_digest
                ):
                    raise RecoveryAdmissionError(
                        RecoveryAdmissionReason.STALE_CHECKPOINT,
                        "checkpoint identity changed; refresh before requesting recovery",
                        current_checkpoint_version=current.checkpoint_version,
                    )
                if request.action_id == "retry":
                    self._admit_retry_locked(request, row)
                elif request.action_id == "ignore":
                    self._admit_ignore_locked(request, row)
                    self._settle_last_decided_item_locked(request.task_id, request.requested_at)
                else:
                    raise RecoveryAdmissionError(
                        RecoveryAdmissionReason.ACTION_NOT_PERMITTED,
                        "requested recovery action is not admissible",
                        current_checkpoint_version=current.checkpoint_version,
                    )
                self._connection.execute(
                    """INSERT INTO recovery_requests (
                        request_id, task_id, item_id, action_id, checkpoint_version,
                        source_storage_id, source_path, configuration_snapshot_id,
                        configuration_snapshot_digest, actor, requested_at, status, note,
                        authority_statement, next_action, review_kind, review_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    self._recovery_request_values(request),
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
            return request

    def _admit_retry_locked(self, request: RecoveryRequest, row: sqlite3.Row) -> None:
        if row["status"] == TaskItemStatus.FAILED.value:
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?
                WHERE item_id=? AND task_id=? AND status='failed'""",
                (
                    TaskItemStatus.PENDING.value,
                    "task_retry_requested",
                    request.requested_at.isoformat(),
                    request.item_id,
                    request.task_id,
                ),
            )
            if cursor.rowcount != 1:
                raise RecoveryAdmissionError(
                    RecoveryAdmissionReason.ACTION_NOT_PERMITTED,
                    "TaskItem is no longer failed or partial",
                )
            self._connection.execute(
                "INSERT INTO task_retry_audit VALUES (?, ?, ?, ?, ?, ?)",
                (
                    request.request_id,
                    request.task_id,
                    request.item_id,
                    request.requested_at.isoformat(),
                    request.actor,
                    request.note,
                ),
            )
            return
        elif row["status"] == TaskItemStatus.PENDING.value and (
            row["stage"] == "task_retry_requested"
            or row["stage"]
            in {
                "conflict_resolved",
                "recognition_resolved",
                "metadata_resolved",
                "metadata_correction_resolved",
                "classification_resolved",
            }
        ):
            # Re-admission after a prior request reached a terminal state.  The
            # item stays pending and keeps its original evidence; only the
            # admission timestamp and audit advance.
            cursor = self._connection.execute(
                """UPDATE task_items SET updated_at=?, stage='task_retry_requested'
                WHERE item_id=? AND task_id=? AND status='pending'
                AND stage IN (
                    'task_retry_requested', 'conflict_resolved', 'recognition_resolved',
                    'metadata_resolved', 'metadata_correction_resolved',
                    'classification_resolved'
                )""",
                (
                    request.requested_at.isoformat(),
                    request.item_id,
                    request.task_id,
                ),
            )
            if cursor.rowcount != 1:
                raise RecoveryAdmissionError(
                    RecoveryAdmissionReason.ACTION_NOT_PERMITTED,
                    "TaskItem is no longer pending",
                )
            # The legacy action audit keeps one row per item (latest decision);
            # the full request history is preserved in recovery_requests.
            existing = self._connection.execute(
                "SELECT decision_id FROM task_retry_audit WHERE item_id=?",
                (request.item_id,),
            ).fetchone()
            if existing is None:
                self._connection.execute(
                    "INSERT INTO task_retry_audit VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        request.request_id,
                        request.task_id,
                        request.item_id,
                        request.requested_at.isoformat(),
                        request.actor,
                        request.note,
                    ),
                )
            else:
                self._connection.execute(
                    """UPDATE task_retry_audit
                    SET decision_id=?, task_id=?, decided_at=?, actor=?, note=?
                    WHERE item_id=?""",
                    (
                        request.request_id,
                        request.task_id,
                        request.requested_at.isoformat(),
                        request.actor,
                        request.note,
                        request.item_id,
                    ),
                )
            return
        else:
            raise RecoveryAdmissionError(
                RecoveryAdmissionReason.ACTION_NOT_PERMITTED,
                "retry is not permitted for this TaskItem status",
            )

    def _admit_ignore_locked(self, request: RecoveryRequest, row: sqlite3.Row) -> None:
        review_tables = {
            "recognition": ("recognition_reviews", TaskItemStatus.WAITING_RECOGNITION),
            "metadata": ("metadata_reviews", TaskItemStatus.WAITING_METADATA),
            "metadata_correction": (
                "metadata_corrections",
                TaskItemStatus.WAITING_METADATA_CORRECTION,
            ),
        }
        if request.review_kind not in review_tables or not request.review_id:
            raise RecoveryAdmissionError(
                RecoveryAdmissionReason.REVIEW_NOT_PENDING,
                "ignore requires a pending supported review",
            )
        table, waiting_status = review_tables[request.review_kind]
        cursor = self._connection.execute(
            f"""UPDATE {table} SET status='ignored', updated_at=?, decided_at=?, actor=?
            WHERE review_id=? AND item_id=? AND status='pending'""",
            (
                request.requested_at.isoformat(),
                request.requested_at.isoformat(),
                request.actor,
                request.review_id,
                request.item_id,
            ),
        )
        if cursor.rowcount != 1:
            raise RecoveryAdmissionError(
                RecoveryAdmissionReason.REVIEW_NOT_PENDING,
                "manual review is not pending",
            )
        cursor = self._connection.execute(
            """UPDATE task_items SET status=?, stage=?, updated_at=?
            WHERE item_id=? AND task_id=? AND status=?""",
            (
                TaskItemStatus.IGNORED.value,
                "ignored_by_operator",
                request.requested_at.isoformat(),
                request.item_id,
                request.task_id,
                waiting_status.value,
            ),
        )
        if cursor.rowcount != 1:
            raise RecoveryAdmissionError(
                RecoveryAdmissionReason.ACTION_NOT_PERMITTED,
                "TaskItem is no longer waiting for the matching review",
            )
        self._connection.execute(
            "INSERT INTO manual_ignore_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                request.request_id,
                request.task_id,
                request.item_id,
                request.review_kind,
                request.review_id,
                request.requested_at.isoformat(),
                request.actor,
                request.note,
            ),
        )

    def _settle_last_decided_item_locked(self, task_id: str, now: datetime) -> bool:
        """Settle one kernel Task whose last outstanding item was skipped or ignored.

        The decision already recorded the item's honest non-success outcome. If
        that leaves the *whole* durable population settled at a no-machine-work
        boundary, the Task's aggregate is exactly that factual sum and its slot
        can be released in this same transaction, so the operator is never left
        with a Running/waiting_human Task that no Worker will ever claim.  A Task
        that still holds a decision, a confirmation, queued/processing work, a
        live claim, an accepted control or an unproved in-flight effect is left
        completely unchanged.
        """

        state = self._scheduled_state_locked(task_id)
        if state is None or state.queue_state is not TaskQueueState.WAITING_HUMAN:
            return False
        if state.claim_token is not None or state.control_request is not None:
            return False
        if state.mutation_in_flight:
            return False
        rows = self._connection.execute(
            "SELECT * FROM task_items WHERE task_id=?", (task_id,)
        ).fetchall()
        items = tuple(self._item(row) for row in rows)
        if not items or any(item.status not in SETTLED_ITEM_STATUSES for item in items):
            return False
        self._refresh_task_item_counts_locked(task_id)
        task_row = self._connection.execute(
            "SELECT * FROM tasks WHERE task_id=?", (task_id,)
        ).fetchone()
        if task_row is None:
            return False
        updated = replace(
            self._task(task_row),
            status=task_work_status(items),
            updated_at=now,
            completed_at=now,
        )
        self._require_scheduled_authority_locked(updated)
        self._connection.execute(
            _TASK_SCHEDULED_PUBLICATION_UPDATE,
            self._scheduled_publication_values(updated),
        )
        self._connection.execute(
            """UPDATE task_scheduling
            SET queue_state=?, machine_stage=NULL, claim_token=NULL, claim_worker_id=NULL,
                claimed_at=NULL, claim_expires_at=NULL, heartbeat_at=NULL, updated_at=?
            WHERE task_id=?""",
            (TaskQueueState.SETTLED.value, now.isoformat(), task_id),
        )
        return True

    def settle_stuck_organize_tasks(self, now: datetime, *, limit: int = 20) -> tuple[str, ...]:
        """Settle bounded, provably finished legacy organize tasks without replay.

        No-plan preparations must keep the exact discovery/Task association and
        have no execution or file evidence. A conflict skip must be both audited
        and reflected in the item, and all siblings must be settled. Both
        paths honor active claims, controls and uncertain mutations.
        """

        if now.tzinfo is None:
            raise ValueError("Task release timestamp needs timezone")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("stuck preparation sweep limit must be between 1 and 100")
        settled: list[str] = []
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                rows = self._connection.execute(
                    """
                    SELECT d.discovery_id, d.organize_task_id,
                           d.version AS discovery_version,
                           t.updated_at AS task_updated_at
                    FROM media_discoveries d
                    JOIN tasks t ON t.task_id = d.organize_task_id
                    JOIN task_scheduling s ON s.task_id = t.task_id
                    WHERE t.command = ?
                      AND t.status = ?
                      AND s.queue_state = ?
                      AND s.claim_token IS NULL
                      AND s.control_request IS NULL
                      AND s.mutation_state IS NULL
                      AND ((d.status = 'partial_success' AND CASE WHEN json_valid(d.progress_json)
                        THEN (json_extract(d.progress_json, '$.incompleteReason')
                            NOT IN ('none', 'read_failure', 'cancelled')
                          OR json_array_length(d.progress_json, '$.refusalReasons') > 0) END)
                        OR (d.status = 'completed' AND json_array_length(
                          CASE WHEN json_valid(d.sources_json) THEN d.sources_json END
                        ) = 0))
                      AND d.organize_task_id IS NOT NULL
                      AND d.frozen_at IS NULL
                      AND d.intent_id IS NULL
                      AND d.preview_id IS NULL
                      AND NOT EXISTS (
                          SELECT 1 FROM task_items i WHERE i.task_id = t.task_id
                      )
                      AND NOT EXISTS (
                          SELECT 1 FROM task_results r WHERE r.task_id = t.task_id
                      )
                      AND NOT EXISTS (
                          SELECT 1 FROM manual_executions e WHERE e.task_id = t.task_id
                      )
                      AND NOT EXISTS (
                          SELECT 1 FROM task_initial_executions x
                          WHERE x.task_id = t.task_id
                      )
                      AND NOT EXISTS (
                          SELECT 1 FROM file_locks l WHERE l.task_id = t.task_id
                      )
                    ORDER BY d.updated_at, d.discovery_id
                    LIMIT ?
                    """,
                    (
                        MANUAL_ORGANIZE_TASK_COMMAND,
                        PersistentTaskStatus.RUNNING.value,
                        TaskQueueState.WAITING_HUMAN.value,
                        limit,
                    ),
                ).fetchall()
                for row in rows:
                    task_id = row["organize_task_id"]
                    if self._settle_stuck_preparation_locked(
                        row["discovery_id"],
                        task_id,
                        expected_discovery_version=int(row["discovery_version"]),
                        expected_task_updated_at=str(row["task_updated_at"]),
                        now=now,
                    ):
                        settled.append(task_id)
                # A resolved, audited skip is a durable no-execution decision.
                # Read only candidates whose entire current population is settled.
                skip_budget = limit - len(settled)
                if skip_budget:
                    settled_statuses = tuple(sorted(_SETTLED_ITEM_STATUS_VALUES))
                    placeholders = ", ".join("?" for _ in settled_statuses)
                    skipped = self._connection.execute(
                        f"""
                        SELECT t.task_id FROM tasks t
                        JOIN task_scheduling s ON s.task_id = t.task_id
                        WHERE t.command = ? AND t.status = ? AND s.queue_state = ?
                          AND s.claim_token IS NULL AND s.control_request IS NULL
                          AND s.mutation_state IS NULL
                          AND EXISTS (
                            SELECT 1 FROM task_items i
                            JOIN conflict_confirmations c ON c.item_id = i.item_id
                            JOIN conflict_decision_audit a ON a.confirmation_id = c.confirmation_id
                            WHERE i.task_id = t.task_id AND c.task_id = t.task_id
                              AND i.status = 'skipped' AND c.status = 'resolved'
                              AND c.selected_strategy = 'skip' AND a.strategy = 'skip'
                          )
                          AND NOT EXISTS (
                            SELECT 1 FROM task_items i WHERE i.task_id = t.task_id
                              AND i.status NOT IN ({placeholders})
                          )
                        ORDER BY t.updated_at, t.task_id
                        LIMIT ?
                        """,
                        (
                            MANUAL_ORGANIZE_TASK_COMMAND,
                            PersistentTaskStatus.RUNNING.value,
                            TaskQueueState.WAITING_HUMAN.value,
                            *settled_statuses,
                            skip_budget,
                        ),
                    ).fetchall()
                    for row in skipped:
                        if self._settle_last_decided_item_locked(row["task_id"], now):
                            settled.append(row["task_id"])
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        for task_id in settled:
            self._publish_settled_task(task_id)
        return tuple(settled)

    def _settle_stuck_preparation_locked(
        self,
        discovery_id: str,
        task_id: str,
        *,
        expected_discovery_version: int,
        expected_task_updated_at: str,
        now: datetime,
    ) -> bool:
        """Re-check one candidate and publish its terminal pair in this transaction."""

        try:
            discovery = self._load_media_discovery_locked(discovery_id)
        except (TypeError, ValueError):
            # Unreadable progress is insufficient evidence, not a reason to
            # abort every other candidate: the record keeps its ordinary path.
            return False
        if (
            discovery is None
            or discovery.organize_task_id != task_id
            or discovery.version != expected_discovery_version
            or discovery.frozen
            or discovery.intent_id is not None
            or discovery.preview_id is not None
            or discovery.definition_origin is not None
        ):
            return False
        primary_limit = (
            discovery.status is DiscoveryStatus.PARTIAL_SUCCESS
            and discovery_primary_limit_stopped(discovery.progress)
        )
        material_refusal = (
            discovery.status is DiscoveryStatus.PARTIAL_SUCCESS
            and discovery_material_refusal(discovery.progress) is not None
        )
        if not material_refusal and not discovery_completed_without_primary_sources(discovery):
            return False
        state = self._scheduled_state_locked(task_id)
        if (
            state is None
            or state.queue_state is not TaskQueueState.WAITING_HUMAN
            or state.claim_token is not None
            or state.control_request is not None
            or state.mutation_in_flight
        ):
            return False
        task_row = self._connection.execute(
            "SELECT * FROM tasks WHERE task_id=?", (task_id,)
        ).fetchone()
        if task_row is None:
            return False
        task = self._task(task_row)
        if (
            task.command != MANUAL_ORGANIZE_TASK_COMMAND
            or task.status is not PersistentTaskStatus.RUNNING
            or task.updated_at != datetime.fromisoformat(expected_task_updated_at)
        ):
            return False
        # If any durable file/effect evidence exists, this is not the bounded
        # no-execution shape the sweep may end; keep it for the ordinary path.
        for table in (
            "task_items",
            "task_results",
            "manual_executions",
            "task_initial_executions",
            "file_locks",
        ):
            if (
                self._connection.execute(
                    f"SELECT 1 FROM {table} WHERE task_id=? LIMIT 1", (task_id,)
                ).fetchone()
                is not None
            ):
                return False
        updated = replace(
            task,
            status=(
                PersistentTaskStatus.FAILED if material_refusal else PersistentTaskStatus.COMPLETED
            ),
            updated_at=now,
            completed_at=now,
            error=(
                PRIMARY_LIMIT_TASK_ERROR
                if primary_limit
                else "preparation_scope_incomplete"
                if material_refusal
                else task.error
            ),
        )
        self._require_scheduled_authority_locked(updated)
        self._connection.execute(
            _TASK_SCHEDULED_PUBLICATION_UPDATE,
            self._scheduled_publication_values(updated),
        )
        cursor = self._connection.execute(
            """UPDATE task_scheduling
            SET queue_state=?, machine_stage=NULL, claim_token=NULL,
                claim_worker_id=NULL, claimed_at=NULL, claim_expires_at=NULL,
                heartbeat_at=NULL, updated_at=?
            WHERE task_id=? AND queue_state=? AND claim_token IS NULL
              AND control_request IS NULL AND mutation_state IS NULL""",
            (
                TaskQueueState.SETTLED.value,
                now.isoformat(),
                task_id,
                TaskQueueState.WAITING_HUMAN.value,
            ),
        )
        if cursor.rowcount != 1:
            raise TaskSchedulingError(
                "the stuck preparation changed during its settlement transaction"
            )
        self._connection.execute("DELETE FROM file_locks WHERE task_id=?", (task_id,))
        return True

    def create_manual_recovery_preparation(self, preparation: ManualRecoveryPreparation) -> None:
        if preparation.status is not ManualRecoveryPreparationStatus.PREPARED:
            raise ValueError("manual recovery preparation must start prepared")
        if preparation.authorization_id is not None or preparation.execution_id is not None:
            raise ValueError("a prepared summary must not carry execution authority")
        with self._lock, self._connection:
            self._connection.execute(
                """INSERT INTO manual_recovery_preparations (
                    preparation_id, source_task_id, source_item_id,
                    analysis_task_id,
                    intent_id, preview_id, intent_version, checkpoint_version,
                    input_fingerprint,
                    configuration_snapshot_id, configuration_snapshot_digest, actor,
                    status, current, authorization_id, execution_id,
                    selected_item_ids_json, allow_overwrite, allow_source_cleanup,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                self._manual_recovery_preparation_values(preparation),
            )

    def get_manual_recovery_preparation(
        self, preparation_id: str
    ) -> ManualRecoveryPreparation | None:
        if not isinstance(preparation_id, str) or not preparation_id.strip():
            raise ValueError("manual recovery preparation ID is required")
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM manual_recovery_preparations WHERE preparation_id=?",
                (preparation_id,),
            ).fetchone()
        return self._manual_recovery_preparation(row) if row else None

    def get_current_manual_recovery_preparation(
        self, source_task_id: str, source_item_id: str
    ) -> ManualRecoveryPreparation | None:
        if not isinstance(source_task_id, str) or not source_task_id.strip():
            raise ValueError("manual recovery source Task ID is required")
        if not isinstance(source_item_id, str) or not source_item_id.strip():
            raise ValueError("manual recovery source TaskItem ID is required")
        with self._lock:
            row = self._connection.execute(
                """SELECT * FROM manual_recovery_preparations
                WHERE source_task_id=? AND source_item_id=? AND current=1
                ORDER BY created_at DESC, preparation_id DESC LIMIT 1""",
                (source_task_id, source_item_id),
            ).fetchone()
        return self._manual_recovery_preparation(row) if row else None

    def find_current_manual_recovery_preparation_by_intent(
        self, intent_id: str
    ) -> ManualRecoveryPreparation | None:
        """The current summary one continuation intent was prepared for.

        The lookup is the exact persisted ``intent_id`` of the summary row —
        never a time, name or path guess — so an execution admission can prove
        which source Task its reviewed plan belongs to when the Task owns no
        Files discovery.
        """

        if not isinstance(intent_id, str) or not intent_id.strip():
            raise ValueError("manual recovery intent ID is required")
        with self._lock:
            row = self._connection.execute(
                """SELECT * FROM manual_recovery_preparations
                WHERE intent_id=? AND current=1
                ORDER BY created_at DESC, preparation_id DESC LIMIT 1""",
                (intent_id,),
            ).fetchone()
        return self._manual_recovery_preparation(row) if row else None

    def list_manual_recovery_preparations(
        self, source_task_id: str, source_item_id: str, *, limit: int = 32
    ) -> tuple[ManualRecoveryPreparation, ...]:
        if not isinstance(source_task_id, str) or not source_task_id.strip():
            raise ValueError("manual recovery source Task ID is required")
        if not isinstance(source_item_id, str) or not source_item_id.strip():
            raise ValueError("manual recovery source TaskItem ID is required")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("manual recovery preparation limit must be between 1 and 100")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM manual_recovery_preparations
                WHERE source_task_id=? AND source_item_id=?
                ORDER BY created_at DESC, preparation_id DESC LIMIT ?""",
                (source_task_id, source_item_id, limit),
            ).fetchall()
        return tuple(self._manual_recovery_preparation(row) for row in rows)

    def supersede_manual_recovery_preparation(
        self, preparation_id: str, *, now: datetime
    ) -> ManualRecoveryPreparation:
        """Mark the previous current summary historical without touching history.

        Used when a newer decision/analysis replaced an unconfirmed summary, or
        when a fresh summary is published for the same source item.  The row is
        kept fully readable; only its ``current`` flag and status change.
        """

        if now.tzinfo is None:
            raise ValueError("manual recovery preparation supersede timestamp needs timezone")
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE manual_recovery_preparations
                SET status=?, current=0, updated_at=?
                WHERE preparation_id=? AND current=1""",
                (
                    ManualRecoveryPreparationStatus.SUPERSEDED.value,
                    now.isoformat(),
                    preparation_id,
                ),
            )
            if cursor.rowcount != 1:
                value = self.get_manual_recovery_preparation(preparation_id)
                if value is None:
                    raise LookupError(
                        f"manual recovery preparation {preparation_id!r} was not found"
                    )
                return value
        value = self.get_manual_recovery_preparation(preparation_id)
        if value is None:
            raise LookupError(f"manual recovery preparation {preparation_id!r} was not found")
        return value

    def complete_manual_recovery_preparation(
        self,
        preparation_id: str,
        *,
        authorization_id: str,
        execution_id: str,
        selected_item_ids: tuple[str, ...],
        allow_overwrite: bool,
        allow_source_cleanup: bool,
        now: datetime,
    ) -> ManualRecoveryPreparation:
        """Link the exact admitted execution to its confirming summary.

        This is the only transition that fills ``authorization_id`` and
        ``execution_id``; it is performed inside the same atomic admission that
        consumes the one-shot authority, so a summary never appears confirmed
        without a durable execution.  The exact confirmed selection and
        destructive permissions are persisted together with the execution
        identity so a repeat confirmation can prove equivalence.
        """

        if not isinstance(authorization_id, str) or not authorization_id.strip():
            raise ValueError("manual recovery preparation authorization ID is required")
        if not isinstance(execution_id, str) or not execution_id.strip():
            raise ValueError("manual recovery preparation execution ID is required")
        if now.tzinfo is None:
            raise ValueError("manual recovery preparation completion timestamp needs timezone")
        values = tuple(str(value) for value in selected_item_ids)
        if not values or len(set(values)) != len(values):
            raise ValueError("manual recovery preparation selection must be non-empty and unique")
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE manual_recovery_preparations
                SET status=?, authorization_id=?, execution_id=?,
                    selected_item_ids_json=?, allow_overwrite=?, allow_source_cleanup=?,
                    updated_at=?
                WHERE preparation_id=? AND status=?""",
                (
                    ManualRecoveryPreparationStatus.CONFIRMED.value,
                    authorization_id,
                    execution_id,
                    _canonical_json(list(values)),
                    int(bool(allow_overwrite)),
                    int(bool(allow_source_cleanup)),
                    now.isoformat(),
                    preparation_id,
                    ManualRecoveryPreparationStatus.PREPARED.value,
                ),
            )
            if cursor.rowcount != 1:
                value = self.get_manual_recovery_preparation(preparation_id)
                if value is None:
                    raise LookupError(
                        f"manual recovery preparation {preparation_id!r} was not found"
                    )
                if value.status is ManualRecoveryPreparationStatus.CONFIRMED:
                    return value
                raise ValueError("manual recovery preparation is no longer prepared")
        value = self.get_manual_recovery_preparation(preparation_id)
        if value is None:
            raise LookupError(f"manual recovery preparation {preparation_id!r} was not found")
        return value

    def _resolve_recovery_request_locked(
        self,
        request_id: str,
        status: RecoveryRequestStatus,
        timestamp: datetime,
    ) -> None:
        if status not in {
            RecoveryRequestStatus.COMPLETED,
            RecoveryRequestStatus.FAILED,
            RecoveryRequestStatus.CANCELLED,
        }:
            raise ValueError("recovery request terminal status is invalid")
        cursor = self._connection.execute(
            """UPDATE recovery_requests SET status=?, requested_at=requested_at
            WHERE request_id=? AND status='pending'""",
            (status.value, request_id),
        )
        if cursor.rowcount != 1:
            raise ValueError("recovery request is no longer active")

    def list_ignorable_waiting_items(self, *, limit=100, task_id=None):
        if not 1 <= limit <= 1000:
            raise ValueError("manual ignore limit must be between 1 and 1000")
        query = """
            SELECT i.*, 'recognition' AS review_kind, r.review_id AS review_id
            FROM task_items i
            JOIN recognition_reviews r ON r.item_id = i.item_id AND r.status = 'pending'
            WHERE i.status = ?
        """
        parameters: list[object] = [TaskItemStatus.WAITING_RECOGNITION.value]
        if task_id is not None:
            query += " AND i.task_id = ?"
            parameters.append(task_id)
        query += """
            UNION ALL
            SELECT i.*, 'metadata' AS review_kind, r.review_id AS review_id
            FROM task_items i
            JOIN metadata_reviews r ON r.item_id = i.item_id AND r.status = 'pending'
            WHERE i.status = ?
        """
        parameters.append(TaskItemStatus.WAITING_METADATA.value)
        if task_id is not None:
            query += " AND i.task_id = ?"
            parameters.append(task_id)
        query += """
            UNION ALL
            SELECT i.*, 'metadata_correction' AS review_kind, r.review_id AS review_id
            FROM task_items i
            JOIN metadata_corrections r ON r.item_id = i.item_id AND r.status = 'pending'
            WHERE i.status = ?
        """
        parameters.append(TaskItemStatus.WAITING_METADATA_CORRECTION.value)
        if task_id is not None:
            query += " AND i.task_id = ?"
            parameters.append(task_id)
        query += " ORDER BY created_at, item_id LIMIT ?"
        parameters.append(limit)
        with self._lock:
            rows = self._connection.execute(query, tuple(parameters)).fetchall()
        return tuple(
            ManualIgnoreCandidate(
                self._item(row),
                ManualReviewKind(row["review_kind"]),
                row["review_id"],
            )
            for row in rows
        )

    def list_manual_ignore_audit(self, item_id):
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM manual_ignore_audit WHERE item_id=?
                ORDER BY decided_at, decision_id""",
                (item_id,),
            ).fetchall()
        return tuple(
            ManualIgnoreDecision(
                row["decision_id"],
                row["task_id"],
                row["item_id"],
                ManualReviewKind(row["review_kind"]),
                row["review_id"],
                datetime.fromisoformat(row["decided_at"]),
                row["actor"],
                row["note"],
            )
            for row in rows
        )

    def append_result(self, result: PersistentResultRecord) -> None:
        with self._lock, self._connection:
            self._reject_scheduling_managed_task(result.task_id, "a generic Result append")
            self._insert_result_locked(result)

    def append_evidence(self, evidence: PipelineEvidence) -> None:
        with self._lock, self._connection:
            self._reject_scheduling_managed_task(evidence.task_id, "a generic evidence append")
            self._append_evidence_locked(evidence)

    def _append_evidence_locked(self, evidence: PipelineEvidence) -> None:
        self._connection.execute(
            """
            INSERT OR REPLACE INTO pipeline_evidence (
                evidence_id, task_id, item_id, attempts, source_storage_id, source_path,
                captured_at, configuration_snapshot_id, configuration_snapshot_digest,
                outcome, document
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            self._evidence_values(evidence),
        )

    def complete_item_with_evidence(
        self,
        item: PersistentTaskItem,
        result: PersistentResultRecord,
        evidence: PipelineEvidence | None,
    ) -> None:
        """Atomically publish item outcome, result, and bounded evidence."""

        with self._lock, self._connection:
            self._reject_scheduling_managed_task(
                item.task_id, "the generic TaskItem/Result publication"
            )
            self._insert_result_locked(result)
            item = self._bind_item_to_current_occurrence(item)
            self._connection.execute(
                _TASK_ITEM_UPSERT,
                self._item_values(item),
            )
            if evidence is not None:
                self._connection.execute(
                    """
                    INSERT OR REPLACE INTO pipeline_evidence (
                        evidence_id, task_id, item_id, attempts, source_storage_id, source_path,
                        captured_at, configuration_snapshot_id, configuration_snapshot_digest,
                        outcome, document
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    self._evidence_values(evidence),
                )

    def list_evidence_for_item(
        self, item_id: str, *, limit: int = 32
    ) -> tuple[PipelineEvidence, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("item evidence limit must be between 1 and 100")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM pipeline_evidence WHERE item_id=?
                ORDER BY captured_at DESC, evidence_id DESC LIMIT ?""",
                (item_id, limit),
            ).fetchall()
        return tuple(self._evidence(row) for row in rows)

    def list_evidence_for_source(
        self, storage_id: str, path: str, *, limit: int = 32
    ) -> tuple[PipelineEvidence, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("source evidence limit must be between 1 and 100")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM pipeline_evidence
                WHERE source_storage_id=? AND source_path=?
                ORDER BY captured_at DESC, evidence_id DESC LIMIT ?""",
                (storage_id, path, limit),
            ).fetchall()
        return tuple(self._evidence(row) for row in rows)

    def list_task_items_for_source(
        self, storage_id: str, path: str, *, limit: int = 32
    ) -> tuple[PersistentTaskItem, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("source item limit must be between 1 and 100")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM task_items WHERE storage_id=? AND source_path=?
                ORDER BY updated_at DESC, item_id DESC LIMIT ?""",
                (storage_id, path, limit),
            ).fetchall()
        return tuple(self._item(row) for row in rows)

    def list_results_for_source(
        self, storage_id: str, path: str, *, limit: int = 32
    ) -> tuple[PersistentResultRecord, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("source result limit must be between 1 and 100")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM task_results
                WHERE source_storage_id=? AND source_path=?
                ORDER BY created_at DESC, result_id DESC LIMIT ?""",
                (storage_id, path, limit),
            ).fetchall()
        return tuple(self._result(row) for row in rows)

    def list_results_for_item(
        self, item_id: str, *, limit: int = 32
    ) -> tuple[PersistentResultRecord, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("item result limit must be between 1 and 100")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM task_results WHERE item_id=?
                ORDER BY created_at DESC, result_id DESC LIMIT ?""",
                (item_id, limit),
            ).fetchall()
        return tuple(self._result(row) for row in rows)

    def get_processing_checkpoint_context(
        self, item_id: str, *, result_limit: int = 32, audit_limit: int = 64
    ) -> ProcessingCheckpointContext | None:
        """Read one checkpoint context from a single SQLite snapshot."""
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                context = self._get_processing_checkpoint_context_locked(
                    item_id, result_limit=result_limit, audit_limit=audit_limit
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
            return context

    def get_processing_checkpoint_contexts(
        self,
        item_ids: tuple[str, ...],
        *,
        result_limit: int = 32,
        audit_limit: int = 64,
    ) -> dict[str, ProcessingCheckpointContext]:
        """Read a bounded set of checkpoint contexts with fixed-count SQL reads."""

        values = tuple(dict.fromkeys(item_ids))
        if len(values) > 10_000:
            raise ValueError("checkpoint context page is too large")
        if any(not isinstance(value, str) or not value.strip() for value in values):
            raise ValueError("TaskItem ID is required")
        if (
            isinstance(result_limit, bool)
            or not isinstance(result_limit, int)
            or not 1 <= result_limit <= 100
        ):
            raise ValueError("checkpoint result limit must be between 1 and 100")
        if (
            isinstance(audit_limit, bool)
            or not isinstance(audit_limit, int)
            or not 1 <= audit_limit <= 200
        ):
            raise ValueError("checkpoint audit limit must be between 1 and 200")
        if not values:
            return {}
        placeholders = ", ".join("?" for _ in values)
        blocker_specs = (
            ("recognition", "recognition_reviews", "review_id"),
            ("metadata", "metadata_reviews", "review_id"),
            ("metadata_correction", "metadata_corrections", "review_id"),
            ("classification", "classification_reviews", "review_id"),
            ("conflict", "conflict_confirmations", "confirmation_id"),
        )
        item_audit_specs = (
            ("task_retry", "task_retry_audit", "decision_id", "decided_at"),
            ("manual_ignore", "manual_ignore_audit", "decision_id", "decided_at"),
        )
        review_audit_specs = (
            (
                "recognition_review",
                "recognition_review_decision_audit",
                "recognition_reviews",
            ),
            ("metadata_review", "metadata_review_decision_audit", "metadata_reviews"),
            (
                "metadata_correction",
                "metadata_correction_decision_audit",
                "metadata_corrections",
            ),
            (
                "classification_review",
                "classification_review_decision_audit",
                "classification_reviews",
            ),
        )
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                item_rows = self._connection.execute(
                    f"""SELECT i.*, {files_decision_awaiting_analysis_sql("i")} AS saved_stage
                    FROM task_items i WHERE i.item_id IN ({placeholders})""",
                    values,
                ).fetchall()
                task_ids = tuple(dict.fromkeys(row["task_id"] for row in item_rows))
                task_placeholders = ", ".join("?" for _ in task_ids)
                task_rows = (
                    self._connection.execute(
                        f"SELECT * FROM tasks WHERE task_id IN ({task_placeholders})",
                        task_ids,
                    ).fetchall()
                    if task_ids
                    else ()
                )
                result_rows = self._connection.execute(
                    f"""SELECT * FROM (
                        SELECT r.*, ROW_NUMBER() OVER (
                            PARTITION BY r.item_id
                            ORDER BY r.created_at DESC, r.result_id DESC
                        ) AS row_number
                        FROM task_results r WHERE r.item_id IN ({placeholders})
                    ) WHERE row_number <= ?
                    ORDER BY item_id, created_at DESC, result_id DESC""",
                    (*values, result_limit),
                ).fetchall()
                blocker_rows = {}
                for kind, table, identifier_column in blocker_specs:
                    blocker_rows[kind] = self._connection.execute(
                        f"""SELECT blocker_id, task_id, item_id, status, updated_at FROM (
                            SELECT {identifier_column} AS blocker_id, task_id, item_id, status,
                                   updated_at,
                                   ROW_NUMBER() OVER (
                                       PARTITION BY item_id
                                       ORDER BY updated_at DESC, {identifier_column} DESC
                                   ) AS row_number
                            FROM {table} WHERE item_id IN ({placeholders})
                        ) WHERE row_number <= 32
                        ORDER BY item_id, updated_at DESC, blocker_id DESC""",
                        values,
                    ).fetchall()
                item_audit_rows = {}
                for kind, table, identifier_column, timestamp_column in item_audit_specs:
                    item_audit_rows[kind] = self._connection.execute(
                        f"""SELECT audit_id, item_id, occurred_at, actor FROM (
                            SELECT {identifier_column} AS audit_id, item_id,
                                   {timestamp_column} AS occurred_at, actor,
                                   ROW_NUMBER() OVER (
                                       PARTITION BY item_id
                                       ORDER BY {timestamp_column}, {identifier_column}
                                   ) AS row_number
                            FROM {table} WHERE item_id IN ({placeholders})
                        ) WHERE row_number <= ?
                        ORDER BY item_id, occurred_at, audit_id""",
                        (*values, audit_limit),
                    ).fetchall()
                review_audit_rows = {}
                for kind, table, parent_table in review_audit_specs:
                    review_audit_rows[kind] = self._connection.execute(
                        f"""SELECT audit_id, item_id, occurred_at, actor FROM (
                            SELECT a.audit_id, p.item_id, a.decided_at AS occurred_at, a.actor,
                                   ROW_NUMBER() OVER (
                                       PARTITION BY p.item_id
                                       ORDER BY a.decided_at, a.audit_id
                                   ) AS row_number
                            FROM {table} a JOIN {parent_table} p
                              ON p.review_id = a.review_id
                            WHERE p.item_id IN ({placeholders})
                        ) WHERE row_number <= ?
                        ORDER BY item_id, occurred_at, audit_id""",
                        (*values, audit_limit),
                    ).fetchall()
                recovery_request_rows = self._connection.execute(
                    f"""SELECT * FROM (
                        SELECT r.*, ROW_NUMBER() OVER (
                            PARTITION BY r.item_id
                            ORDER BY r.requested_at, r.request_id
                        ) AS row_number
                        FROM recovery_requests r WHERE r.item_id IN ({placeholders})
                    ) WHERE row_number <= ?
                    ORDER BY item_id, requested_at, request_id""",
                    (*values, audit_limit),
                ).fetchall()
                verified_rows = self._connection.execute(
                    "SELECT i.item_id FROM task_items i WHERE i.item_id IN ("
                    + placeholders
                    + ") AND "
                    + verified_recovery_follow_up_sql("i"),
                    values,
                ).fetchall()
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()

        verified_item_ids = {row["item_id"] for row in verified_rows}
        items = {row["item_id"]: self._checkpoint_item(row) for row in item_rows}
        tasks = {row["task_id"]: self._task(row) for row in task_rows}
        results_by_item: dict[str, list[PersistentResultRecord]] = {}
        for row in result_rows:
            results_by_item.setdefault(row["item_id"], []).append(self._result(row))
        blockers_by_item: dict[str, list[CheckpointBlocker]] = {}
        for kind, rows in blocker_rows.items():
            for row in rows:
                blockers_by_item.setdefault(row["item_id"], []).append(
                    CheckpointBlocker(
                        kind,
                        row["blocker_id"],
                        row["status"],
                        row["task_id"],
                        row["item_id"],
                        f"/api/tasks/{row['task_id']}/items/{row['item_id']}/recovery",
                    )
                )
        audits_by_item: dict[str, list[CheckpointAudit]] = {}
        for kind, rows in (*item_audit_rows.items(), *review_audit_rows.items()):
            for row in rows:
                audits_by_item.setdefault(row["item_id"], []).append(
                    CheckpointAudit(
                        row["audit_id"],
                        kind,
                        datetime.fromisoformat(row["occurred_at"]),
                        row["actor"],
                    )
                )
        recovery_by_item: dict[str, list[RecoveryRequest]] = {}
        for row in recovery_request_rows:
            recovery_by_item.setdefault(row["item_id"], []).append(self._recovery_request(row))
        return {
            item_id: ProcessingCheckpointContext(
                tasks[item.task_id],
                item,
                tuple(results_by_item.get(item_id, ())),
                tuple(blockers_by_item.get(item_id, ())),
                tuple(
                    sorted(
                        audits_by_item.get(item_id, ()),
                        key=lambda value: (value.occurred_at, value.audit_id),
                    )[-audit_limit:]
                ),
                tuple(recovery_by_item.get(item_id, ())),
                item_id in verified_item_ids,
            )
            for item_id, item in items.items()
            if item.task_id in tasks
        }

    def _get_processing_checkpoint_context_locked(
        self, item_id: str, *, result_limit: int = 32, audit_limit: int = 64
    ) -> ProcessingCheckpointContext | None:
        """Read one TaskItem and all bounded recovery evidence under one repository lock."""
        if (
            isinstance(result_limit, bool)
            or not isinstance(result_limit, int)
            or not 1 <= result_limit <= 100
        ):
            raise ValueError("checkpoint result limit must be between 1 and 100")
        if (
            isinstance(audit_limit, bool)
            or not isinstance(audit_limit, int)
            or not 1 <= audit_limit <= 200
        ):
            raise ValueError("checkpoint audit limit must be between 1 and 200")
        with self._lock:
            row = self._connection.execute(
                f"""SELECT i.*, {files_decision_awaiting_analysis_sql("i")} AS saved_stage,
                    t.command AS task_command, t.status AS task_status,
                    t.execute_authorized AS task_execute_authorized,
                    t.created_at AS task_created_at,
                    t.updated_at AS task_updated_at, t.started_at AS task_started_at,
                    t.completed_at AS task_completed_at, t.total_items AS task_total_items,
                    t.completed_items AS task_completed_items, t.failed_items AS task_failed_items,
                    t.error AS task_error, t.scope_path AS task_scope_path,
                    t.item_limit AS task_item_limit,
                    t.configuration_snapshot_id AS task_configuration_snapshot_id,
                    t.configuration_snapshot_digest AS task_configuration_snapshot_digest
                FROM task_items i JOIN tasks t ON t.task_id=i.task_id WHERE i.item_id=?""",
                (item_id,),
            ).fetchone()
            if row is None:
                return None
            task = PersistentTask(
                row["task_id"],
                row["task_command"],
                PersistentTaskStatus(row["task_status"]),
                bool(row["task_execute_authorized"]),
                datetime.fromisoformat(row["task_created_at"]),
                datetime.fromisoformat(row["task_updated_at"]),
                datetime.fromisoformat(row["task_started_at"]) if row["task_started_at"] else None,
                datetime.fromisoformat(row["task_completed_at"])
                if row["task_completed_at"]
                else None,
                row["task_total_items"],
                row["task_completed_items"],
                row["task_failed_items"],
                row["task_error"],
                row["task_scope_path"],
                row["task_item_limit"],
                row["task_configuration_snapshot_id"],
                row["task_configuration_snapshot_digest"],
            )
            item = self._checkpoint_item(row)
            result_rows = self._connection.execute(
                """SELECT * FROM task_results WHERE item_id=?
                ORDER BY created_at DESC, result_id DESC LIMIT ?""",
                (item_id, result_limit),
            ).fetchall()
            results = tuple(self._result(value) for value in result_rows)

            blockers: list[CheckpointBlocker] = []
            blocker_queries = (
                ("recognition", "recognition_reviews", "review_id"),
                ("metadata", "metadata_reviews", "review_id"),
                ("metadata_correction", "metadata_corrections", "review_id"),
                ("classification", "classification_reviews", "review_id"),
                ("conflict", "conflict_confirmations", "confirmation_id"),
            )
            for kind, table, identifier_column in blocker_queries:
                blocker_row = self._connection.execute(
                    f"""SELECT {identifier_column} AS blocker_id, task_id, item_id, status
                    FROM {table} WHERE item_id=? ORDER BY updated_at DESC, {identifier_column} DESC
                    LIMIT 32""",
                    (item_id,),
                ).fetchall()
                blockers.extend(
                    CheckpointBlocker(
                        kind,
                        value["blocker_id"],
                        value["status"],
                        value["task_id"],
                        value["item_id"],
                        f"/api/tasks/{value['task_id']}/items/{value['item_id']}/recovery",
                    )
                    for value in blocker_row
                )

            audits: list[CheckpointAudit] = []
            audit_queries = (
                ("task_retry", "task_retry_audit", "decision_id", "decided_at", "actor"),
                ("manual_ignore", "manual_ignore_audit", "decision_id", "decided_at", "actor"),
            )
            for kind, table, identifier_column, timestamp_column, actor_column in audit_queries:
                audit_rows = self._connection.execute(
                    f"""SELECT {identifier_column} AS audit_id, {timestamp_column} AS occurred_at,
                    {actor_column} AS actor FROM {table} WHERE item_id=?
                    ORDER BY {timestamp_column}, {identifier_column} LIMIT ?""",
                    (item_id, audit_limit),
                ).fetchall()
                audits.extend(
                    CheckpointAudit(
                        value["audit_id"],
                        kind,
                        datetime.fromisoformat(value["occurred_at"]),
                        value["actor"],
                    )
                    for value in audit_rows
                )
            review_audit_queries = (
                (
                    "recognition_review",
                    "recognition_review_decision_audit",
                    "recognition_reviews",
                ),
                ("metadata_review", "metadata_review_decision_audit", "metadata_reviews"),
                (
                    "metadata_correction",
                    "metadata_correction_decision_audit",
                    "metadata_corrections",
                ),
                (
                    "classification_review",
                    "classification_review_decision_audit",
                    "classification_reviews",
                ),
            )
            for kind, audit_table, parent_table in review_audit_queries:
                audit_rows = self._connection.execute(
                    f"""SELECT a.audit_id AS audit_id, a.decided_at AS occurred_at,
                    a.actor AS actor FROM {audit_table} a JOIN {parent_table} p
                    ON p.review_id=a.review_id WHERE p.item_id=?
                    ORDER BY a.decided_at, a.audit_id LIMIT ?""",
                    (item_id, audit_limit),
                ).fetchall()
                audits.extend(
                    CheckpointAudit(
                        value["audit_id"],
                        kind,
                        datetime.fromisoformat(value["occurred_at"]),
                        value["actor"],
                    )
                    for value in audit_rows
                )
            audit_rows = self._connection.execute(
                """SELECT a.audit_id AS audit_id, a.decided_at AS occurred_at,
                a.actor AS actor FROM conflict_decision_audit a
                JOIN conflict_confirmations p ON p.confirmation_id=a.confirmation_id
                WHERE p.item_id=? ORDER BY a.decided_at, a.audit_id LIMIT ?""",
                (item_id, audit_limit),
            ).fetchall()
            audits.extend(
                CheckpointAudit(
                    value["audit_id"],
                    "conflict_decision",
                    datetime.fromisoformat(value["occurred_at"]),
                    value["actor"],
                )
                for value in audit_rows
            )
            recovery_rows = self._connection.execute(
                """SELECT * FROM recovery_requests WHERE item_id=?
                ORDER BY requested_at, request_id LIMIT ?""",
                (item_id, audit_limit),
            ).fetchall()
            recovery_requests = tuple(self._recovery_request(value) for value in recovery_rows)
            audits.extend(
                CheckpointAudit(
                    value.request_id,
                    "recovery_request",
                    value.requested_at,
                    value.actor,
                )
                for value in recovery_requests
            )
            audits.sort(key=lambda value: (value.occurred_at, value.audit_id))
            return ProcessingCheckpointContext(
                task=task,
                item=item,
                results=results,
                blockers=tuple(blockers),
                audits=tuple(audits[-audit_limit:]),
                recovery_requests=recovery_requests,
                verified_recovery_follow_up=self.has_verified_recovery_follow_up(item_id),
            )

    def _checkpoint_item(self, row: sqlite3.Row) -> PersistentTaskItem:
        item = self._item(row)
        if row["saved_stage"] is not None:
            return replace(item, status=TaskItemStatus.PENDING, stage=row["saved_stage"])
        return item

    def list_results(
        self,
        task_id: str,
        *,
        limit: int | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[PersistentResultRecord, ...]:
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        query = "SELECT * FROM task_results WHERE task_id = ?"
        parameters: tuple[object, ...] = (task_id,)
        reverse = before is not None
        if after is not None:
            timestamp = after[0].isoformat()
            query += " AND (created_at > ? OR (created_at = ? AND result_id > ?))"
            parameters += (timestamp, timestamp, after[1])
        elif before is not None:
            timestamp = before[0].isoformat()
            query += " AND (created_at < ? OR (created_at = ? AND result_id < ?))"
            parameters += (timestamp, timestamp, before[1])
        query += (
            " ORDER BY created_at DESC, result_id DESC"
            if reverse
            else " ORDER BY created_at, result_id"
        )
        if limit is not None:
            query += " LIMIT ?"
            parameters += (limit,)
        with self._lock:
            rows = self._connection.execute(query, parameters).fetchall()
        values = tuple(self._result(row) for row in rows)
        return tuple(reversed(values)) if reverse else values

    def get_latest_result_for_source(
        self, storage_id: str, path: str
    ) -> PersistentResultRecord | None:
        with self._lock:
            row = self._connection.execute(
                """SELECT * FROM task_results
                WHERE source_storage_id = ? AND source_path = ?
                ORDER BY created_at DESC, result_id DESC LIMIT 1""",
                (storage_id, path),
            ).fetchone()
        return self._result(row) if row else None

    def get_latest_result_for_occurrence(
        self, storage_id: str, path: str, occurrence_id: str, fingerprint: str
    ) -> PersistentResultRecord | None:
        with self._lock:
            row = self._connection.execute(
                """SELECT * FROM task_results
                WHERE source_storage_id=? AND source_path=?
                  AND source_occurrence_id=? AND source_fingerprint=?
                ORDER BY created_at DESC, result_id DESC LIMIT 1""",
                (storage_id, path, occurrence_id, fingerprint),
            ).fetchone()
        return self._result(row) if row else None

    def _has_task_capacity(self, maximum_active_tasks: int) -> bool:
        """Whether one more distinct organizing Task may hold the shared slot."""

        return self._scheduled_capacity_use_locked() < maximum_active_tasks

    def acquire(
        self,
        storage_id: str,
        path: str,
        task_id: str,
        acquired_at: datetime,
        *,
        owner_token: str | None = None,
    ) -> bool:
        """Insert one exact source-operation exclusion under a fresh generation.

        The generation distinguishes two Workers that legitimately share the
        same Task ID and path (an expired claim taken over): the replacement
        owner's release names its own generation and can never remove the
        predecessor's row, and vice versa.  When the caller does not supply a
        generation the repository mints one, so every persisted row still
        carries a unique owner identity.

        The insert names its columns explicitly: historical migrations append
        columns with ``ALTER TABLE``, so a positional INSERT would not have a
        stable order across an upgraded and a freshly created database.
        """

        normalized = self._lock_path(path)
        token = (
            owner_token
            if isinstance(owner_token, str) and owner_token.strip()
            else secrets.token_urlsafe(24)
        )
        try:
            with self._lock, self._connection:
                self._connection.execute(
                    "INSERT INTO file_locks "
                    "(storage_id, path, task_id, acquired_at, owner_token) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (storage_id, normalized, task_id, acquired_at.isoformat(), token),
                )
            return True
        except sqlite3.IntegrityError:
            return False

    def lock_owned(
        self,
        storage_id: str,
        path: str,
        task_id: str,
        *,
        owner_token: str | None = None,
    ) -> bool:
        """Whether this exact owner still holds the exclusion.

        With a ``owner_token`` the comparison is the exact acquisition
        generation; without one it is the historical Task-level query used by
        callers whose claim model admits a single owner per Task.
        """

        normalized = self._lock_path(path)
        with self._lock:
            if owner_token is None:
                row = self._connection.execute(
                    "SELECT 1 FROM file_locks WHERE storage_id=? AND path=? AND task_id=?",
                    (storage_id, normalized, task_id),
                ).fetchone()
            else:
                row = self._connection.execute(
                    "SELECT 1 FROM file_locks WHERE storage_id=? AND path=? AND task_id=? "
                    "AND owner_token=?",
                    (storage_id, normalized, task_id, owner_token),
                ).fetchone()
        return row is not None

    def release(
        self,
        storage_id: str,
        path: str,
        task_id: str,
        *,
        owner_token: str | None = None,
    ) -> bool:
        """Conditionally delete the exclusion this exact generation owns.

        With a ``owner_token`` a stale owner's late release is a successful
        no-op against a replacement owner's row: the delete additionally matches
        the acquisition generation, so it can neither remove nor rewrite the
        current owner's lock.  Without a generation the historical Task-level
        delete is preserved for the non-takeover manual execution path and for
        legacy rows.
        """

        normalized = self._lock_path(path)
        with self._lock, self._connection:
            if owner_token is None:
                cursor = self._connection.execute(
                    "DELETE FROM file_locks WHERE storage_id=? AND path=? AND task_id=?",
                    (storage_id, normalized, task_id),
                )
            else:
                cursor = self._connection.execute(
                    "DELETE FROM file_locks WHERE storage_id=? AND path=? AND task_id=? "
                    "AND owner_token=?",
                    (storage_id, normalized, task_id, owner_token),
                )
        return cursor.rowcount == 1

    def reclaim_task_locks(self, task_id: str, *, owner_token: str | None = None) -> int:
        """Retire the acquisitions of one Task.

        With ``owner_token`` only that generation is retired; without one every
        row of the Task is retired.  The task-level form is used where the Task
        itself is stopping (takeover start, cancel, pause) and the claim owner is
        the sole authority for the Task at that moment.
        """

        with self._lock, self._connection:
            if owner_token is None:
                cursor = self._connection.execute(
                    "DELETE FROM file_locks WHERE task_id = ?", (task_id,)
                )
            else:
                cursor = self._connection.execute(
                    "DELETE FROM file_locks WHERE task_id = ? AND owner_token = ?",
                    (task_id, owner_token),
                )
        return cursor.rowcount

    def _initialize(self) -> None:
        """Create or validate the current store in one atomic write transaction.

        The write lock is acquired before the layout is read, so a second
        service starting on the same empty path waits for the first commit and
        then opens it as an existing database.  Table creation and the version
        mark therefore become visible together; a failure rolls the whole
        attempt back and leaves the previous file untouched.
        """

        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                markers = read_database_markers_from_connection(self._connection)
                evaluate_database_applicability(
                    markers,
                    current_runtime_version=SCHEMA_VERSION,
                    current_configuration_version=CONFIGURATION_SCHEMA_VERSION,
                )
                self._database_markers = markers
                initialize_runtime_schema(self._connection, markers)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise

    @staticmethod
    def _lock_path(path: str) -> str:
        parts = []
        for part in path.replace("\\", "/").split("/"):
            if not part or part == ".":
                continue
            if part == "..":
                raise ValueError("lock path must be Storage-relative and traversal-free")
            parts.append(part)
        if not parts:
            raise ValueError("lock path must be non-empty")
        return "/".join(parts)

    @classmethod
    def _bounded_lock_path(cls, path: str) -> str | None:
        """Normalize a stored path without failing a Task-state transition.

        A persisted item path that cannot be normalized holds no lock row (the
        lock acquisition uses the same normalization and would have refused it),
        so it must never abort a cancel transition.
        """

        try:
            return cls._lock_path(path)
        except ValueError:
            return None

    def _insert_result_locked(
        self, result: PersistentResultRecord, *, allow_replace: bool = True
    ) -> None:
        """Insert one Result record.

        ``allow_replace=False`` is the scheduling kernel's publication: adding
        the current attempt's Result must never rewrite an earlier attempt's
        recorded outcome, so an existing row is a hard conflict instead of a
        silent replacement.
        """

        result = self._bind_result_to_occurrence(result)
        verb = "INSERT OR REPLACE" if allow_replace else "INSERT"
        self._connection.execute(
            f"""{verb} INTO task_results (
                result_id, task_id, item_id, source_storage_id, source_path,
                destination_storage_id, destination_path, recognition_type, provider,
                provider_id, metadata_policy_id, naming_policy_id, classification_policy_id,
                organize_policy_id, operation, status, created_at, title, error,
                completed_operations, attachment_count, retry_attempts, retry_category,
                cleanup_status, cleanup_step_count, effect_certainty, uncertain_effects,
                source_occurrence_id, source_fingerprint, source_fingerprint_state,
                primary_completed, attachment_results, source_observed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                      ?, ?, ?, ?, ?, ?, ?, ?)""",
            self._result_values(result),
        )

    def _bind_item_to_current_occurrence(self, item: PersistentTaskItem) -> PersistentTaskItem:
        """Return the item unchanged.

        A TaskItem's source occurrence is captured once, by the admission that
        observed it.  There is no catalog to back-fill from, so an item without
        occurrence evidence honestly stays that way and is treated as
        unverified by every later comparison.
        """

        return item

    def _bind_result_to_occurrence(self, result: PersistentResultRecord) -> PersistentResultRecord:
        if result.source_occurrence_id and result.source_fingerprint:
            return result
        item = self._connection.execute(
            """SELECT source_occurrence_id, source_fingerprint, source_fingerprint_state,
            source_observed_at FROM task_items WHERE item_id=?""",
            (result.item_id,),
        ).fetchone()
        if item is None:
            return result
        return replace(
            result,
            source_occurrence_id=result.source_occurrence_id or item["source_occurrence_id"],
            source_fingerprint=result.source_fingerprint or item["source_fingerprint"],
            source_fingerprint_state=(
                result.source_fingerprint_state
                if result.source_occurrence_id and result.source_fingerprint
                else item["source_fingerprint_state"]
            ),
            source_observed_at=(
                result.source_observed_at
                or (
                    datetime.fromisoformat(item["source_observed_at"])
                    if "source_observed_at" in item.keys() and item["source_observed_at"]
                    else None
                )
            ),
        )

    @staticmethod
    def _result_values(result: PersistentResultRecord) -> tuple[object, ...]:
        result = redact_persistent_result(result)
        return (
            result.result_id,
            result.task_id,
            result.item_id,
            result.source_storage_id,
            result.source_path,
            result.destination_storage_id,
            result.destination_path,
            result.recognition_type,
            result.provider,
            result.provider_id,
            result.metadata_policy_id,
            result.naming_policy_id,
            result.classification_policy_id,
            result.organize_policy_id,
            result.operation,
            result.status,
            result.created_at.isoformat(),
            result.title,
            result.error,
            json.dumps(result.completed_operations, ensure_ascii=False),
            result.attachment_count,
            result.retry_attempts,
            result.retry_category,
            result.cleanup_status,
            result.cleanup_step_count,
            result.effect_certainty,
            json.dumps(result.uncertain_effects, ensure_ascii=False),
            result.source_occurrence_id,
            result.source_fingerprint,
            result.source_fingerprint_state,
            int(result.primary_completed),
            json.dumps(result.attachment_results, ensure_ascii=False),
            result.source_observed_at.isoformat() if result.source_observed_at else None,
        )

    @staticmethod
    def _task_values(task: PersistentTask) -> tuple[object, ...]:
        return (
            task.task_id,
            task.command,
            task.status.value,
            int(task.execute_authorized),
            task.created_at.isoformat(),
            task.updated_at.isoformat(),
            task.started_at.isoformat() if task.started_at else None,
            task.completed_at.isoformat() if task.completed_at else None,
            task.total_items,
            task.completed_items,
            task.failed_items,
            task.error,
            task.scope_path,
            task.item_limit,
            task.configuration_snapshot_id,
            task.configuration_snapshot_digest,
        )

    @staticmethod
    def _item_values(item: PersistentTaskItem) -> tuple[object, ...]:
        return (
            item.item_id,
            item.task_id,
            item.storage_id,
            item.resource_library_id,
            item.source_path,
            item.source_display,
            item.status.value,
            item.stage,
            item.attempts,
            item.created_at.isoformat(),
            item.updated_at.isoformat(),
            item.plan_id,
            item.destination_storage_id,
            item.destination_path,
            item.execution_status,
            item.error,
            # The named-column INSERT keeps this order independent of the
            # physical SQLite layout, which differs between a fresh database
            # and one upgraded through the additive migrations.
            item.progress,
            item.source_occurrence_id,
            item.source_fingerprint,
            item.source_fingerprint_state,
            item.source_observed_at.isoformat() if item.source_observed_at else None,
            item.source_storage_path,
        )

    @staticmethod
    def _task(row: sqlite3.Row) -> PersistentTask:
        return PersistentTask(
            row["task_id"],
            row["command"],
            PersistentTaskStatus(row["status"]),
            bool(row["execute_authorized"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            datetime.fromisoformat(row["started_at"]) if row["started_at"] else None,
            datetime.fromisoformat(row["completed_at"]) if row["completed_at"] else None,
            row["total_items"],
            row["completed_items"],
            row["failed_items"],
            row["error"],
            row["scope_path"],
            row["item_limit"],
            row["configuration_snapshot_id"],
            row["configuration_snapshot_digest"],
        )

    @staticmethod
    def _item(row: sqlite3.Row) -> PersistentTaskItem:
        return PersistentTaskItem(
            row["item_id"],
            row["task_id"],
            row["storage_id"],
            row["resource_library_id"],
            row["source_path"],
            row["source_display"],
            TaskItemStatus(row["status"]),
            row["stage"],
            row["attempts"],
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            row["plan_id"],
            row["destination_storage_id"],
            row["destination_path"],
            row["execution_status"],
            row["error"],
            row["source_occurrence_id"] if "source_occurrence_id" in row.keys() else None,
            row["source_fingerprint"] if "source_fingerprint" in row.keys() else None,
            row["source_fingerprint_state"]
            if "source_fingerprint_state" in row.keys()
            else "unverified",
            (
                datetime.fromisoformat(row["source_observed_at"])
                if "source_observed_at" in row.keys() and row["source_observed_at"]
                else None
            ),
            row["progress"] if "progress" in row.keys() else None,
            source_storage_path=(
                row["source_storage_path"] if "source_storage_path" in row.keys() else None
            ),
        )

    @staticmethod
    def _result(row: sqlite3.Row) -> PersistentResultRecord:
        return redact_persistent_result(
            PersistentResultRecord(
                row["result_id"],
                row["task_id"],
                row["item_id"],
                row["source_storage_id"],
                row["source_path"],
                row["destination_storage_id"],
                row["destination_path"],
                row["recognition_type"],
                row["provider"],
                row["provider_id"],
                row["metadata_policy_id"],
                row["naming_policy_id"],
                row["classification_policy_id"],
                row["organize_policy_id"],
                row["operation"],
                row["status"],
                datetime.fromisoformat(row["created_at"]),
                row["title"],
                row["error"],
                tuple(json.loads(row["completed_operations"])),
                row["attachment_count"],
                row["retry_attempts"],
                row["retry_category"],
                row["cleanup_status"],
                row["cleanup_step_count"],
                row["effect_certainty"],
                tuple(json.loads(row["uncertain_effects"] or "[]")),
                row["source_occurrence_id"] if "source_occurrence_id" in row.keys() else None,
                row["source_fingerprint"] if "source_fingerprint" in row.keys() else None,
                row["source_fingerprint_state"]
                if "source_fingerprint_state" in row.keys()
                else "unverified",
                primary_completed=bool(row["primary_completed"]),
                attachment_results=tuple(json.loads(row["attachment_results"] or "[]")),
                source_observed_at=(
                    datetime.fromisoformat(row["source_observed_at"])
                    if "source_observed_at" in row.keys() and row["source_observed_at"]
                    else None
                ),
            )
        )

    @staticmethod
    def _evidence_values(evidence: PipelineEvidence) -> tuple[object, ...]:
        source_path = redact_evidence_text(evidence.source_path)
        evidence = redact_pipeline_evidence(evidence)
        return (
            evidence.evidence_id,
            evidence.task_id,
            evidence.item_id,
            evidence.attempts,
            evidence.source_storage_id,
            source_path,
            evidence.captured_at.isoformat(),
            evidence.configuration_snapshot_id,
            evidence.configuration_snapshot_digest,
            evidence.outcome,
            json.dumps(evidence.document(), ensure_ascii=False, sort_keys=True),
        )

    @staticmethod
    def _evidence(row: sqlite3.Row) -> PipelineEvidence:
        return evidence_from_document(json.loads(row["document"]))

    @staticmethod
    def _recovery_request_values(request: RecoveryRequest) -> tuple[object, ...]:
        return (
            request.request_id,
            request.task_id,
            request.item_id,
            request.action_id,
            request.checkpoint_version,
            request.source_storage_id,
            request.source_path,
            request.configuration_snapshot_id,
            request.configuration_snapshot_digest,
            request.actor,
            request.requested_at.isoformat(),
            request.status.value,
            request.note,
            request.authority_statement,
            request.next_action,
            request.review_kind,
            request.review_id,
        )

    @staticmethod
    def _recovery_request(row: sqlite3.Row) -> RecoveryRequest:
        try:
            status = RecoveryRequestStatus(row["status"])
        except ValueError:
            status = RecoveryRequestStatus.REJECTED
        return RecoveryRequest(
            row["request_id"],
            row["task_id"],
            row["item_id"],
            row["action_id"],
            row["checkpoint_version"],
            row["source_storage_id"],
            row["source_path"],
            row["configuration_snapshot_id"],
            row["configuration_snapshot_digest"],
            row["actor"],
            datetime.fromisoformat(row["requested_at"]),
            status,
            row["note"],
            row["authority_statement"],
            row["next_action"],
            row["review_kind"],
            row["review_id"],
        )

    @staticmethod
    def _manual_recovery_preparation_values(
        preparation: ManualRecoveryPreparation,
    ) -> tuple[object, ...]:
        return (
            preparation.preparation_id,
            preparation.source_task_id,
            preparation.source_item_id,
            preparation.analysis_task_id,
            preparation.intent_id,
            preparation.preview_id,
            preparation.intent_version,
            preparation.checkpoint_version,
            preparation.input_fingerprint,
            preparation.configuration_snapshot_id,
            preparation.configuration_snapshot_digest,
            preparation.actor,
            preparation.status.value,
            int(preparation.status is ManualRecoveryPreparationStatus.PREPARED),
            preparation.authorization_id,
            preparation.execution_id,
            _canonical_json(list(preparation.selected_item_ids)),
            int(bool(preparation.allow_overwrite)),
            int(bool(preparation.allow_source_cleanup)),
            preparation.created_at.isoformat(),
            preparation.updated_at.isoformat(),
        )

    @staticmethod
    def _manual_recovery_preparation(row: sqlite3.Row) -> ManualRecoveryPreparation:
        try:
            status = ManualRecoveryPreparationStatus(row["status"])
        except ValueError:
            status = ManualRecoveryPreparationStatus.STALE
        return ManualRecoveryPreparation(
            row["preparation_id"],
            row["source_task_id"],
            row["source_item_id"],
            row["analysis_task_id"],
            row["intent_id"],
            row["preview_id"],
            int(row["intent_version"]),
            row["checkpoint_version"],
            row["input_fingerprint"],
            row["configuration_snapshot_id"],
            row["configuration_snapshot_digest"],
            row["actor"],
            status,
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            row["authorization_id"],
            row["execution_id"],
            tuple(_json_text_list(row["selected_item_ids_json"])),
            bool(row["allow_overwrite"]),
            bool(row["allow_source_cleanup"]),
        )
