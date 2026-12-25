"""Automation due state and atomic definition occurrence admission."""

from __future__ import annotations

import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from collections.abc import Iterable
from datetime import datetime
from typing import TYPE_CHECKING

from mediaflow.domain.automation import (
    AutomationDefinitionDueState,
    AutomationDefinitionOccurrence,
    AutomationTaskRunMode,
)
from mediaflow.domain.task_persistence import (
    PersistentTask,
    RunDisplayContext,
)
from mediaflow.domain.task_scheduling import (
    ScheduledTaskAdmission,
    TaskSchedulingState,
    require_capacity,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_INSERT,
    _TASK_SCHEDULING_INSERT,
)

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories


class SQLiteAutomationScheduleRepository:
    """Automation due state and atomic definition occurrence admission."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

    def get_automation_definition_due_state(
        self, definition_id: str
    ) -> AutomationDefinitionDueState | None:
        if not isinstance(definition_id, str) or not definition_id.strip():
            raise ValueError("automation definition ID is required")
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM automation_definition_due_state WHERE definition_id=?",
                (definition_id,),
            ).fetchone()
        return self._automation_definition_due_state(row) if row else None

    def initialize_automation_definition_due_state(
        self,
        definition_id: str,
        next_run_at: datetime,
        now: datetime,
        *,
        definition_fingerprint: str | None = None,
    ) -> AutomationDefinitionDueState:
        AutomationDefinitionDueState(
            definition_id,
            next_run_at,
            now,
            definition_fingerprint=definition_fingerprint,
        )
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT OR IGNORE INTO automation_definition_due_state "
                "(definition_id, next_run_at, updated_at, definition_fingerprint) "
                "VALUES (?, ?, ?, ?)",
                (definition_id, next_run_at.isoformat(), now.isoformat(), definition_fingerprint),
            )
            if definition_fingerprint is not None:
                self._connection.execute(
                    "UPDATE automation_definition_due_state SET definition_fingerprint=? "
                    "WHERE definition_id=? AND definition_fingerprint IS NULL",
                    (definition_fingerprint, definition_id),
                )
            row = self._connection.execute(
                "SELECT * FROM automation_definition_due_state WHERE definition_id=?",
                (definition_id,),
            ).fetchone()
        if row is None:
            raise LookupError(f"automation definition {definition_id!r} due-state was not created")
        return self._automation_definition_due_state(row)

    def reset_automation_definition_due_state(
        self,
        definition_id: str,
        next_run_at: datetime,
        now: datetime,
        *,
        definition_fingerprint: str,
    ) -> AutomationDefinitionDueState:
        AutomationDefinitionDueState(
            definition_id,
            next_run_at,
            now,
            definition_fingerprint=definition_fingerprint,
        )
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE automation_definition_due_state SET next_run_at=?, updated_at=?, "
                "last_reason=NULL, last_next_action=NULL, definition_fingerprint=? "
                "WHERE definition_id=?",
                (
                    next_run_at.isoformat(),
                    now.isoformat(),
                    definition_fingerprint,
                    definition_id,
                ),
            )
            if cursor.rowcount != 1:
                self._connection.execute(
                    "INSERT INTO automation_definition_due_state "
                    "(definition_id, next_run_at, updated_at, definition_fingerprint) "
                    "VALUES (?, ?, ?, ?)",
                    (
                        definition_id,
                        next_run_at.isoformat(),
                        now.isoformat(),
                        definition_fingerprint,
                    ),
                )
            row = self._connection.execute(
                "SELECT * FROM automation_definition_due_state WHERE definition_id=?",
                (definition_id,),
            ).fetchone()
        return self._automation_definition_due_state(row)

    def clear_automation_definition_schedule_states(self, definition_ids: tuple[str, ...]) -> int:
        """Delete the named definitions' Scheduler due-state rows.

        A definition removed from the Active configuration no longer exists
        for the Scheduler: its retained history lives in occurrences, Jobs and
        Tasks, but its due-state row is scheduling state for a definition that
        is gone. Clearing it lets a later recreation of the same definition
        ID start with a fresh due state instead of inheriting the removed
        run's next-run schedule.
        """

        if not definition_ids:
            return 0
        if any(not isinstance(value, str) or not value.strip() for value in definition_ids):
            raise ValueError("automation definition ID is required")
        placeholders = ", ".join("?" for _ in definition_ids)
        with self._lock, self._connection:
            cursor = self._connection.execute(
                f"DELETE FROM automation_definition_due_state "
                f"WHERE definition_id IN ({placeholders})",
                tuple(definition_ids),
            )
        return cursor.rowcount

    def record_automation_definition_failure(
        self,
        definition_id: str,
        *,
        outcome: str,
        reason: str,
        next_action: str,
        now: datetime,
        expected_next_run_at: datetime | None = None,
    ) -> AutomationDefinitionDueState | None:
        AutomationDefinitionDueState(
            definition_id,
            now,
            now,
            last_outcome=outcome,
            last_reason=reason,
            last_next_action=next_action,
        )
        if expected_next_run_at is None:
            predicate = "definition_id=?"
            parameters: tuple[object, ...] = (definition_id,)
        else:
            predicate = "definition_id=? AND next_run_at=?"
            parameters = (definition_id, expected_next_run_at.isoformat())
        with self._lock, self._connection:
            self._connection.execute(
                "UPDATE automation_definition_due_state SET updated_at=?, last_outcome=?, "
                "last_reason=?, last_next_action=? WHERE " + predicate,
                (now.isoformat(), outcome, reason, next_action, *parameters),
            )
            row = self._connection.execute(
                "SELECT * FROM automation_definition_due_state WHERE definition_id=?",
                (definition_id,),
            ).fetchone()
        return self._automation_definition_due_state(row) if row else None

    def admit_due_automation_definition_task(
        self,
        definition_id: str,
        task: PersistentTask,
        scheduling: TaskSchedulingState,
        occurrence: AutomationDefinitionOccurrence,
        *,
        next_run_at: datetime,
        now: datetime,
        capacity: int,
        display: RunDisplayContext | None = None,
    ) -> ScheduledTaskAdmission | None:
        """Atomically admit one due managed definition as a kernel Task.

        The occurrence, its immutable pins, the due advance and the Task/queue
        slot commit in one transaction.  The shared capacity is re-checked
        inside it, so a full queue leaves the occurrence due with no Task, no
        occurrence row and no due advance.  The occurrence keeps the same
        durable link through its ``task_id`` column, carrying the exact Task
        identity; no second Job row is written.
        """

        require_capacity(capacity)
        self._repositories.queue._require_scheduled_admission_values(task, scheduling)
        if occurrence.definition_id != definition_id:
            raise ValueError("automation definition occurrence identity does not match")
        if occurrence.task_id != task.task_id:
            raise ValueError("automation occurrence Task identity does not match")
        for label, value in (
            ("occurrence", occurrence.occurrence_at),
            ("next run", next_run_at),
            ("now", now),
        ):
            if value.tzinfo is None:
                raise ValueError(f"automation definition {label} instant needs timezone")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                if self._repositories.queue._scheduled_capacity_use_locked() >= capacity:
                    self._connection.rollback()
                    return None
                cursor = self._connection.execute(
                    "UPDATE automation_definition_due_state SET next_run_at=?, updated_at=?, "
                    "last_occurrence_at=?, last_task_id=?, last_outcome=?, last_reason=NULL, "
                    "last_next_action=NULL, definition_fingerprint=? "
                    "WHERE definition_id=? AND next_run_at=? AND "
                    "julianday(next_run_at)<=julianday(?) AND "
                    "(definition_fingerprint IS NULL OR definition_fingerprint=?)",
                    (
                        next_run_at.isoformat(),
                        now.isoformat(),
                        occurrence.occurrence_at.isoformat(),
                        task.task_id,
                        occurrence.outcome,
                        occurrence.definition_fingerprint,
                        definition_id,
                        occurrence.occurrence_at.isoformat(),
                        now.isoformat(),
                        occurrence.definition_fingerprint,
                    ),
                )
                if cursor.rowcount != 1:
                    self._connection.rollback()
                    return None
                self._connection.execute(
                    _TASK_INSERT, self._repositories.records._task_values(task)
                )
                if display is not None:
                    self._repositories.records._insert_run_display_locked(
                        task.task_id, display, task.created_at
                    )
                self._connection.execute(
                    _TASK_SCHEDULING_INSERT, self._repositories.queue._scheduling_values(scheduling)
                )
                self._connection.execute(
                    "INSERT INTO automation_definition_occurrences "
                    "(occurrence_id, definition_id, occurrence_at, emitted_at, task_id, "
                    "definition_fingerprint, definition_version, configuration_revision_id, "
                    "configuration_revision_version, configuration_revision_digest, run_mode, "
                    "resource_library_id, source_scope, item_limit, outcome, reason, next_action) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        occurrence.occurrence_id,
                        occurrence.definition_id,
                        occurrence.occurrence_at.isoformat(),
                        occurrence.emitted_at.isoformat(),
                        task.task_id,
                        occurrence.definition_fingerprint,
                        occurrence.definition_version,
                        occurrence.configuration_revision_id,
                        occurrence.configuration_revision_version,
                        occurrence.configuration_revision_digest,
                        occurrence.run_mode.value,
                        occurrence.resource_library_id,
                        occurrence.source_scope,
                        occurrence.item_limit,
                        occurrence.outcome,
                        occurrence.reason,
                        occurrence.next_action,
                    ),
                )
            except BaseException:
                self._connection.rollback()
                raise
            self._connection.commit()
        return ScheduledTaskAdmission(task, scheduling, False)

    def get_latest_automation_definition_occurrence(
        self, definition_id: str
    ) -> AutomationDefinitionOccurrence | None:
        values = self.list_automation_definition_occurrences(definition_id, limit=1)
        return values[0] if values else None

    def list_automation_definition_occurrences(
        self,
        definition_id: str,
        *,
        limit: int | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[AutomationDefinitionOccurrence, ...]:
        if not isinstance(definition_id, str) or not definition_id.strip():
            raise ValueError("automation definition ID is required")
        if limit is not None and (
            isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 101
        ):
            raise ValueError("automation occurrence limit must be between 1 and 100")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        query = (
            "SELECT occurrence.*, occurrence.task_id AS linked_task_id, "
            "NULL AS linked_failure_category "
            "FROM automation_definition_occurrences occurrence "
            "WHERE occurrence.definition_id=?"
        )
        parameters: list[object] = [definition_id]
        reverse = before is not None
        if after is not None:
            timestamp = after[0].isoformat()
            query += " AND (emitted_at < ? OR (emitted_at = ? AND occurrence_id < ?))"
            parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            query += " AND (emitted_at > ? OR (emitted_at = ? AND occurrence_id > ?))"
            parameters.extend((timestamp, timestamp, before[1]))
        query += (
            " ORDER BY emitted_at ASC, occurrence_id ASC"
            if reverse
            else " ORDER BY emitted_at DESC, occurrence_id DESC"
        )
        if limit is not None:
            query += " LIMIT ?"
            parameters.append(limit)
        with self._lock:
            rows = self._connection.execute(query, tuple(parameters)).fetchall()
        values = tuple(self._automation_definition_occurrence(row) for row in rows)
        return tuple(reversed(values)) if reverse else values

    def list_latest_automation_definition_occurrences(
        self, definition_ids: Iterable[str]
    ) -> tuple[AutomationDefinitionOccurrence, ...]:
        """Return one newest occurrence per bounded definition page."""

        values = tuple(definition_ids)
        if len(values) > 10_000:
            raise ValueError("automation definition page is too large")
        if any(not isinstance(value, str) or not value.strip() for value in values):
            raise ValueError("automation definition ID is required")
        if not values:
            return ()
        placeholders = ", ".join("?" for _ in values)
        query = (
            "SELECT occurrence.*, occurrence.task_id AS linked_task_id, "
            "NULL AS linked_failure_category "
            "FROM automation_definition_occurrences occurrence "
            f"WHERE occurrence.definition_id IN ({placeholders}) AND NOT EXISTS ("
            "SELECT 1 FROM automation_definition_occurrences newer "
            "WHERE newer.definition_id=occurrence.definition_id AND ("
            "newer.emitted_at > occurrence.emitted_at OR "
            "(newer.emitted_at = occurrence.emitted_at AND "
            "newer.occurrence_id > occurrence.occurrence_id))) "
            "ORDER BY occurrence.definition_id"
        )
        with self._lock:
            rows = self._connection.execute(query, values).fetchall()
        return tuple(self._automation_definition_occurrence(row) for row in rows)

    def list_automation_definition_due_states(
        self,
        *,
        limit: int | None = None,
        definition_ids: Iterable[str] | None = None,
    ) -> tuple[AutomationDefinitionDueState, ...]:
        if limit is not None and (
            isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 10_000
        ):
            raise ValueError("automation definition due-state limit must be between 1 and 10000")
        query = "SELECT * FROM automation_definition_due_state"
        parameters: tuple[object, ...] = ()
        if definition_ids is not None:
            values = tuple(definition_ids)
            if len(values) > 10_000:
                raise ValueError("automation definition page is too large")
            if any(not isinstance(value, str) or not value.strip() for value in values):
                raise ValueError("automation definition ID is required")
            if not values:
                return ()
            placeholders = ", ".join("?" for _ in values)
            query += f" WHERE definition_id IN ({placeholders})"
            parameters = values
        query += " ORDER BY definition_id"
        if limit is not None:
            query += " LIMIT ?"
            parameters = (*parameters, limit)
        with self._lock:
            rows = self._connection.execute(query, parameters).fetchall()
        return tuple(self._automation_definition_due_state(row) for row in rows)

    @staticmethod
    @staticmethod
    def _automation_definition_due_state(
        row: sqlite3.Row,
    ) -> AutomationDefinitionDueState:
        return AutomationDefinitionDueState(
            row["definition_id"],
            datetime.fromisoformat(row["next_run_at"]),
            datetime.fromisoformat(row["updated_at"]),
            datetime.fromisoformat(row["last_occurrence_at"])
            if row["last_occurrence_at"]
            else None,
            row["last_task_id"],
            row["last_outcome"],
            row["last_reason"],
            row["last_next_action"],
            row["definition_fingerprint"],
        )

    @staticmethod
    def _automation_definition_occurrence(
        row: sqlite3.Row,
    ) -> AutomationDefinitionOccurrence:
        columns = row.keys()
        return AutomationDefinitionOccurrence(
            row["occurrence_id"],
            row["definition_id"],
            datetime.fromisoformat(row["occurrence_at"]),
            datetime.fromisoformat(row["emitted_at"]),
            row["task_id"],
            row["definition_fingerprint"],
            int(row["definition_version"]),
            row["configuration_revision_id"],
            int(row["configuration_revision_version"]),
            row["configuration_revision_digest"],
            AutomationTaskRunMode.parse(row["run_mode"]),
            row["resource_library_id"],
            row["source_scope"],
            int(row["item_limit"]),
            row["outcome"],
            row["reason"],
            row["next_action"],
            row["linked_failure_category"] if "linked_failure_category" in columns else None,
        )
