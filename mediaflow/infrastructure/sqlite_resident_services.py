"""Worker and resident service registration, liveness and settings evidence."""

from __future__ import annotations

import json
import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from datetime import datetime

from mediaflow.domain.automation import (
    ProcessingWorker,
    WorkerStatus,
    validate_worker_commands,
    validate_worker_id,
    validate_worker_label,
)
from mediaflow.domain.automation_settings import (
    ResidentSettingsEvidence,
)
from mediaflow.domain.resident_services import (
    ResidentServiceRegistration,
    ResidentServiceStatus,
    ResidentServiceWaitState,
    validate_resident_service_name,
    validate_resident_waiting_reason,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)


def processing_worker_from_row(row: sqlite3.Row) -> ProcessingWorker:
    return ProcessingWorker(
        worker_id=row["worker_id"],
        label=row["label"],
        registered_at=datetime.fromisoformat(row["registered_at"]),
        heartbeat_interval_seconds=float(row["heartbeat_interval_seconds"]),
        supported_commands=tuple(json.loads(row["supported_commands"])),
        configuration_snapshot_id=row["configuration_snapshot_id"],
        configuration_snapshot_digest=row["configuration_snapshot_digest"],
        runtime_schema_version=int(row["runtime_schema_version"]),
        last_heartbeat_at=datetime.fromisoformat(row["last_heartbeat_at"]),
        status=WorkerStatus(row["status"]),
    )


