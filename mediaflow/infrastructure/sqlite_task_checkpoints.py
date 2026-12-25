"""Processing checkpoint and audit reads in runtime SQLite."""

from __future__ import annotations

import sqlite3
from _thread import RLock
from dataclasses import replace
from datetime import datetime
from typing import TYPE_CHECKING

from mediaflow.domain.processing_checkpoint import (
    CheckpointAudit,
    CheckpointBlocker,
    ProcessingCheckpointContext,
)
from mediaflow.domain.recovery import (
    RecoveryRequest,
)
from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    TaskItemStatus,
)
from mediaflow.infrastructure.sqlite_run_queries import (
    files_decision_awaiting_analysis_sql,
    verified_recovery_follow_up_sql,
)

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories


class SQLiteTaskCheckpointRepository:
    """Processing checkpoint and audit reads in runtime SQLite."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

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
        tasks = {row["task_id"]: self._repositories.records._task(row) for row in task_rows}
        results_by_item: dict[str, list[PersistentResultRecord]] = {}
        for row in result_rows:
            results_by_item.setdefault(row["item_id"], []).append(
                self._repositories.records._result(row)
            )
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
            recovery_by_item.setdefault(row["item_id"], []).append(
                self._repositories.recovery._recovery_request(row)
            )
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
            results = tuple(self._repositories.records._result(value) for value in result_rows)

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
            recovery_requests = tuple(
                self._repositories.recovery._recovery_request(value) for value in recovery_rows
            )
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
                verified_recovery_follow_up=self._repositories.operations_reads.has_verified_recovery_follow_up(
                    item_id
                ),
            )

    def _checkpoint_item(self, row: sqlite3.Row) -> PersistentTaskItem:
        item = self._repositories.records._item(row)
        if row["saved_stage"] is not None:
            return replace(item, status=TaskItemStatus.PENDING, stage=row["saved_stage"])
        return item
