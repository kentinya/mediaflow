"""Recovery requests, preparations and Task recovery settlement in runtime SQLite."""

from __future__ import annotations

import json
import sqlite3
from _thread import RLock
from dataclasses import replace
from datetime import datetime
from typing import TYPE_CHECKING

from mediaflow.domain.manual_ignore import (
    ManualIgnoreCandidate,
    ManualIgnoreDecision,
    ManualReviewKind,
)
from mediaflow.domain.manual_recovery import (
    ManualRecoveryPreparation,
    ManualRecoveryPreparationStatus,
)
from mediaflow.domain.media_discovery import (
    DiscoveryStatus,
    discovery_completed_without_primary_sources,
    discovery_material_refusal,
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
    PersistentTaskStatus,
    TaskItemStatus,
    task_work_status,
)
from mediaflow.domain.task_retry import TaskRetryBatchRequest, TaskRetryRequestDecision
from mediaflow.domain.task_scheduling import (
    TaskQueueState,
    TaskSchedulingError,
)
from mediaflow.infrastructure.sqlite_manual_execution import (
    _canonical_json,
)
from mediaflow.infrastructure.sqlite_task_queue import (
    _SETTLED_ITEM_STATUS_VALUES,
)
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_SCHEDULED_PUBLICATION_UPDATE,
)

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories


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


class SQLiteTaskRecoveryRepository:
    """Recovery requests, preparations and Task recovery settlement in runtime SQLite."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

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
        return tuple(self._repositories.records._item(row) for row in rows)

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

                context = self._repositories.checkpoints._get_processing_checkpoint_context_locked(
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

        state = self._repositories.queue._scheduled_state_locked(task_id)
        if state is None or state.queue_state is not TaskQueueState.WAITING_HUMAN:
            return False
        if state.claim_token is not None or state.control_request is not None:
            return False
        if state.mutation_in_flight:
            return False
        rows = self._connection.execute(
            "SELECT * FROM task_items WHERE task_id=?", (task_id,)
        ).fetchall()
        items = tuple(self._repositories.records._item(row) for row in rows)
        if not items or any(item.status not in SETTLED_ITEM_STATUSES for item in items):
            return False
        self._repositories.queue._refresh_task_item_counts_locked(task_id)
        task_row = self._connection.execute(
            "SELECT * FROM tasks WHERE task_id=?", (task_id,)
        ).fetchone()
        if task_row is None:
            return False
        updated = replace(
            self._repositories.records._task(task_row),
            status=task_work_status(items),
            updated_at=now,
            completed_at=now,
        )
        self._repositories.queue._require_scheduled_authority_locked(updated)
        self._connection.execute(
            _TASK_SCHEDULED_PUBLICATION_UPDATE,
            self._repositories.queue._scheduled_publication_values(updated),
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
            self._repositories.queue._publish_settled_task(task_id)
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
            discovery = self._repositories.discovery._load_media_discovery_locked(discovery_id)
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
        material_refusal = (
            discovery.status is DiscoveryStatus.PARTIAL_SUCCESS
            and discovery_material_refusal(discovery.progress) is not None
        )
        if not material_refusal and not discovery_completed_without_primary_sources(discovery):
            return False
        state = self._repositories.queue._scheduled_state_locked(task_id)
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
        task = self._repositories.records._task(task_row)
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
            error="preparation_scope_incomplete" if material_refusal else task.error,
        )
        self._repositories.queue._require_scheduled_authority_locked(updated)
        self._connection.execute(
            _TASK_SCHEDULED_PUBLICATION_UPDATE,
            self._repositories.queue._scheduled_publication_values(updated),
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
                self._repositories.records._item(row),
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
