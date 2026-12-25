"""Exact organizing execution admission, authorization and item outcomes."""

from __future__ import annotations

import hashlib
import json
import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from dataclasses import replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING
from uuid import uuid4

from mediaflow.domain.api_tokens import (
    ApiTokenAdmissionError,
)
from mediaflow.domain.manual_execution import (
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
from mediaflow.domain.manual_organize import (
    ManualChoice,
    ManualIntentItemStatus,
    ManualIntentStatus,
    ManualSourceIdentity,
)
from mediaflow.domain.manual_recovery import (
    ManualRecoveryPreparationStatus,
)
from mediaflow.domain.manual_safety import (
    redact_manual_text,
    redact_manual_value,
)
from mediaflow.domain.security import ApiPermission
from mediaflow.domain.source_evidence import (
    stored_source_version_evidence,
)
from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    RunDisplayContext,
    TaskItemStatus,
)
from mediaflow.domain.task_scheduling import (
    SHARED_TASK_CAPACITY_FULL_MESSAGE,
    TaskClaimFence,
    TaskClaimFenceLost,
    TaskControl,
    TaskItemPublication,
    TaskMachineStage,
    TaskQueueFull,
    TaskQueueState,
    TaskSchedulingBypass,
    TaskSchedulingError,
    require_capacity,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)
from mediaflow.infrastructure.sqlite_task_queue import (
    _KERNEL_BOUNDARY_CLEARING_CERTAINTIES,
    _SETTLED_ITEM_STATUS_VALUES,
    _SETTLED_TASK_FLOW_STATUS_VALUES,
)
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_INSERT,
    _TASK_ITEM_UPSERT,
    _TASK_SCHEDULED_PUBLICATION_UPDATE,
)
from mediaflow.infrastructure.sqlite_token_authority import require_live_api_token

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
LEGACY_LOCK_OWNER_TOKEN = "legacy-owner-generation"


