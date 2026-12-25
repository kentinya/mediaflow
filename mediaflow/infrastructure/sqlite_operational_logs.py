"""Operational log persistence, paging and retention in runtime SQLite."""

from __future__ import annotations

import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from datetime import datetime

from mediaflow.domain.logging import LogLevel, OperationalLogRecord
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)


class SQLiteOperationalLogRepository:
    """Operational log persistence, paging and retention in runtime SQLite."""

    def __init__(self, connection: sqlite3.Connection, lock: RLock) -> None:
        self._connection = connection
        self._lock = lock

    def append_operational_log(self, value: OperationalLogRecord) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT INTO operational_logs VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    value.log_id,
                    value.occurred_at.isoformat(),
                    int(value.level),
                    value.component,
                    value.event,
                    value.task_id,
                    value.plan_id,
                    value.status,
                ),
            )

    def list_operational_logs(
        self,
        *,
        limit: int,
        minimum_level: LogLevel | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[OperationalLogRecord, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 1000:
            raise ValueError("operational log limit must be between 1 and 1000")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        query = "SELECT * FROM operational_logs"
        parameters: list[object] = []
        predicates: list[str] = []
        reverse = before is not None
        if minimum_level is not None:
            predicates.append("level >= ?")
            parameters.append(int(minimum_level))
        if after is not None:
            timestamp = after[0].isoformat()
            predicates.append("(occurred_at < ? OR (occurred_at = ? AND log_id < ?))")
            parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            predicates.append("(occurred_at > ? OR (occurred_at = ? AND log_id > ?))")
            parameters.extend((timestamp, timestamp, before[1]))
        if predicates:
            query += " WHERE " + " AND ".join(predicates)
        query += (
            " ORDER BY occurred_at ASC, log_id ASC"
            if reverse
            else " ORDER BY occurred_at DESC, log_id DESC"
        )
        query += " LIMIT ?"
        parameters.append(limit)
        with self._lock:
            rows = self._connection.execute(query, tuple(parameters)).fetchall()
        values = tuple(
            OperationalLogRecord(
                row["log_id"],
                datetime.fromisoformat(row["occurred_at"]),
                LogLevel(row["level"]),
                row["component"],
                row["event"],
                row["task_id"],
                row["plan_id"],
                row["status"],
            )
            for row in rows
        )
        return tuple(reversed(values)) if reverse else values

    def list_operational_logs_for_plan(
        self,
        plan_id: str,
        *,
        task_id: str | None = None,
        limit: int = 20,
    ) -> tuple[OperationalLogRecord, ...]:
        """The operational logs of one run's persisted plan, bounded by that run.

        The item evidence read joins through persisted ID columns only — never
        through text, time proximity or a row scan.  A plan ID is *not*
        run-unique: ``_plan_id`` hashes the source/target Storage and paths, so
        two independent attempts at the same source legitimately share one plan
        ID while being distinct Tasks.  Attribution therefore requires the
        calling run's own durable linkage: a row counts only when its persisted
        ``plan_id`` matches AND it already carries this run's persisted Task ID.
        With no run linkage at all, nothing is attributed — history
        that cannot be tied to this run stays unavailable rather than being
        claimed as this item's log.
        """

        if not isinstance(plan_id, str) or not plan_id.strip() or len(plan_id) > 128:
            raise ValueError("operational log plan ID is required")
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 100:
            raise ValueError("operational log plan limit must be between 1 and 100")
        if task_id is None:
            # The reusable plan ID alone is not run evidence.
            return ()
        if not isinstance(task_id, str) or not task_id.strip() or len(task_id) > 128:
            raise ValueError("operational log task ID is invalid")
        predicates = ["plan_id = ?", "task_id = ?"]
        parameters: list[object] = [plan_id, task_id]
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM operational_logs WHERE "
                + " AND ".join(predicates)
                + " ORDER BY occurred_at DESC, log_id DESC LIMIT ?",
                (*parameters, limit),
            ).fetchall()
        return tuple(
            OperationalLogRecord(
                row["log_id"],
                datetime.fromisoformat(row["occurred_at"]),
                LogLevel(row["level"]),
                row["component"],
                row["event"],
                row["task_id"],
                row["plan_id"],
                row["status"],
            )
            for row in rows
        )

    def prune_operational_logs(
        self,
        *,
        before: datetime,
        maximum_records: int,
        expected_active: tuple[str, str] | None = None,
    ) -> int:
        if maximum_records < 1:
            raise ValueError("operational log maximum records must be positive")
        with self._lock, self._connection:
            if expected_active is not None:
                # Serialize the policy check and both deletions with publication.
                self._connection.execute("BEGIN IMMEDIATE")
                if (
                    self._connection.execute(
                        "SELECT 1 FROM managed_configuration_revisions "
                        "WHERE revision_id=? AND digest=? AND status='active'",
                        expected_active,
                    ).fetchone()
                    is None
                ):
                    return 0
            aged = self._connection.execute(
                "DELETE FROM operational_logs WHERE occurred_at < ?", (before.isoformat(),)
            ).rowcount
            excess = self._connection.execute(
                "DELETE FROM operational_logs WHERE log_id IN ("
                "SELECT log_id FROM operational_logs ORDER BY occurred_at DESC, log_id DESC "
                "LIMIT -1 OFFSET ?)",
                (maximum_records,),
            ).rowcount
        return aged + excess