class SQLiteResidentServiceRepository:
    """Worker and resident service registration, liveness and settings evidence."""

    def __init__(self, connection: sqlite3.Connection, lock: RLock) -> None:
        self._connection = connection
        self._lock = lock

    def register_worker(
        self,
        worker_id: str,
        label: str,
        heartbeat_interval_seconds: float,
        supported_commands: tuple[str, ...],
        configuration_snapshot_id: str | None,
        configuration_snapshot_digest: str | None,
        runtime_schema_version: int,
        now: datetime,
    ) -> ProcessingWorker:
        # Validate every bounded field before opening a database transaction.
        # Hostile Worker IDs/labels/commands must never reach the storage layer
        # even for a single write, so the rejection runs synchronously and the
        # transactional INSERT/UPDATE never observes the unverified data.
        normalized_worker_id = validate_worker_id(worker_id)
        normalized_label = validate_worker_label(label)
        normalized_commands = validate_worker_commands(
            tuple(supported_commands) if supported_commands is not None else ()
        )
        normalized_heartbeat = float(heartbeat_interval_seconds)
        if normalized_heartbeat <= 0:
            raise ValueError("heartbeat interval must be positive")
        normalized_schema_version = int(runtime_schema_version)
        if normalized_schema_version <= 0:
            raise ValueError("runtime schema version must be positive")
        if (configuration_snapshot_id is None) != (configuration_snapshot_digest is None):
            raise ValueError("configuration snapshot identity must be provided as a complete pair")
        with self._lock, self._connection:
            existing = self._connection.execute(
                "SELECT registered_at FROM processing_workers WHERE worker_id=?",
                (normalized_worker_id,),
            ).fetchone()
            if existing is None:
                self._connection.execute(
                    "INSERT INTO processing_workers ("
                    "worker_id, label, registered_at, heartbeat_interval_seconds, "
                    "supported_commands, configuration_snapshot_id, configuration_snapshot_digest, "
                    "runtime_schema_version, last_heartbeat_at, status) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        normalized_worker_id,
                        normalized_label,
                        now.isoformat(),
                        normalized_heartbeat,
                        json.dumps(list(normalized_commands)),
                        configuration_snapshot_id,
                        configuration_snapshot_digest,
                        normalized_schema_version,
                        now.isoformat(),
                        WorkerStatus.LIVE.value,
                    ),
                )
            else:
                # Preserve registered_at on re-registration (idempotent, no history loss)
                self._connection.execute(
                    "UPDATE processing_workers SET "
                    "label=?, heartbeat_interval_seconds=?, supported_commands=?, "
                    "configuration_snapshot_id=?, configuration_snapshot_digest=?, "
                    "runtime_schema_version=?, last_heartbeat_at=?, status=? "
                    "WHERE worker_id=?",
                    (
                        normalized_label,
                        normalized_heartbeat,
                        json.dumps(list(normalized_commands)),
                        configuration_snapshot_id,
                        configuration_snapshot_digest,
                        normalized_schema_version,
                        now.isoformat(),
                        WorkerStatus.LIVE.value,
                        normalized_worker_id,
                    ),
                )
            row = self._connection.execute(
                "SELECT * FROM processing_workers WHERE worker_id=?", (normalized_worker_id,)
            ).fetchone()
        return processing_worker_from_row(row)

    def heartbeat_worker(self, worker_id: str, now: datetime) -> bool:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE processing_workers SET last_heartbeat_at=?, "
                "status=CASE WHEN status=? THEN ? ELSE status END "
                "WHERE worker_id=? AND status!=?",
                (
                    now.isoformat(),
                    WorkerStatus.STALE.value,
                    WorkerStatus.LIVE.value,
                    worker_id,
                    WorkerStatus.STOPPED.value,
                ),
            )
            return cursor.rowcount == 1

    def stop_worker(self, worker_id: str, now: datetime) -> ProcessingWorker:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE processing_workers SET status=?, last_heartbeat_at=? WHERE worker_id=?",
                (WorkerStatus.STOPPED.value, now.isoformat(), worker_id),
            )
            if cursor.rowcount != 1:
                raise LookupError(f"processing worker {worker_id!r} was not found")
            row = self._connection.execute(
                "SELECT * FROM processing_workers WHERE worker_id=?", (worker_id,)
            ).fetchone()
        return processing_worker_from_row(row)

    def get_worker(self, worker_id: str) -> ProcessingWorker | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM processing_workers WHERE worker_id=?", (worker_id,)
            ).fetchone()
        return processing_worker_from_row(row) if row else None

    def list_workers(self) -> tuple[ProcessingWorker, ...]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM processing_workers ORDER BY registered_at DESC, worker_id ASC"
            ).fetchall()
        return tuple(processing_worker_from_row(row) for row in rows)

    # -- Resident service presence -----------------------------------------
    #
    # A resident service row records that a real process registered itself and
    # is still heartbeating.  It is deliberately separate from
    # ``processing_workers``: the Worker row describes which *commands* one
    # processing Worker can serve, while these rows answer the coarser
    # deployment question "is this process alive at all?".  Keeping them apart
    # means the API can report Scheduler/Notification liveness truthfully even
    # when they have no business work to do.
    #
    # Every bounded field is validated before a transaction opens, exactly like
    # ``register_worker``: an unvalidated value must never reach the database
    # even for one write.
    def register_resident_service(
        self,
        service: str,
        instance_id: str,
        heartbeat_interval_seconds: float,
        runtime_schema_version: int,
        configuration_snapshot_id: str | None,
        now: datetime,
    ) -> ResidentServiceRegistration:
        normalized_service = validate_resident_service_name(service)
        normalized_instance_id = validate_worker_id(instance_id)
        normalized_interval = float(heartbeat_interval_seconds)
        if normalized_interval <= 0:
            raise ValueError("resident service heartbeat interval must be positive")
        normalized_schema_version = int(runtime_schema_version)
        if normalized_schema_version < 0:
            raise ValueError("runtime schema version must be non-negative")
        if configuration_snapshot_id is not None:
            validate_worker_id(configuration_snapshot_id)
        with self._lock, self._connection:
            existing = self._connection.execute(
                "SELECT registered_at FROM resident_services WHERE instance_id=?",
                (normalized_instance_id,),
            ).fetchone()
            if existing is None:
                self._connection.execute(
                    "INSERT INTO resident_services ("
                    "instance_id, service, registered_at, last_heartbeat_at, "
                    "heartbeat_interval_seconds, runtime_schema_version, "
                    "configuration_snapshot_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        normalized_instance_id,
                        normalized_service,
                        now.isoformat(),
                        now.isoformat(),
                        normalized_interval,
                        normalized_schema_version,
                        configuration_snapshot_id,
                        ResidentServiceStatus.LIVE.value,
                    ),
                )
            else:
                # A restart under the same instance id keeps the original
                # registration time: only the liveness fields move.
                self._connection.execute(
                    "UPDATE resident_services SET service=?, last_heartbeat_at=?, "
                    "heartbeat_interval_seconds=?, runtime_schema_version=?, "
                    "configuration_snapshot_id=?, status=? WHERE instance_id=?",
                    (
                        normalized_service,
                        now.isoformat(),
                        normalized_interval,
                        normalized_schema_version,
                        configuration_snapshot_id,
                        ResidentServiceStatus.LIVE.value,
                        normalized_instance_id,
                    ),
                )
            row = self._connection.execute(
                "SELECT * FROM resident_services WHERE instance_id=?",
                (normalized_instance_id,),
            ).fetchone()
        return self._resident_service(row)

    def heartbeat_resident_service(self, instance_id: str, now: datetime) -> bool:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE resident_services SET last_heartbeat_at=?, "
                "status=CASE WHEN status=? THEN ? ELSE status END "
                "WHERE instance_id=? AND status!=?",
                (
                    now.isoformat(),
                    ResidentServiceStatus.STALE.value,
                    ResidentServiceStatus.LIVE.value,
                    instance_id,
                    ResidentServiceStatus.STOPPED.value,
                ),
            )
            return cursor.rowcount == 1

    def stop_resident_service(self, instance_id: str, now: datetime) -> None:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE resident_services SET status=?, last_heartbeat_at=? WHERE instance_id=?",
                (ResidentServiceStatus.STOPPED.value, now.isoformat(), instance_id),
            )
            if cursor.rowcount != 1:
                raise LookupError(f"resident service {instance_id!r} was not found")

    def get_resident_service(
        self, service: str, instance_id: str
    ) -> ResidentServiceRegistration | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM resident_services WHERE service=? AND instance_id=?",
                (service, instance_id),
            ).fetchone()
        return self._resident_service(row) if row else None

    def list_resident_services(self) -> tuple[ResidentServiceRegistration, ...]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM resident_services "
                "ORDER BY service ASC, registered_at DESC, instance_id ASC"
            ).fetchall()
        return tuple(self._resident_service(row) for row in rows)

    def set_resident_service_wait_state(
        self,
        service: str,
        instance_id: str,
        waiting_reason: str | None,
        waiting_detail: str,
        now: datetime,
    ) -> None:
        normalized_service = validate_resident_service_name(service)
        validate_resident_waiting_reason(waiting_reason)
        detail = waiting_detail if isinstance(waiting_detail, str) else ""
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT INTO resident_service_wait_state ("
                "instance_id, service, waiting_reason, waiting_detail, updated_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(instance_id) DO UPDATE SET "
                "service=excluded.service, waiting_reason=excluded.waiting_reason, "
                "waiting_detail=excluded.waiting_detail, updated_at=excluded.updated_at",
                (instance_id, normalized_service, waiting_reason, detail, now.isoformat()),
            )

    def get_resident_service_wait_state(
        self, service: str, instance_id: str
    ) -> ResidentServiceWaitState | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM resident_service_wait_state WHERE service=? AND instance_id=?",
                (service, instance_id),
            ).fetchone()
        if row is None:
            return None
        return ResidentServiceWaitState(
            service=row["service"],
            waiting_reason=row["waiting_reason"],
            waiting_detail=row["waiting_detail"],
            updated_at=datetime.fromisoformat(row["updated_at"]),
        )

    @staticmethod
    def _resident_service(row: sqlite3.Row) -> ResidentServiceRegistration:
        return ResidentServiceRegistration(
            service=row["service"],
            instance_id=row["instance_id"],
            registered_at=datetime.fromisoformat(row["registered_at"]),
            last_heartbeat_at=datetime.fromisoformat(row["last_heartbeat_at"]),
            heartbeat_interval_seconds=float(row["heartbeat_interval_seconds"]),
            runtime_schema_version=int(row["runtime_schema_version"]),
            configuration_snapshot_id=row["configuration_snapshot_id"],
            status=ResidentServiceStatus(row["status"]),
        )

    def record_resident_settings_adoption(
        self, evidence: ResidentSettingsEvidence
    ) -> ResidentSettingsEvidence:
        """Persist one consumer's own report that it adopted a published cadence.

        Only the process that owns the instance writes this row, and it is
        written *after* the effective cadence is installed — never at startup
        registration and never at a generic heartbeat.  The row is bounded and
        secret-free: no path, endpoint, token or raw exception is stored.
        """

        if not isinstance(evidence, ResidentSettingsEvidence):
            raise ValueError("resident settings adoption evidence is required")
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT INTO resident_settings_adoption ("
                "instance_id, service, published_revision_id, "
                "published_revision_version, published_revision_digest, "
                "applied_fields_json, effective_values_json, override_source, "
                "reported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(instance_id) DO UPDATE SET "
                "service=excluded.service, "
                "published_revision_id=excluded.published_revision_id, "
                "published_revision_version=excluded.published_revision_version, "
                "published_revision_digest=excluded.published_revision_digest, "
                "applied_fields_json=excluded.applied_fields_json, "
                "effective_values_json=excluded.effective_values_json, "
                "override_source=excluded.override_source, "
                "reported_at=excluded.reported_at",
                (
                    evidence.instance_id,
                    evidence.service,
                    evidence.published_revision_id,
                    evidence.published_revision_version,
                    evidence.published_revision_digest,
                    json.dumps(sorted(evidence.applied_fields), sort_keys=True),
                    json.dumps(
                        {
                            key: float(value)
                            for key, value in sorted(evidence.effective_values.items())
                        },
                        sort_keys=True,
                    ),
                    evidence.override_source,
                    evidence.reported_at.isoformat(),
                ),
            )
        return evidence

    def list_resident_settings_adoption(
        self, *, service: str | None = None, limit: int = 100
    ) -> tuple[ResidentSettingsEvidence, ...]:
        """Bounded newest-first adoption evidence, optionally for one service."""

        if service is not None:
            validate_resident_service_name(service)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("resident settings adoption limit must be between 1 and 500")
        with self._lock:
            if service is None:
                rows = self._connection.execute(
                    "SELECT * FROM resident_settings_adoption "
                    "ORDER BY reported_at DESC, instance_id ASC LIMIT ?",
                    (limit,),
                ).fetchall()
            else:
                rows = self._connection.execute(
                    "SELECT * FROM resident_settings_adoption WHERE service=? "
                    "ORDER BY reported_at DESC, instance_id ASC LIMIT ?",
                    (service, limit),
                ).fetchall()
        return tuple(self._resident_settings_evidence(row) for row in rows)

    @staticmethod
    def _resident_settings_evidence(row: sqlite3.Row) -> ResidentSettingsEvidence:
        return ResidentSettingsEvidence(
            service=row["service"],
            instance_id=row["instance_id"],
            published_revision_id=row["published_revision_id"],
            published_revision_version=row["published_revision_version"],
            published_revision_digest=row["published_revision_digest"],
            applied_fields=tuple(json.loads(row["applied_fields_json"] or "[]")),
            effective_values={
                key: float(value)
                for key, value in json.loads(row["effective_values_json"] or "{}").items()
            },
            override_source=row["override_source"],
            reported_at=datetime.fromisoformat(row["reported_at"]),
        )