def _canonical_json(value: object) -> str:
    """Compare persisted JSON values without allowing formatting to affect identity."""

    parsed = json.loads(value) if isinstance(value, str) else value
    return json.dumps(parsed, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _fingerprint_json(value: object) -> str:
    return hashlib.sha256(_canonical_json(value).encode("utf-8")).hexdigest()


def _safe_json_object(raw: object) -> dict[str, object]:
    """A decoded persisted JSON object, or empty when it is missing/invalid."""

    if not isinstance(raw, str) or not raw.strip():
        return {}
    try:
        value = json.loads(raw)
    except (ValueError, TypeError):
        return {}
    return value if isinstance(value, dict) else {}


class SQLiteManualExecutionRepository:
    """Exact organizing execution admission, authorization and item outcomes."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

    # Exact manual execution persistence deliberately reuses the existing
    # tasks/task_items/task_results tables.  These small companion tables hold
    # only the immutable Preview binding and the operation evidence needed to
    # explain that Task after a restart.
    def create_manual_execution_authorization(
        self, authorization: ManualExecutionAuthorization
    ) -> None:
        if authorization.status is not ManualExecutionAuthorizationStatus.ACTIVE:
            raise ValueError("manual execution authorization must start active")
        audit = ManualExecutionAuthorizationAudit(
            str(uuid4()),
            authorization.authorization_id,
            "issued",
            authorization.created_at,
            authorization.actor,
            None,
            {"itemCount": len(authorization.scope)},
        )
        with self._lock, self._connection:
            self._connection.execute(
                """INSERT INTO manual_execution_authorizations (
                    authorization_id, preview_id, intent_id, intent_version,
                    configuration_snapshot_id, configuration_snapshot_digest, actor,
                    permission, confirmation, allow_overwrite, allow_source_cleanup,
                    scope_json, created_at, expires_at, status, consumed_at,
                    execution_id, note
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                self._manual_execution_authorization_values(authorization),
            )
            self._insert_manual_execution_authorization_audit(audit)

    def get_manual_execution_authorization(
        self, authorization_id: str
    ) -> ManualExecutionAuthorization | None:
        if not isinstance(authorization_id, str) or not authorization_id.strip():
            raise ValueError("manual execution authorization ID is required")
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM manual_execution_authorizations WHERE authorization_id=?",
                (authorization_id,),
            ).fetchone()
        return self._manual_execution_authorization(row) if row else None

    def list_manual_execution_authorizations(
        self, *, limit: int = 100
    ) -> tuple[ManualExecutionAuthorization, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("manual execution authorization limit must be between 1 and 500")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM manual_execution_authorizations "
                "ORDER BY created_at DESC, authorization_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return tuple(self._manual_execution_authorization(row) for row in rows)

    def list_manual_execution_authorizations_for_preview(
        self, preview_id: str, *, limit: int = 100
    ) -> tuple[ManualExecutionAuthorization, ...]:
        self._validate_manual_discovery_limit(limit, "manual execution authorization")
        self._validate_manual_discovery_id(preview_id, "manual Preview ID")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM manual_execution_authorizations WHERE preview_id=? "
                "ORDER BY created_at DESC, authorization_id DESC LIMIT ?",
                (preview_id, limit),
            ).fetchall()
        return tuple(self._manual_execution_authorization(row) for row in rows)

    def list_manual_execution_authorizations_for_intent(
        self, intent_id: str, *, limit: int = 100
    ) -> tuple[ManualExecutionAuthorization, ...]:
        self._validate_manual_discovery_limit(limit, "manual execution authorization")
        self._validate_manual_discovery_id(intent_id, "manual intent ID")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM manual_execution_authorizations WHERE intent_id=? "
                "ORDER BY created_at DESC, authorization_id DESC LIMIT ?",
                (intent_id, limit),
            ).fetchall()
        return tuple(self._manual_execution_authorization(row) for row in rows)

    def list_manual_executions_for_preview(
        self, preview_id: str, *, limit: int = 100
    ) -> tuple[ManualExecution, ...]:
        self._validate_manual_discovery_limit(limit, "manual execution")
        self._validate_manual_discovery_id(preview_id, "manual Preview ID")
        return self._list_manual_executions_by_column("preview_id", preview_id, limit)

    def list_manual_executions_for_intent(
        self, intent_id: str, *, limit: int = 100
    ) -> tuple[ManualExecution, ...]:
        self._validate_manual_discovery_limit(limit, "manual execution")
        self._validate_manual_discovery_id(intent_id, "manual intent ID")
        return self._list_manual_executions_by_column("intent_id", intent_id, limit)

    def list_manual_executions_for_task(
        self, task_id: str, *, limit: int = 100
    ) -> tuple[ManualExecution, ...]:
        self._validate_manual_discovery_limit(limit, "manual execution")
        self._validate_manual_discovery_id(task_id, "Task ID")
        return self._list_manual_executions_by_column("task_id", task_id, limit)

    def list_manual_execution_item_ids_for_intent(self, intent_id: str) -> tuple[str, ...]:
        """Every intent item ID any durable manual execution already admitted.

        This is the durable authority for the RO-2 promise that an already
        admitted item never re-enters a *new* preparation.  The union spans
        every execution of the intent, including superseded ones, so a finished,
        failed or still-queued execution all keep their reviewed item out of a
        fresh creation scope without guessing from a truncated recent list or
        from whether the source file still exists.
        """

        self._validate_manual_discovery_id(intent_id, "manual intent ID")
        with self._lock:
            rows = self._connection.execute(
                "SELECT DISTINCT item_id FROM manual_execution_items WHERE intent_id=? "
                "ORDER BY item_id",
                (intent_id,),
            ).fetchall()
        return tuple(row["item_id"] for row in rows)

    def list_manual_executions_for_task_item(
        self, task_id: str, task_item_id: str, *, limit: int = 100
    ) -> tuple[ManualExecution, ...]:
        self._validate_manual_discovery_limit(limit, "manual execution")
        self._validate_manual_discovery_id(task_id, "Task ID")
        self._validate_manual_discovery_id(task_item_id, "TaskItem ID")
        with self._lock:
            rows = self._connection.execute(
                "SELECT DISTINCT execution_id FROM manual_execution_items "
                "WHERE task_id=? AND task_item_id=? "
                "ORDER BY updated_at DESC, execution_id DESC LIMIT ?",
                (task_id, task_item_id, limit),
            ).fetchall()
        return self._load_manual_executions_by_id(rows)

    def list_manual_executions_for_source(
        self, storage_id: str, path: str, *, limit: int = 100
    ) -> tuple[ManualExecution, ...]:
        self._validate_manual_discovery_limit(limit, "manual execution")
        self._validate_manual_discovery_id(storage_id, "storage ID")
        if not isinstance(path, str) or not path.strip() or "\x00" in path:
            raise ValueError("source path is required")
        with self._lock:
            rows = self._connection.execute(
                "SELECT DISTINCT e.execution_id FROM manual_executions e "
                "JOIN manual_execution_items i ON i.execution_id=e.execution_id "
                "JOIN task_items t ON t.item_id=i.task_item_id AND t.task_id=i.task_id "
                "WHERE t.storage_id=? AND t.source_path=? "
                "ORDER BY e.updated_at DESC, e.execution_id DESC LIMIT ?",
                (storage_id, path, limit),
            ).fetchall()
        return self._load_manual_executions_by_id(rows)

    def _list_manual_executions_by_column(
        self, column: str, value: str, limit: int
    ) -> tuple[ManualExecution, ...]:
        if column not in {"preview_id", "intent_id", "task_id"}:
            raise ValueError("unsupported manual execution discovery relation")
        with self._lock:
            rows = self._connection.execute(
                f"SELECT execution_id FROM manual_executions WHERE {column}=? "
                "ORDER BY updated_at DESC, execution_id DESC LIMIT ?",
                (value, limit),
            ).fetchall()
        return self._load_manual_executions_by_id(rows)

    def _load_manual_executions_by_id(self, rows) -> tuple[ManualExecution, ...]:
        values = []
        for row in rows:
            value = self.get_manual_execution(row["execution_id"])
            if value is not None:
                values.append(value)
        return tuple(values)

    @staticmethod
    def _validate_manual_discovery_limit(limit: int, resource: str) -> None:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError(f"{resource} discovery limit must be between 1 and 500")

    @staticmethod
    def _validate_manual_discovery_id(value: str, label: str) -> None:
        if not isinstance(value, str) or not value.strip() or "\x00" in value:
            raise ValueError(f"{label} is required")

    def list_manual_execution_authorization_audit(
        self, authorization_id: str
    ) -> tuple[ManualExecutionAuthorizationAudit, ...]:
        if not isinstance(authorization_id, str) or not authorization_id.strip():
            raise ValueError("manual execution authorization ID is required")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM manual_execution_authorization_audit "
                "WHERE authorization_id=? ORDER BY occurred_at, audit_id",
                (authorization_id,),
            ).fetchall()
        return tuple(self._manual_execution_authorization_audit(row) for row in rows)

    def expire_manual_execution_authorizations(self, now: datetime) -> int:
        if now.tzinfo is None:
            raise ValueError("manual execution authorization expiry timestamp needs timezone")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                rows = self._connection.execute(
                    "SELECT authorization_id, actor FROM manual_execution_authorizations "
                    "WHERE status=? AND expires_at<=?",
                    (ManualExecutionAuthorizationStatus.ACTIVE.value, now.isoformat()),
                ).fetchall()
                for row in rows:
                    cursor = self._connection.execute(
                        "UPDATE manual_execution_authorizations SET status=? "
                        "WHERE authorization_id=? AND status=?",
                        (
                            ManualExecutionAuthorizationStatus.EXPIRED.value,
                            row["authorization_id"],
                            ManualExecutionAuthorizationStatus.ACTIVE.value,
                        ),
                    )
                    if cursor.rowcount == 1:
                        self._insert_manual_execution_authorization_audit(
                            ManualExecutionAuthorizationAudit(
                                str(uuid4()),
                                row["authorization_id"],
                                "expired",
                                now,
                                row["actor"],
                                None,
                                {"reason": "ttl_expired"},
                            )
                        )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return len(rows)

    def revoke_manual_execution_authorization(
        self,
        authorization_id: str,
        now: datetime,
        *,
        actor: str | None = None,
        reason: str = "request_rejected",
    ) -> bool:
        """Revoke one still-active one-shot authority that will never be consumed.

        A server-held admission boundary that created authority for an action
        which failed before admission must not leave a live execution
        credential behind; only an ``active`` record can be revoked.
        """

        if not isinstance(authorization_id, str) or not authorization_id.strip():
            raise ValueError("manual execution authorization ID is required")
        if now.tzinfo is None:
            raise ValueError("manual execution authorization revocation needs timezone")
        bounded_reason = redact_manual_text(reason, limit=120)
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                cursor = self._connection.execute(
                    "UPDATE manual_execution_authorizations SET status=? "
                    "WHERE authorization_id=? AND status=?",
                    (
                        ManualExecutionAuthorizationStatus.REVOKED.value,
                        authorization_id,
                        ManualExecutionAuthorizationStatus.ACTIVE.value,
                    ),
                )
                if cursor.rowcount != 1:
                    self._connection.rollback()
                    return False
                self._insert_manual_execution_authorization_audit(
                    ManualExecutionAuthorizationAudit(
                        str(uuid4()),
                        authorization_id,
                        "revoked",
                        now,
                        actor,
                        None,
                        {"reason": bounded_reason},
                    )
                )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return True

    def _assert_files_preparation_live_locked(
        self, intent_id: str, adopt_task_id: str | None
    ) -> None:
        """Refuse an admission whose linked Files organizing flow has ended.

        PATCH-20261109-3: a Files selection admits its durable organizing Task
        with the discovery, and the confirmation of its summary adopts exactly
        that Task.  This is the deciding-transaction fence for the B3-02 race:
        the flow can settle after the application boundary's pre-read and
        before this transaction commits, at which point the adoption look-up
        returns ``None`` and the plain intent path would mint a second Task
        beside the ended one.  Inside this ``BEGIN IMMEDIATE`` transaction the
        exact link is re-read:

        * no discovery bound to the intent, or one without an organizing Task
          (an analysis-only run) — the ordinary unlinked/new-Task admission is
          untouched;
        * a settled linked Task — the same bounded ``preparation_flow_ended``
          refusal the application boundary uses, keeping recorded evidence;
        * a live linked Task the adoption did not reconnect to (a foreign
          principal or pin) — refused instead of creating second work from
          this summary.
        """

        row = self._connection.execute(
            "SELECT organize_task_id FROM media_discoveries WHERE intent_id=? "
            "ORDER BY created_at DESC, discovery_id DESC LIMIT 1",
            (intent_id,),
        ).fetchone()
        if row is None:
            return
        linked_task_id = row["organize_task_id"]
        if not isinstance(linked_task_id, str) or not linked_task_id:
            return
        task = self._connection.execute(
            "SELECT status FROM tasks WHERE task_id=?", (linked_task_id,)
        ).fetchone()
        if task is None:
            raise ManualExecutionError(
                "this summary's linked organizing Task is unavailable; nothing was admitted",
                code="admission_changed",
                status=409,
                next_action=(
                    "inspect the run in the Task Center, then start a fresh organize "
                    "from the Files selection"
                ),
                details={"taskId": linked_task_id},
            )
        if task["status"] in _SETTLED_TASK_FLOW_STATUS_VALUES:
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
                details={"taskId": linked_task_id, "flowStatus": task["status"]},
            )
        if adopt_task_id != linked_task_id:
            raise ManualExecutionError(
                "this Files summary belongs to an organizing Task it cannot "
                "reconnect to here; a separate Task cannot be created from it",
                code="admission_changed",
                status=409,
                next_action=(
                    "start a fresh organize from this operator's Files selection; "
                    "the original Task keeps its recorded work"
                ),
                details={"taskId": linked_task_id},
            )

    def admit_manual_execution(
        self,
        authorization: ManualExecutionAuthorization,
        execution: ManualExecution,
        items: tuple[ManualExecutionItem, ...],
        locks: tuple[tuple[str, str], ...],
        now: datetime,
        *,
        display: RunDisplayContext | None = None,
        preparation_id: str | None = None,
        checkpoint_projector=None,
        adopt_task_id: str | None = None,
        scheduling_capacity: int | None = None,
    ) -> ManualExecution:
        """Atomically consume exact authority, create Task scope, and fence paths.

        When the admitting producer supplies bounded display evidence, the
        ``operations_run_display`` row commits inside this same transaction:
        a newly admitted manual Organize run always carries its historical
        business identity for the unified Operations inventory.

        When ``preparation_id`` names one still-``prepared`` recovery summary,
        that summary is linked to this execution and its consumed authority
        inside the same transaction.  A summary therefore never appears
        confirmed without a durable execution, and an admission can never leave
        an unlinked prepared summary behind.
        """

        if not items or tuple(item.item_id for item in items) != execution.selected_item_ids:
            raise ValueError("manual execution items do not match selected scope")
        if execution.authorization_id != authorization.authorization_id:
            raise ValueError("manual execution authorization identity does not match")
        if now.tzinfo is None:
            raise ValueError("manual execution admission timestamp needs timezone")
        lock_values = tuple(
            sorted(
                {
                    (storage_id, self._repositories.records._lock_path(path))
                    for storage_id, path in locks
                }
            )
        )
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                try:
                    require_live_api_token(
                        self._connection,
                        execution.actor,
                        ApiPermission.MANAGE_MANUAL_ORGANIZE,
                        ApiPermission.EXECUTE_MANUAL_ORGANIZE,
                        known_actor=True,
                    )
                except ApiTokenAdmissionError as error:
                    raise ManualExecutionError(
                        str(error),
                        code=error.code,
                        status=error.status,
                        next_action="use a current credential to review and confirm the summary",
                    ) from error
                auth_row = self._connection.execute(
                    "SELECT * FROM manual_execution_authorizations WHERE authorization_id=?",
                    (authorization.authorization_id,),
                ).fetchone()
                if auth_row is None:
                    raise ManualExecutionError(
                        "manual execution authorization was not found",
                        code="authorization_not_found",
                        status=404,
                    )
                stored = self._manual_execution_authorization(auth_row)
                if stored.status is ManualExecutionAuthorizationStatus.CONSUMED:
                    raise ManualExecutionError(
                        f"manual execution authorization is {stored.status.value}",
                        code="authorization_consumed",
                        next_action="inspect the linked execution; this authority cannot be reused",
                    )
                if stored != authorization:
                    raise ManualExecutionError(
                        "manual execution authorization binding changed",
                        code="authorization_changed",
                        next_action="reload the authorization and inspect its durable state",
                    )
                if stored.expires_at <= now:
                    self._connection.execute(
                        "UPDATE manual_execution_authorizations SET status=? "
                        "WHERE authorization_id=? AND status=?",
                        (
                            ManualExecutionAuthorizationStatus.EXPIRED.value,
                            stored.authorization_id,
                            ManualExecutionAuthorizationStatus.ACTIVE.value,
                        ),
                    )
                    self._insert_manual_execution_authorization_audit(
                        ManualExecutionAuthorizationAudit(
                            str(uuid4()),
                            stored.authorization_id,
                            "expired",
                            now,
                            stored.actor,
                            None,
                            {"reason": "ttl_expired"},
                        )
                    )
                    raise ManualExecutionError(
                        "manual execution authorization is expired",
                        code="authorization_expired",
                        next_action="request a fresh exact Preview and authorization",
                    )

                preview = self._connection.execute(
                    "SELECT * FROM manual_previews WHERE preview_id=?",
                    (execution.preview_id,),
                ).fetchone()
                if (
                    preview is None
                    or not bool(preview["current"])
                    or preview["intent_id"] != execution.intent_id
                    or int(preview["intent_version"]) != execution.intent_version
                    or preview["configuration_snapshot_id"] != execution.configuration_snapshot_id
                    or preview["configuration_snapshot_digest"]
                    != execution.configuration_snapshot_digest
                ):
                    raise ManualExecutionError(
                        "the reviewed Preview is no longer current",
                        code="preview_stale",
                        next_action="reload the manual intent and request a fresh Preview",
                    )
                if preparation_id is not None:
                    # The summary's own version fence is checked BEFORE any
                    # TaskItem is written: an adopted confirmation reuses the
                    # source Task's durable item identity, so the projection
                    # must see the item exactly as the operator reviewed it.
                    # The guarded link update itself stays at the end of this
                    # transaction, so the summary is never confirmed without
                    # the durable execution it names.
                    preparation = self._connection.execute(
                        "SELECT * FROM manual_recovery_preparations "
                        "WHERE preparation_id=? AND status=? AND current=1",
                        (
                            preparation_id,
                            ManualRecoveryPreparationStatus.PREPARED.value,
                        ),
                    ).fetchone()
                    if preparation is None:
                        raise ManualExecutionError(
                            "the recovery plan summary changed before confirmation",
                            code="preparation_stale",
                            next_action="reload the current plan summary and confirm again",
                        )
                    context = (
                        self._repositories.checkpoints._get_processing_checkpoint_context_locked(
                            preparation["source_item_id"], result_limit=32, audit_limit=64
                        )
                    )
                    if context is None:
                        raise ManualExecutionError(
                            "the original recovery item is unavailable",
                            code="stale_checkpoint",
                            next_action="reload the current item and prepare a fresh summary",
                        )
                    if checkpoint_projector is None:
                        from mediaflow.application.processing_checkpoint import (
                            ProcessingCheckpointService,
                        )

                        current = ProcessingCheckpointService(self)._project(context)
                    else:
                        current = checkpoint_projector(context)
                    if (
                        context.item.task_id != preparation["source_task_id"]
                        or current.checkpoint_version != preparation["checkpoint_version"]
                    ):
                        raise ManualExecutionError(
                            "the item changed after the summary was prepared",
                            code="stale_checkpoint",
                            next_action="reload the current item and prepare a fresh summary",
                            details={"currentCheckpointVersion": current.checkpoint_version},
                        )
                intent = self._connection.execute(
                    "SELECT status, version, configuration_snapshot_id, "
                    "configuration_snapshot_digest FROM manual_intents WHERE intent_id=?",
                    (execution.intent_id,),
                ).fetchone()
                if (
                    intent is None
                    or intent["status"] != ManualIntentStatus.OPEN.value
                    or int(intent["version"]) != execution.intent_version
                    or intent["configuration_snapshot_id"] != execution.configuration_snapshot_id
                    or intent["configuration_snapshot_digest"]
                    != execution.configuration_snapshot_digest
                ):
                    raise ManualExecutionError(
                        "the manual intent is no longer the reviewed open intent",
                        code="intent_stale",
                        next_action="reload the intent and request a fresh Preview",
                    )
                # PATCH-20261109-3/B3-02: a Files summary may only reconnect to
                # the exact organizing Task it was admitted with, judged inside
                # this same transaction.  The application boundary read the link
                # before admission, but the flow can settle in between (another
                # concurrent read publishes its failure), and the adoption
                # look-up then answers "none" — which must never fall through
                # to the ordinary new-Task branch of an unlinked intent.
                self._assert_files_preparation_live_locked(execution.intent_id, adopt_task_id)
                scope_by_id = {value.item_id: value for value in authorization.scope}
                for item in items:
                    scope = scope_by_id.get(item.item_id)
                    if scope is None:
                        raise ManualExecutionError(
                            "execution contains an item outside its authorization scope",
                            code="scope_changed",
                        )
                    preview_item = self._connection.execute(
                        "SELECT * FROM manual_preview_items WHERE preview_id=? AND item_id=?",
                        (execution.preview_id, item.item_id),
                    ).fetchone()
                    current_item = self._connection.execute(
                        "SELECT * FROM manual_intent_items WHERE intent_id=? AND item_id=?",
                        (execution.intent_id, item.item_id),
                    ).fetchone()
                    if (
                        preview_item is None
                        or current_item is None
                        or not bool(preview_item["current"])
                        or preview_item["status"] != "previewed"
                        or int(preview_item["item_version"]) != scope.item_version
                        or preview_item["source_fingerprint"] != scope.source_fingerprint
                        or preview_item["plan_fingerprint"] != scope.plan_fingerprint
                        or _canonical_json(preview_item["source_json"])
                        != _canonical_json(scope.source.document())
                        or _canonical_json(preview_item["choice_json"])
                        != _canonical_json(scope.choice.document())
                        or preview_item["plan_json"] is None
                        or preview_item["plan_fingerprint"]
                        != _fingerprint_json(preview_item["plan_json"])
                        or _canonical_json(preview_item["plan_json"]) != _canonical_json(item.plan)
                        or int(current_item["version"]) != scope.item_version
                        or current_item["status"] != ManualIntentItemStatus.READY.value
                        or current_item["source_path"] != scope.source.path
                        or current_item["storage_id"] != scope.source.storage_id
                        or _canonical_json(current_item["choice_json"])
                        != _canonical_json(scope.choice.document())
                    ):
                        raise ManualExecutionError(
                            "a reviewed Preview item changed before admission",
                            code="item_stale",
                            next_action="request a fresh Preview for the affected item",
                            details={"itemId": item.item_id},
                        )
                    existing = self._connection.execute(
                        "SELECT 1 FROM manual_execution_items WHERE preview_id=? AND item_id=?",
                        (execution.preview_id, item.item_id),
                    ).fetchone()
                    if existing is not None:
                        raise ManualExecutionError(
                            "this Preview item was already admitted",
                            code="duplicate_execution",
                            next_action="inspect the existing durable execution",
                            details={"itemId": item.item_id},
                        )
                    if adopt_task_id is not None:
                        # A previous explicit confirmation of this same Task may
                        # already have been superseded by newer confirmed work
                        # on this exact source (AC-23).  The older owner never
                        # re-admits the handed-off source: its recorded
                        # outcome stays, and the newer Task keeps the file.
                        superseded = self._connection.execute(
                            "SELECT superseded_by_task_id FROM task_items "
                            "WHERE task_id=? AND storage_id=? AND source_path=?",
                            (adopt_task_id, item.source.storage_id, item.source.path),
                        ).fetchone()
                        if superseded is not None and superseded["superseded_by_task_id"]:
                            raise ManualExecutionError(
                                "this source was handed off to a newer confirmed "
                                "organizing request and is no longer this Task's work",
                                code="source_superseded",
                                next_action=(
                                    "inspect the newer Task that took over this source; "
                                    "this recorded outcome stays unchanged"
                                ),
                                details={"itemId": item.item_id},
                            )

                # Slice 47 AC-23: every explicitly confirmed source whose latest
                # applicable formal outcome is failed/partial takes the file
                # over from its unfinished previous owner inside this same
                # transaction — before the slot check below, so a released slot
                # is immediately usable by this very confirmation.  Sources
                # still queued/processing without a terminal outcome are never
                # touched; their exact file locks below keep the mutex.
                for item in items:
                    self._repositories.ownership._hand_off_superseded_source_owner_locked(
                        item.source.storage_id,
                        item.source.path,
                        item.source.path,
                        item.source.resource_library_id,
                        source_fingerprint=item.source.fingerprint,
                        source_version=stored_source_version_evidence(
                            item.source.fingerprint_evidence
                        ),
                        successor_task_id=execution.task_id,
                        now=now,
                    )

                for storage_id, path in lock_values:
                    try:
                        # Named columns keep this insert independent of the
                        # physical layout of an upgraded file_locks table.
                        # The manual execution path never takes over a live
                        # claim, so its rows keep the conservative legacy owner
                        # identity and remain exactly releasable at Task level.
                        self._connection.execute(
                            "INSERT INTO file_locks "
                            "(storage_id, path, task_id, acquired_at, owner_token) "
                            "VALUES (?, ?, ?, ?, ?)",
                            (
                                storage_id,
                                path,
                                execution.task_id,
                                now.isoformat(),
                                LEGACY_LOCK_OWNER_TOKEN,
                            ),
                        )
                    except sqlite3.IntegrityError as error:
                        raise ManualExecutionError(
                            "one or more reviewed paths are already being processed",
                            code="concurrent_execution",
                            next_action=(
                                "wait for the other Task to finish, then request a fresh Preview"
                            ),
                        ) from error

                task = PersistentTask(
                    execution.task_id,
                    "manual_organize",
                    PersistentTaskStatus.RUNNING,
                    True,
                    execution.created_at,
                    now,
                    execution.created_at,
                    None,
                    len(items),
                    0,
                    0,
                    None,
                    None,
                    len(items),
                    execution.configuration_snapshot_id,
                    execution.configuration_snapshot_digest,
                )
                if adopt_task_id is not None:
                    # RO-2/B46.3-01: this execution settles the organizing Task the
                    # Files selection already admitted.  The row must still be the
                    # exact unfinished Task of this pin, or the adoption is refused
                    # and the whole admission rolls back: adopting a settled or
                    # foreign Task would rewrite another run's history.
                    existing = self._connection.execute(
                        "SELECT status, command, configuration_snapshot_id, "
                        "configuration_snapshot_digest FROM tasks WHERE task_id=?",
                        (adopt_task_id,),
                    ).fetchone()
                    if (
                        existing is None
                        or existing["status"]
                        in {
                            PersistentTaskStatus.COMPLETED.value,
                            PersistentTaskStatus.COMPLETED.value,
                            PersistentTaskStatus.FAILED.value,
                            PersistentTaskStatus.CANCELLED.value,
                        }
                        or existing["configuration_snapshot_id"]
                        != execution.configuration_snapshot_id
                        or existing["configuration_snapshot_digest"]
                        != execution.configuration_snapshot_digest
                    ):
                        raise ManualExecutionError(
                            "the admitted organizing work is no longer adoptable",
                            code="admission_changed",
                            next_action=(
                                "reopen the Files organizing work and request a fresh summary"
                            ),
                        )
                    scheduling = self._repositories.queue._scheduled_state_locked(adopt_task_id)
                    # A kernel-managed Task is published RUNNING by its Worker's
                    # own `begin_work` boundary under the claim; the admission
                    # only re-registers the queued machine work.  A legacy Task
                    # keeps entering RUNNING here because its synchronous path
                    # has no separate Worker boundary.
                    adopted_status = (
                        PersistentTaskStatus.PENDING
                        if scheduling is not None
                        else PersistentTaskStatus.RUNNING
                    )
                    self._connection.execute(
                        "UPDATE tasks SET status=?, execute_authorized=1, updated_at=?, "
                        "started_at=COALESCE(started_at, ?), total_items=?, "
                        "completed_items=0, failed_items=0, error=NULL "
                        "WHERE task_id=?",
                        (
                            adopted_status.value,
                            now.isoformat(),
                            now.isoformat(),
                            len(items),
                            adopt_task_id,
                        ),
                    )
                    if scheduling is not None:
                        # A kernel-admitted Task holds zero slots while it waits
                        # for a human.  The explicit confirmation consumes its
                        # exact authority and re-registers the machine work in
                        # this same transaction, after an atomic capacity check.
                        # A full queue rolls the whole admission back, so the
                        # one-shot authorization and the saved selection remain.
                        if scheduling.control_request is TaskControl.CANCEL:
                            raise ManualExecutionError(
                                "the organizing Task already accepted cancellation",
                                code="task_cancelled",
                                next_action="start a fresh organizing request; this Task is final",
                            )
                        if scheduling.queue_state is not TaskQueueState.WAITING_HUMAN:
                            raise ManualExecutionError(
                                "the organizing Task is not waiting for this confirmation",
                                code="task_not_waiting",
                                next_action="reload the Task and inspect its current stage",
                            )
                        if scheduling_capacity is None:
                            raise ManualExecutionError(
                                "the system Task scheduling capacity is unavailable",
                                code="execution_unavailable",
                                status=503,
                                next_action="restore the configured Worker capacity and retry",
                            )
                        require_capacity(scheduling_capacity)
                        if (
                            self._repositories.queue._scheduled_capacity_use_locked()
                            >= scheduling_capacity
                        ):
                            raise TaskQueueFull(SHARED_TASK_CAPACITY_FULL_MESSAGE)
                        self._connection.execute(
                            """UPDATE task_scheduling
                            SET queue_state=?, machine_stage=?, queue_eligible_at=?,
                                claim_generation=claim_generation+1, claim_token=NULL,
                                claim_worker_id=NULL, claimed_at=NULL, claim_expires_at=NULL,
                                heartbeat_at=NULL, control_request=NULL,
                                control_requested_at=NULL, control_acknowledged_at=NULL,
                                updated_at=?
                            WHERE task_id=?""",
                            (
                                TaskQueueState.QUEUED.value,
                                TaskMachineStage.EXECUTION.value,
                                None,
                                now.isoformat(),
                                adopt_task_id,
                            ),
                        )
                    if (
                        display is not None
                        and not self._connection.execute(
                            "SELECT 1 FROM operations_run_display WHERE task_id=?", (adopt_task_id,)
                        ).fetchone()
                    ):
                        # The adopted Task's own admission display is its durable
                        # identity evidence (for example an automatic Task's
                        # definition origin).  A subset confirmation continues
                        # that same work and must never rewrite it.
                        self._repositories.records._insert_run_display_locked(
                            adopt_task_id, display, execution.created_at
                        )
                else:
                    self._connection.execute(
                        _TASK_INSERT, self._repositories.records._task_values(task)
                    )
                    if display is not None:
                        self._repositories.records._insert_run_display_locked(
                            task.task_id, display, execution.created_at
                        )
                self._connection.execute(
                    """INSERT INTO manual_executions (
                        execution_id, preview_id, intent_id, authorization_id, task_id,
                        actor, intent_version, configuration_snapshot_id,
                        configuration_snapshot_digest, selected_item_ids_json,
                        unselected_item_ids_json, status, next_action, error,
                        allow_overwrite, allow_source_cleanup, created_at, updated_at,
                        completed_at, worker_id, claim_token, claimed_at,
                        claim_expires_at, attempts
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                              NULL, NULL, NULL, NULL, 0)""",
                    self._manual_execution_values(execution),
                )
                for item in items:
                    task_item = self._manual_task_item(item, execution, now)
                    task_item = self._repositories.records._bind_item_to_current_occurrence(
                        task_item
                    )
                    existing_item = self._connection.execute(
                        "SELECT status FROM task_items WHERE task_id=? AND storage_id=? "
                        "AND source_path=?",
                        (task_item.task_id, task_item.storage_id, task_item.source_path),
                    ).fetchone()
                    if (
                        existing_item is not None
                        and existing_item["status"] in _SETTLED_ITEM_STATUS_VALUES
                    ):
                        # The confirmed source already recorded its own settled
                        # outcome on this same Task.  Re-admitting it here would
                        # overwrite an ignored/executed/failed sibling's honest
                        # history and effect protection; the whole confirmation
                        # rolls back instead, leaving the saved selection and the
                        # original outcome intact.  A source returned to pending
                        # by its own explicit retry is not settled and proceeds.
                        raise ManualExecutionError(
                            "a confirmed source already ended on this Task and is not "
                            "re-opened by a new confirmation",
                            code="item_settled",
                            next_action=(
                                "reload the summary; the settled source keeps its recorded "
                                "outcome and is not executed again"
                            ),
                            details={"itemId": task_item.item_id},
                        )
                    if adopt_task_id is not None:
                        # The admitted organizing Task already holds the analysis
                        # TaskItem of this exact concrete source.  The confirmed
                        # execution is that same durable work continuing, so it
                        # reuses the one durable item identity instead of
                        # deleting the row and stranding the operator's original
                        # item/decision/Result link.  An identity that already
                        # belongs to another execution is never reused; the
                        # execution-item table keeps one durable row per item.
                        reused_item_id = self._reusable_task_item_id_locked(task_item)
                        if reused_item_id is not None and reused_item_id != task_item.item_id:
                            task_item = replace(task_item, item_id=reused_item_id)
                            item = replace(item, task_item_id=reused_item_id)
                    # The admitted organizing Task may already hold an analysis
                    # TaskItem for this same concrete source (its own four-type
                    # problem).  When its durable identity is not reused, the
                    # older wrapper row of this exact Task/source is retired
                    # before the execution item is written: one source keeps one
                    # item, and the shared review/plan rows keep their history.
                    self._connection.execute(
                        "DELETE FROM task_items WHERE task_id=? AND storage_id=? "
                        "AND source_path=? AND item_id<>?",
                        (
                            task_item.task_id,
                            task_item.storage_id,
                            task_item.source_path,
                            task_item.item_id,
                        ),
                    )
                    self._connection.execute(
                        _TASK_ITEM_UPSERT,
                        self._repositories.records._item_values(task_item),
                    )
                    self._connection.execute(
                        """INSERT INTO manual_execution_items (
                            execution_item_id, execution_id, preview_id, preview_item_id,
                            intent_id, item_id, task_id, task_item_id, item_version,
                            source_fingerprint, plan_fingerprint, source_json, choice_json,
                            plan_json, status, stage, result_id, effect_certainty,
                            completed_operations, uncertain_effects, error, next_action,
                            created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                                  ?, ?, ?, ?, ?, ?, ?)""",
                        self._manual_execution_item_values(item),
                    )
                if adopt_task_id is not None and scheduling is not None:
                    # One admitted organizing Task may own several explicitly
                    # confirmed subsets.  Its published totals therefore describe
                    # the whole durable source population just written — never
                    # only this execution's selected slice — so a later
                    # confirmation cannot shrink the Task's own file count or
                    # reset an earlier sibling's recorded outcome.
                    self._repositories.queue._refresh_task_item_counts_locked(adopt_task_id)
                consumed = self._connection.execute(
                    "UPDATE manual_execution_authorizations SET status=?, consumed_at=?, "
                    "execution_id=? WHERE authorization_id=? AND status=?",
                    (
                        ManualExecutionAuthorizationStatus.CONSUMED.value,
                        now.isoformat(),
                        execution.execution_id,
                        authorization.authorization_id,
                        ManualExecutionAuthorizationStatus.ACTIVE.value,
                    ),
                )
                if consumed.rowcount != 1:
                    raise ManualExecutionError(
                        "manual execution authorization changed during admission",
                        code="authorization_changed",
                        next_action="reload the authorization and inspect its durable state",
                    )
                self._insert_manual_execution_authorization_audit(
                    ManualExecutionAuthorizationAudit(
                        str(uuid4()),
                        authorization.authorization_id,
                        "consumed",
                        now,
                        authorization.actor,
                        execution.execution_id,
                        {"taskId": execution.task_id},
                    )
                )
                if preparation_id is not None:
                    # Link the non-authorizing summary to the exact execution it
                    # confirmed, inside this same atomic admission.  The guarded
                    # update proves the summary was still the current prepared
                    # record for this source item; a changed or already-confirmed
                    # summary rolls the whole admission back instead of leaving
                    # an orphaned authority or execution.  The exact confirmed
                    # selection and destructive permissions are persisted with
                    # the execution identity so a repeat confirmation can prove
                    # equivalence.  The summary's own checkpoint-version fence
                    # was already checked against the untouched item at the
                    # start of this transaction.
                    completed = self._connection.execute(
                        """UPDATE manual_recovery_preparations
                        SET status=?, authorization_id=?, execution_id=?,
                            selected_item_ids_json=?, allow_overwrite=?,
                            allow_source_cleanup=?, updated_at=?
                        WHERE preparation_id=? AND status=? AND current=1""",
                        (
                            ManualRecoveryPreparationStatus.CONFIRMED.value,
                            authorization.authorization_id,
                            execution.execution_id,
                            _canonical_json(list(execution.selected_item_ids)),
                            int(bool(execution.allow_overwrite)),
                            int(bool(execution.allow_source_cleanup)),
                            now.isoformat(),
                            preparation_id,
                            ManualRecoveryPreparationStatus.PREPARED.value,
                        ),
                    )
                    if completed.rowcount != 1:
                        raise ManualExecutionError(
                            "the recovery plan summary changed before confirmation",
                            code="preparation_stale",
                            next_action="reload the current plan summary and confirm again",
                        )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        admitted = self.get_manual_execution(execution.execution_id)
        if admitted is None:
            raise ManualExecutionError(
                "admitted execution could not be reloaded",
                code="execution_unavailable",
                status=503,
            )
        return admitted

    def manual_execution_item_for_task_item(
        self, task_id: str, task_item_id: str
    ) -> dict[str, object] | None:
        """The bounded durable Manual execution rows for one TaskItem (AC-T4).

        The read joins the persisted ``manual_execution_items`` linkage only —
        ``(task_id, task_item_id)`` is its own column pair and ``task_item_id``
        is unique — so one item's reviewed plan, its preview analysis linkage
        and its per-effect durable steps come back through the same exact link
        the admission and Worker wrote, never through time proximity, text or
        a reusable plan ID.  Returns ``None`` when the item was never executed
        through the manual Organize journey (CLI, scheduled or legacy rows);
        the evidence read then states the plan evidence as unavailable rather
        than fabricating it.
        """

        if not isinstance(task_id, str) or not task_id.strip() or len(task_id) > 128:
            raise ValueError("manual execution task ID is required")
        if not isinstance(task_item_id, str) or not task_item_id.strip() or len(task_item_id) > 128:
            raise ValueError("manual execution task item ID is required")
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM manual_execution_items WHERE task_id=? AND task_item_id=?",
                (task_id, task_item_id),
            ).fetchone()
            if row is None:
                return None
            effect_rows = self._connection.execute(
                "SELECT * FROM manual_execution_effects WHERE execution_item_id=? "
                "ORDER BY sequence, effect_id",
                (row["execution_item_id"],),
            ).fetchall()
        try:
            plan = json.loads(row["plan_json"])
        except (TypeError, ValueError):
            plan = {}
        if not isinstance(plan, dict):
            plan = {}
        return {
            "execution_item_id": row["execution_item_id"],
            "execution_id": row["execution_id"],
            "preview_id": row["preview_id"],
            "preview_item_id": row["preview_item_id"],
            "task_id": row["task_id"],
            "task_item_id": row["task_item_id"],
            "status": row["status"],
            "stage": row["stage"],
            "result_id": row["result_id"],
            "effect_certainty": row["effect_certainty"],
            "completed_operations": tuple(json.loads(row["completed_operations"] or "[]")),
            "uncertain_effects": tuple(json.loads(row["uncertain_effects"] or "[]")),
            "plan": plan,
            "effects": tuple(
                {
                    "action": value["action"],
                    "source_storage_id": value["source_storage_id"],
                    "source_path": value["source_path"],
                    "destination_storage_id": value["destination_storage_id"],
                    "destination_path": value["destination_path"],
                    "verified": bool(value["verified"]),
                    "certainty": value["certainty"],
                    # ``details_json`` was written through redact_manual_value at
                    # persistence time; the operator projection bounds it again.
                    "details": _safe_json_object(value["details_json"]),
                    "occurred_at": value["created_at"],
                }
                for value in effect_rows
            ),
        }

    def get_manual_execution(self, execution_id: str) -> ManualExecution | None:
        if not isinstance(execution_id, str) or not execution_id.strip():
            raise ValueError("manual execution ID is required")
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM manual_executions WHERE execution_id=?", (execution_id,)
            ).fetchone()
            if row is None:
                return None
            item_rows = self._connection.execute(
                "SELECT * FROM manual_execution_items WHERE execution_id=? "
                "ORDER BY item_id, execution_item_id",
                (execution_id,),
            ).fetchall()
            items = []
            for item_row in item_rows:
                effect_rows = self._connection.execute(
                    "SELECT * FROM manual_execution_effects WHERE execution_item_id=? "
                    "ORDER BY sequence, effect_id",
                    (item_row["execution_item_id"],),
                ).fetchall()
                items.append(
                    self._manual_execution_item(
                        item_row,
                        tuple(self._manual_execution_effect(value) for value in effect_rows),
                    )
                )
            selected_ids = tuple(json.loads(row["selected_item_ids_json"]))
            selected_order = {item_id: index for index, item_id in enumerate(selected_ids)}
            items.sort(key=lambda value: selected_order.get(value.item_id, len(selected_order)))
        return self._manual_execution(row, tuple(items))

    def claim_manual_execution(
        self,
        execution_id: str,
        now: datetime,
        *,
        worker_id: str,
        claim_token: str,
        lease_seconds: float,
    ) -> ManualExecution | None:
        """Lease one exact admitted execution under the Task engine owner."""

        self._repositories.discovery._require_claim_values(worker_id, claim_token, lease_seconds)
        if now.tzinfo is None:
            raise ValueError("manual execution claim timestamp needs timezone")
        expires_at = now + timedelta(seconds=float(lease_seconds))
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE manual_executions SET worker_id=?, claim_token=?, claimed_at=?, "
                "claim_expires_at=?, attempts=attempts+1, updated_at=? "
                "WHERE execution_id=? AND status=? "
                "AND (claim_expires_at IS NULL OR claim_expires_at <= ?)",
                (
                    worker_id,
                    claim_token,
                    now.isoformat(),
                    expires_at.isoformat(),
                    now.isoformat(),
                    execution_id,
                    ManualExecutionStatus.ADMITTED.value,
                    now.isoformat(),
                ),
            )
            if cursor.rowcount != 1:
                return None
        return self.get_manual_execution(execution_id)

    def manual_execution_claim(self, execution_id: str) -> dict[str, object] | None:
        """Read one durable Worker claim without reinterpreting its values."""

        with self._lock:
            row = self._connection.execute(
                "SELECT worker_id, claim_token, claimed_at, claim_expires_at, attempts "
                "FROM manual_executions WHERE execution_id=?",
                (execution_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "workerId": row["worker_id"],
            "claimToken": row["claim_token"],
            "claimedAt": row["claimed_at"],
            "claimExpiresAt": row["claim_expires_at"],
            "attempts": int(row["attempts"]),
        }

    def begin_manual_execution(self, execution_id: str, claim_token: str, now: datetime) -> bool:
        """Publish the running mutation boundary for the exact lease owner.

        The guarded update is the fence between "nothing was mutated yet" and
        "OrganizerExecutor may now run": a lease owner that no longer owns the
        live claim, or an execution that already left ``admitted``, is never
        promoted.
        """

        if not isinstance(claim_token, str) or not claim_token.strip():
            raise ValueError("manual execution claim token is invalid")
        if now.tzinfo is None:
            raise ValueError("manual execution timestamp needs timezone")
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE manual_executions SET status=?, updated_at=? "
                "WHERE execution_id=? AND status=? AND claim_token=? "
                "AND (claim_expires_at IS NULL OR claim_expires_at > ?)",
                (
                    ManualExecutionStatus.RUNNING.value,
                    now.isoformat(),
                    execution_id,
                    ManualExecutionStatus.ADMITTED.value,
                    claim_token,
                    now.isoformat(),
                ),
            )
        return cursor.rowcount == 1

    def heartbeat_manual_execution_claim(
        self,
        execution_id: str,
        claim_token: str,
        now: datetime,
        lease_seconds: float,
    ) -> bool:
        """Extend the live lease of the Worker that owns this execution."""

        if not isinstance(claim_token, str) or not claim_token.strip():
            raise ValueError("manual execution claim token is invalid")
        if now.tzinfo is None:
            raise ValueError("manual execution claim timestamp needs timezone")
        if (
            isinstance(lease_seconds, bool)
            or not isinstance(lease_seconds, int | float)
            or not 0 < float(lease_seconds) <= 86_400
        ):
            raise ValueError("manual execution claim lease must be between 1 second and 1 day")
        expires_at = now + timedelta(seconds=float(lease_seconds))
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE manual_executions SET claim_expires_at=? "
                "WHERE execution_id=? AND claim_token=? AND status IN (?, ?)",
                (
                    expires_at.isoformat(),
                    execution_id,
                    claim_token,
                    ManualExecutionStatus.ADMITTED.value,
                    ManualExecutionStatus.RUNNING.value,
                ),
            )
        return cursor.rowcount == 1

    def release_manual_execution_claim(self, execution_id: str, claim_token: str) -> bool:
        """Drop one lease that never crossed the mutation boundary."""

        if not isinstance(claim_token, str) or not claim_token.strip():
            raise ValueError("manual execution claim token is invalid")
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE manual_executions SET worker_id=NULL, claim_token=NULL, "
                "claimed_at=NULL, claim_expires_at=NULL "
                "WHERE execution_id=? AND claim_token=? AND status=?",
                (
                    execution_id,
                    claim_token,
                    ManualExecutionStatus.ADMITTED.value,
                ),
            )
        return cursor.rowcount == 1

    def update_manual_execution(self, execution: ManualExecution) -> None:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE manual_executions SET status=?, next_action=?, error=?, "
                "updated_at=?, completed_at=? WHERE execution_id=?",
                (
                    execution.status.value,
                    execution.next_action,
                    execution.error,
                    execution.updated_at.isoformat(),
                    execution.completed_at.isoformat() if execution.completed_at else None,
                    execution.execution_id,
                ),
            )
            if cursor.rowcount != 1:
                raise LookupError(f"manual execution {execution.execution_id!r} was not found")

    def update_manual_execution_item(self, item: ManualExecutionItem) -> None:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE manual_execution_items SET status=?, stage=?, result_id=?, "
                "effect_certainty=?, completed_operations=?, uncertain_effects=?, error=?, "
                "next_action=?, updated_at=? WHERE execution_item_id=?",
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
                ),
            )
            if cursor.rowcount != 1:
                raise LookupError(f"manual execution item {item.execution_item_id!r} was not found")

    def complete_manual_execution_item(
        self,
        execution: ManualExecution,
        item: ManualExecutionItem,
        task_item: PersistentTaskItem,
        task: PersistentTask,
        result: PersistentResultRecord,
        effects: tuple[ManualExecutionEffect, ...],
        locks: tuple[tuple[str, str], ...],
        *,
        task_fence: TaskClaimFence | None = None,
    ) -> None:
        """Publish TaskItem, Result, effect evidence and release its fence together.

        A Task admitted by the scheduling kernel has exactly one legitimate
        publication owner.  Its completion therefore requires the live claim
        fence in this same transaction and never rewrites the admitted command,
        authority, scope, limit or pin.  A legacy Task keeps its original path.

        Publishing the marked attempt's own Result ends that attempt's Task-wide
        mutation occupancy in this same transaction: the call returned and its
        outcome is durable.  A Result that does not prove a completed effect
        keeps the certainty, known steps and item-level non-replay evidence, and
        the Files execution protects those exact paths for the rest of the
        confirmed batch.  While an operator control is pending, the old
        safe-close behavior is preserved unchanged.
        """

        if len(effects) > 256:
            raise ValueError("manual execution effect count exceeds its bound")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                kernel_managed = (
                    self._connection.execute(
                        "SELECT 1 FROM task_scheduling WHERE task_id=?",
                        (task.task_id,),
                    ).fetchone()
                    is not None
                )
                if kernel_managed:
                    if not isinstance(task_fence, TaskClaimFence):
                        raise TaskSchedulingBypass(
                            "a kernel-managed Task completion requires its live claim fence"
                        )
                    if task_fence.task_id != task.task_id:
                        raise TaskSchedulingError(
                            "the Task completion does not match its claim fence"
                        )
                    if not self._repositories.queue._scheduled_claim_locked(task_fence):
                        raise TaskClaimFenceLost(
                            f"task {task.task_id!r} is no longer owned by this Worker"
                        )
                    self._repositories.queue._require_scheduled_item_locked(
                        task.task_id, task_item, stage=TaskItemPublication.OUTCOME
                    )
                    self._repositories.queue._require_scheduled_authority_locked(task)
                self._repositories.records._insert_result_locked(
                    result, allow_replace=not kernel_managed
                )
                if result.attachment_results:
                    for index, outcome in enumerate(result.attachment_results):
                        # Keep each existing 8-KiB audit envelope bounded without truncating paths.
                        payloads = [outcome]
                        if len(json.dumps(outcome, ensure_ascii=False).encode()) > 7000:
                            payloads = []
                            for key, value in outcome.items():
                                if isinstance(value, str) and len(value.encode()) > 4000:
                                    chunks = [
                                        value[start : start + 512]
                                        for start in range(0, len(value), 512)
                                    ]
                                    payloads.extend(
                                        {
                                            "field": key,
                                            "part": part,
                                            "parts": len(chunks),
                                            "value": chunk,
                                        }
                                        for part, chunk in enumerate(chunks)
                                    )
                                else:
                                    payloads.append({key: value})
                        for payload in payloads:
                            self._insert_manual_execution_authorization_audit(
                                ManualExecutionAuthorizationAudit(
                                    str(uuid4()),
                                    execution.authorization_id,
                                    "attachment_outcome",
                                    result.created_at,
                                    actor=execution.actor,
                                    execution_id=execution.execution_id,
                                    details={
                                        "resultId": result.result_id,
                                        "index": index,
                                        "primaryCompleted": result.primary_completed,
                                        "attachmentResult": payload,
                                    },
                                )
                            )
                task_item = self._repositories.records._bind_item_to_current_occurrence(task_item)
                self._connection.execute(
                    _TASK_ITEM_UPSERT,
                    self._repositories.records._item_values(task_item),
                )
                self._connection.execute(
                    "UPDATE manual_execution_items SET status=?, stage=?, result_id=?, "
                    "effect_certainty=?, completed_operations=?, uncertain_effects=?, error=?, "
                    "next_action=?, updated_at=? WHERE execution_item_id=?",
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
                    ),
                )
                for effect in effects:
                    self._connection.execute(
                        """INSERT OR REPLACE INTO manual_execution_effects (
                            effect_id, execution_item_id, sequence, action,
                            source_storage_id, source_path, destination_storage_id,
                            destination_path, verified, certainty, details_json, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        self._manual_execution_effect_values(effect),
                    )
                self._connection.execute(
                    "UPDATE manual_executions SET status=?, next_action=?, error=?, "
                    "updated_at=?, completed_at=? WHERE execution_id=?",
                    (
                        execution.status.value,
                        execution.next_action,
                        execution.error,
                        execution.updated_at.isoformat(),
                        execution.completed_at.isoformat() if execution.completed_at else None,
                        execution.execution_id,
                    ),
                )
                if kernel_managed:
                    cursor = self._connection.execute(
                        _TASK_SCHEDULED_PUBLICATION_UPDATE,
                        self._repositories.queue._scheduled_publication_values(task),
                    )
                else:
                    cursor = self._connection.execute(
                        "UPDATE tasks SET command=?, status=?, execute_authorized=?, created_at=?, "
                        "updated_at=?, started_at=?, completed_at=?, total_items=?, "
                        "completed_items=?, failed_items=?, error=?, "
                        "scope_path=?, item_limit=?, configuration_snapshot_id=?, "
                        "configuration_snapshot_digest=? WHERE task_id=?",
                        (*self._repositories.records._task_values(task)[1:], task.task_id),
                    )
                if cursor.rowcount != 1:
                    raise LookupError(f"task {task.task_id!r} was not found")
                if kernel_managed:
                    state = self._repositories.queue._scheduled_state_locked(task.task_id)
                    clears = (
                        state is not None
                        and state.mutation_item_id == task_item.item_id
                        and result.effect_certainty in _KERNEL_BOUNDARY_CLEARING_CERTAINTIES
                        and not self._repositories.queue._result_uncertain_effects_present(
                            result.uncertain_effects
                        )
                        and (
                            result.effect_certainty == "verified_complete"
                            or not result.completed_operations
                        )
                    )
                    if clears:
                        self._connection.execute(
                            """UPDATE task_scheduling
                            SET mutation_state=NULL, mutation_item_id=NULL, mutation_action=NULL,
                                updated_at=?
                            WHERE task_id=? AND mutation_item_id=?""",
                            (
                                task_fence.now.isoformat(),
                                task.task_id,
                                task_item.item_id,
                            ),
                        )
                    elif state is not None and state.mutation_item_id == task_item.item_id:
                        # The marked attempt's own Result is now durable in this
                        # same transaction, so its OrganizerExecutor call has
                        # demonstrably returned and the attempt is over.  The
                        # Task-wide occupancy ends here; the recorded certainty,
                        # its known steps and the item's own non-replay evidence
                        # keep the unproved effect, and the manual execution
                        # protects that item's exact paths for the rest of this
                        # confirmed batch.  An accepted control still keeps the
                        # old safe-close behavior.
                        if state.control_request is None:
                            self._connection.execute(
                                """UPDATE task_scheduling
                                SET mutation_state=NULL, mutation_item_id=NULL,
                                    mutation_action=NULL, updated_at=?
                                WHERE task_id=? AND mutation_item_id=?""",
                                (
                                    task_fence.now.isoformat(),
                                    task.task_id,
                                    task_item.item_id,
                                ),
                            )
                for storage_id, path in tuple(
                    sorted(
                        {
                            (storage_id, self._repositories.records._lock_path(path))
                            for storage_id, path in locks
                        }
                    )
                ):
                    self._connection.execute(
                        "DELETE FROM file_locks WHERE storage_id=? AND path=? AND task_id=?",
                        (storage_id, path, task.task_id),
                    )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise

    def reconcile_manual_execution(
        self,
        execution: ManualExecution,
        items: tuple[ManualExecutionItem, ...],
        task_items: tuple[PersistentTaskItem, ...],
        task: PersistentTask,
        results: tuple[PersistentResultRecord, ...],
        effects: tuple[ManualExecutionEffect, ...],
        audit: ManualExecutionAuthorizationAudit,
    ) -> None:
        """Publish an interruption handoff without invoking or replaying Storage work.

        This path is deliberately separate from normal item completion.  It is the durable
        recovery boundary used when the process stopped between admission/execution phases or
        when result publication failed after OrganizerExecutor may have mutated Storage.  The
        supplied evidence is published atomically and the complete task fence is released only
        after that publication succeeds.
        """

        if len(effects) > 256:
            raise ValueError("manual execution effect count exceeds its bound")
        if audit.execution_id != execution.execution_id:
            raise ValueError("manual execution recovery audit identity does not match")
        if audit.authorization_id != execution.authorization_id:
            raise ValueError("manual execution recovery audit authority does not match")
        if any(item.execution_id != execution.execution_id for item in items):
            raise ValueError("manual execution recovery item identity does not match")
        if any(item.task_id != execution.task_id for item in task_items):
            raise ValueError("manual execution recovery TaskItem identity does not match")
        if any(result.task_id != execution.task_id for result in results):
            raise ValueError("manual execution recovery Result identity does not match")
        item_ids = {item.execution_item_id for item in items}
        if any(effect.execution_item_id not in item_ids for effect in effects):
            raise ValueError("manual execution recovery effect identity does not match")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                current = self._connection.execute(
                    "SELECT status FROM manual_executions WHERE execution_id=?",
                    (execution.execution_id,),
                ).fetchone()
                if current is None:
                    raise LookupError(f"manual execution {execution.execution_id!r} was not found")
                if current["status"] not in {
                    ManualExecutionStatus.ADMITTED.value,
                    ManualExecutionStatus.RUNNING.value,
                }:
                    # A late recovery attempt must never downgrade a terminal result that was
                    # committed before an exception became visible to the caller.
                    self._connection.commit()
                    return
                for result in results:
                    self._repositories.records._insert_result_locked(result)
                for task_item in task_items:
                    task_item = self._repositories.records._bind_item_to_current_occurrence(
                        task_item
                    )
                    self._connection.execute(
                        _TASK_ITEM_UPSERT,
                        self._repositories.records._item_values(task_item),
                    )
                for item in items:
                    cursor = self._connection.execute(
                        "UPDATE manual_execution_items SET status=?, stage=?, result_id=?, "
                        "effect_certainty=?, completed_operations=?, uncertain_effects=?, error=?, "
                        "next_action=?, updated_at=? WHERE execution_item_id=?",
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
                        ),
                    )
                    if cursor.rowcount != 1:
                        raise LookupError(
                            f"manual execution item {item.execution_item_id!r} was not found"
                        )
                for effect in effects:
                    self._connection.execute(
                        """INSERT OR REPLACE INTO manual_execution_effects (
                            effect_id, execution_item_id, sequence, action,
                            source_storage_id, source_path, destination_storage_id,
                            destination_path, verified, certainty, details_json, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        self._manual_execution_effect_values(effect),
                    )
                cursor = self._connection.execute(
                    "UPDATE manual_executions SET status=?, next_action=?, error=?, "
                    "updated_at=?, completed_at=? WHERE execution_id=?",
                    (
                        execution.status.value,
                        execution.next_action,
                        execution.error,
                        execution.updated_at.isoformat(),
                        execution.completed_at.isoformat() if execution.completed_at else None,
                        execution.execution_id,
                    ),
                )
                if cursor.rowcount != 1:
                    raise LookupError(f"manual execution {execution.execution_id!r} was not found")
                cursor = self._connection.execute(
                    "UPDATE tasks SET command=?, status=?, execute_authorized=?, created_at=?, "
                    "updated_at=?, started_at=?, completed_at=?, total_items=?, completed_items=?, "
                    "failed_items=?, error=?, scope_path=?, item_limit=?, "
                    "configuration_snapshot_id=?, configuration_snapshot_digest=? WHERE task_id=?",
                    (*self._repositories.records._task_values(task)[1:], task.task_id),
                )
                if cursor.rowcount != 1:
                    raise LookupError(f"task {task.task_id!r} was not found")
                self._connection.execute(
                    "DELETE FROM file_locks WHERE task_id=?", (execution.task_id,)
                )
                self._insert_manual_execution_authorization_audit(audit)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise

    @staticmethod
    def _manual_execution_authorization_values(
        value: ManualExecutionAuthorization,
    ) -> tuple[object, ...]:
        return (
            value.authorization_id,
            value.preview_id,
            value.intent_id,
            value.intent_version,
            value.configuration_snapshot_id,
            value.configuration_snapshot_digest,
            value.actor,
            value.permission,
            int(value.confirmation),
            int(value.allow_overwrite),
            int(value.allow_source_cleanup),
            json.dumps(
                [item.document() for item in value.scope],
                ensure_ascii=False,
                sort_keys=True,
            ),
            value.created_at.isoformat(),
            value.expires_at.isoformat(),
            value.status.value,
            value.consumed_at.isoformat() if value.consumed_at else None,
            value.execution_id,
            redact_manual_text(value.note) if value.note is not None else None,
        )

    @staticmethod
    def _manual_execution_authorization(
        row: sqlite3.Row,
    ) -> ManualExecutionAuthorization:
        scope = tuple(
            ManualExecutionScopeItem(
                item["itemId"],
                item["previewItemId"],
                int(item["itemVersion"]),
                item["sourceFingerprint"],
                item["planFingerprint"],
                ManualSourceIdentity.from_document(item["source"]),
                ManualChoice.from_document(item["choice"]),
            )
            for item in json.loads(row["scope_json"])
        )
        return ManualExecutionAuthorization(
            row["authorization_id"],
            row["preview_id"],
            row["intent_id"],
            int(row["intent_version"]),
            row["configuration_snapshot_id"],
            row["configuration_snapshot_digest"],
            row["actor"],
            row["permission"],
            bool(row["confirmation"]),
            bool(row["allow_overwrite"]),
            bool(row["allow_source_cleanup"]),
            scope,
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["expires_at"]),
            ManualExecutionAuthorizationStatus(row["status"]),
            datetime.fromisoformat(row["consumed_at"]) if row["consumed_at"] else None,
            row["execution_id"],
            row["note"],
        )

    def _insert_manual_execution_authorization_audit(
        self, value: ManualExecutionAuthorizationAudit
    ) -> None:
        self._connection.execute(
            """INSERT INTO manual_execution_authorization_audit (
                audit_id, authorization_id, action, occurred_at, actor,
                execution_id, details_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                value.audit_id,
                value.authorization_id,
                value.action,
                value.occurred_at.isoformat(),
                value.actor,
                value.execution_id,
                json.dumps(redact_manual_value(value.details), ensure_ascii=False, sort_keys=True),
            ),
        )

    @staticmethod
    def _manual_execution_authorization_audit(
        row: sqlite3.Row,
    ) -> ManualExecutionAuthorizationAudit:
        return ManualExecutionAuthorizationAudit(
            row["audit_id"],
            row["authorization_id"],
            row["action"],
            datetime.fromisoformat(row["occurred_at"]),
            row["actor"],
            row["execution_id"],
            json.loads(row["details_json"] or "{}"),
        )

    @staticmethod
    def _manual_execution_values(value: ManualExecution) -> tuple[object, ...]:
        return (
            value.execution_id,
            value.preview_id,
            value.intent_id,
            value.authorization_id,
            value.task_id,
            value.actor,
            value.intent_version,
            value.configuration_snapshot_id,
            value.configuration_snapshot_digest,
            json.dumps(value.selected_item_ids, ensure_ascii=False),
            json.dumps(value.unselected_item_ids, ensure_ascii=False),
            value.status.value,
            redact_manual_text(value.next_action),
            redact_manual_text(value.error) if value.error is not None else None,
            int(value.allow_overwrite),
            int(value.allow_source_cleanup),
            value.created_at.isoformat(),
            value.updated_at.isoformat(),
            value.completed_at.isoformat() if value.completed_at else None,
        )

    @staticmethod
    def _manual_execution(
        row: sqlite3.Row, items: tuple[ManualExecutionItem, ...]
    ) -> ManualExecution:
        return ManualExecution(
            row["execution_id"],
            row["preview_id"],
            row["intent_id"],
            row["authorization_id"],
            row["task_id"],
            row["actor"],
            int(row["intent_version"]),
            row["configuration_snapshot_id"],
            row["configuration_snapshot_digest"],
            tuple(json.loads(row["selected_item_ids_json"])),
            tuple(json.loads(row["unselected_item_ids_json"])),
            items,
            ManualExecutionStatus(row["status"]),
            row["next_action"],
            row["error"],
            bool(row["allow_overwrite"]),
            bool(row["allow_source_cleanup"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            datetime.fromisoformat(row["completed_at"]) if row["completed_at"] else None,
        )

    @staticmethod
    def _manual_execution_item_values(value: ManualExecutionItem) -> tuple[object, ...]:
        return (
            value.execution_item_id,
            value.execution_id,
            value.preview_id,
            value.preview_item_id,
            value.intent_id,
            value.item_id,
            value.task_id,
            value.task_item_id,
            value.item_version,
            value.source_fingerprint,
            value.plan_fingerprint,
            json.dumps(value.source.document(), ensure_ascii=False, sort_keys=True),
            json.dumps(value.choice.document(), ensure_ascii=False, sort_keys=True),
            json.dumps(value.plan, ensure_ascii=False, sort_keys=True),
            value.status.value,
            value.stage,
            value.result_id,
            value.effect_certainty,
            json.dumps(value.completed_operations, ensure_ascii=False),
            json.dumps(value.uncertain_effects, ensure_ascii=False),
            redact_manual_text(value.error) if value.error is not None else None,
            redact_manual_text(value.next_action),
            value.created_at.isoformat(),
            value.updated_at.isoformat(),
        )

    @staticmethod
    def _manual_execution_item(
        row: sqlite3.Row, effects: tuple[ManualExecutionEffect, ...]
    ) -> ManualExecutionItem:
        return ManualExecutionItem(
            row["execution_item_id"],
            row["execution_id"],
            row["preview_id"],
            row["preview_item_id"],
            row["intent_id"],
            row["item_id"],
            row["task_id"],
            row["task_item_id"],
            int(row["item_version"]),
            row["source_fingerprint"],
            row["plan_fingerprint"],
            ManualSourceIdentity.from_document(json.loads(row["source_json"])),
            ManualChoice.from_document(json.loads(row["choice_json"])),
            json.loads(row["plan_json"]),
            ManualExecutionItemStatus(row["status"]),
            row["stage"],
            row["result_id"],
            row["effect_certainty"],
            tuple(json.loads(row["completed_operations"] or "[]")),
            tuple(json.loads(row["uncertain_effects"] or "[]")),
            row["error"],
            row["next_action"],
            effects,
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
        )

    @staticmethod
    def _manual_execution_effect_values(value: ManualExecutionEffect) -> tuple[object, ...]:
        return (
            value.effect_id,
            value.execution_item_id,
            value.sequence,
            value.action,
            value.source_storage_id,
            value.source_path,
            value.destination_storage_id,
            value.destination_path,
            int(value.verified),
            value.certainty,
            json.dumps(redact_manual_value(value.details), ensure_ascii=False, sort_keys=True),
            value.created_at.isoformat(),
        )

    @staticmethod
    def _manual_execution_effect(row: sqlite3.Row) -> ManualExecutionEffect:
        return ManualExecutionEffect(
            row["effect_id"],
            row["execution_item_id"],
            int(row["sequence"]),
            row["action"],
            row["source_storage_id"],
            row["source_path"],
            row["destination_storage_id"],
            row["destination_path"],
            bool(row["verified"]),
            row["certainty"],
            json.loads(row["details_json"] or "{}"),
            datetime.fromisoformat(row["created_at"]),
        )

    def _reusable_task_item_id_locked(self, task_item: PersistentTaskItem) -> str | None:
        """The durable TaskItem identity this exact source already owns, if any.

        Only called inside the admission write transaction.  The lookup is the
        exact ``(task_id, storage_id, source_path)`` UNIQUE key, so it never
        guesses a relation from time or text.  An identity already bound to a
        ``manual_execution_items`` row is refused: that source was already
        admitted and a second durable row would be a duplicate execution.
        """

        row = self._connection.execute(
            "SELECT item_id FROM task_items WHERE task_id=? AND storage_id=? AND source_path=?",
            (task_item.task_id, task_item.storage_id, task_item.source_path),
        ).fetchone()
        if row is None:
            return None
        candidate = row["item_id"]
        if candidate == task_item.item_id:
            return candidate
        conflict = self._connection.execute(
            "SELECT 1 FROM manual_execution_items WHERE task_item_id=?", (candidate,)
        ).fetchone()
        if conflict is not None:
            return None
        return candidate

    @staticmethod
    def _manual_task_item(
        value: ManualExecutionItem, execution: ManualExecution, now: datetime
    ) -> PersistentTaskItem:
        destination = value.plan.get("executionPlan")
        destination_storage_id = (
            destination.get("targetStorageId") if isinstance(destination, dict) else None
        )
        destination_path = destination.get("targetPath") if isinstance(destination, dict) else None
        plan_id = value.plan.get("planId")
        return PersistentTaskItem(
            value.task_item_id,
            execution.task_id,
            value.source.storage_id,
            value.source.resource_library_id,
            value.source.path,
            f"{value.source.storage_id}:{value.source.path}",
            TaskItemStatus.PENDING,
            "admitted",
            0,
            value.created_at,
            now,
            plan_id if isinstance(plan_id, str) else None,
            destination_storage_id if isinstance(destination_storage_id, str) else None,
            destination_path if isinstance(destination_path, str) else None,
            None,
            None,
            # The exact live-Storage occurrence admitted with this reviewed
            # item travels with the TaskItem and Result.  Path-only binding
            # would silently attach an outcome to whichever later file happens
            # to occupy the same path.
            source_occurrence_id=value.source.occurrence_id,
            source_fingerprint=value.source.fingerprint,
            source_fingerprint_state=(
                "verified"
                if value.source.occurrence_state == "verified" and value.source.fingerprint
                else "unverified"
            ),
            source_observed_at=value.source.observed_at,
        )
