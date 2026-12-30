"""Task and item records, results, evidence and file locks in runtime SQLite."""

from __future__ import annotations

import json
import secrets
import sqlite3
from _thread import RLock
from collections.abc import Iterable
from dataclasses import replace
from datetime import datetime
from typing import TYPE_CHECKING

from mediaflow.domain.manual_safety import (
    redact_evidence_text,
)
from mediaflow.domain.media_evidence import (
    PipelineEvidence,
    evidence_from_document,
    redact_pipeline_evidence,
)
from mediaflow.domain.task_persistence import (
    AUTOMATION_UNSELECTED_STAGE,
    NON_ORGANIZING_ITEM_STAGES,
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    RunDisplayContext,
    TaskItemStatus,
    redact_persistent_result,
)
from mediaflow.infrastructure.sqlite_run_queries import (
    command_family_pattern,
)
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_ITEM_UPSERT,
)

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories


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


class SQLiteTaskRecordRepository:
    """Task and item records, results, evidence and file locks in runtime SQLite."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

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
            self._repositories.queue._reject_scheduling_managed_task(
                task.task_id, "the generic Task update"
            )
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
            self._repositories.queue._reject_scheduling_managed_task(
                task_id, "the version-checked cancellation"
            )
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
            self._repositories.queue._reject_scheduling_managed_task(
                item.task_id, "a generic TaskItem upsert"
            )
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
        unselected_stages = (AUTOMATION_UNSELECTED_STAGE, *sorted(NON_ORGANIZING_ITEM_STAGES))
        stage_placeholders = ", ".join("?" for _ in unselected_stages)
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
                       SUM(CASE WHEN i.stage IN ({stage_placeholders})
                                     OR r.retry_category IN (
                                         'unstable_source', 'source_already_organizing'
                                     )
                                THEN 1 ELSE 0 END) AS unselected_count
                FROM task_items i LEFT JOIN latest r ON r.item_id=i.item_id AND r.row_number=1
                WHERE i.task_id IN ({placeholders})
                GROUP BY i.task_id""",
                (*values, *unselected_stages, *values),
            ).fetchall()
        for row in rows:
            result[row["task_id"]][row["status"]] = int(row["value_count"])
        for row in outcome_rows:
            result[row["task_id"]]["unchanged"] = int(row["unchanged_count"] or 0)
            result[row["task_id"]]["__unselected"] = int(row["unselected_count"] or 0)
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

    def append_result(self, result: PersistentResultRecord) -> None:
        with self._lock, self._connection:
            self._repositories.queue._reject_scheduling_managed_task(
                result.task_id, "a generic Result append"
            )
            self._insert_result_locked(result)

    def append_evidence(self, evidence: PipelineEvidence) -> None:
        with self._lock, self._connection:
            self._repositories.queue._reject_scheduling_managed_task(
                evidence.task_id, "a generic evidence append"
            )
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
            self._repositories.queue._reject_scheduling_managed_task(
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

        return self._repositories.queue._scheduled_capacity_use_locked() < maximum_active_tasks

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
