"""Composition of the repositories that share one runtime SQLite session."""

from __future__ import annotations

import sqlite3
from _thread import RLock

from mediaflow.infrastructure.sqlite_automation_schedule import SQLiteAutomationScheduleRepository
from mediaflow.infrastructure.sqlite_discovery import SQLiteDiscoveryRepository
from mediaflow.infrastructure.sqlite_identity import SQLiteIdentityRepository
from mediaflow.infrastructure.sqlite_manual_execution import SQLiteManualExecutionRepository
from mediaflow.infrastructure.sqlite_manual_plans import SQLiteManualPlanRepository
from mediaflow.infrastructure.sqlite_notification_deliveries import (
    SQLiteNotificationDeliveryRepository,
)
from mediaflow.infrastructure.sqlite_operational_logs import SQLiteOperationalLogRepository
from mediaflow.infrastructure.sqlite_operations_reads import SQLiteOperationsReadRepository
from mediaflow.infrastructure.sqlite_resident_services import SQLiteResidentServiceRepository
from mediaflow.infrastructure.sqlite_source_ownership import SQLiteSourceOwnershipRepository
from mediaflow.infrastructure.sqlite_task_checkpoints import SQLiteTaskCheckpointRepository
from mediaflow.infrastructure.sqlite_task_queue import SQLiteTaskQueueRepository
from mediaflow.infrastructure.sqlite_task_records import SQLiteTaskRecordRepository
from mediaflow.infrastructure.sqlite_task_recovery import SQLiteTaskRecoveryRepository
from mediaflow.infrastructure.sqlite_task_reviews import SQLiteTaskReviewRepository


class SQLiteRuntimeRepositories:
    """Wire the collaborators before any repository operation can start."""

    def __init__(self, connection: sqlite3.Connection, lock: RLock) -> None:
        self.operational_logs = SQLiteOperationalLogRepository(connection, lock)
        self.resident_services = SQLiteResidentServiceRepository(connection, lock)
        self.identity = SQLiteIdentityRepository(connection, lock)
        self.deliveries = SQLiteNotificationDeliveryRepository(connection, lock)
        self.schedule = SQLiteAutomationScheduleRepository(connection, lock, self)
        self.queue = SQLiteTaskQueueRepository(connection, lock, self)
        self.reviews = SQLiteTaskReviewRepository(connection, lock, self)
        self.plans = SQLiteManualPlanRepository(connection, lock, self)
        self.executions = SQLiteManualExecutionRepository(connection, lock, self)
        self.discovery = SQLiteDiscoveryRepository(connection, lock, self)
        self.ownership = SQLiteSourceOwnershipRepository(connection, lock, self)
        self.records = SQLiteTaskRecordRepository(connection, lock, self)
        self.recovery = SQLiteTaskRecoveryRepository(connection, lock, self)
        self.checkpoints = SQLiteTaskCheckpointRepository(connection, lock, self)
        self.operations_reads = SQLiteOperationsReadRepository(
            connection,
            lock,
            item_from_row=self.records._item,
            result_from_row=self.records._result,
            evidence_from_row=self.records._evidence,
        )
