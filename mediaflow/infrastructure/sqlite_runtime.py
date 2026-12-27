"""Runtime SQLite connection, schema lifecycle and repository facade."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Callable
from functools import wraps
from pathlib import Path
from typing import Concatenate, ParamSpec, TypeVar

from mediaflow.infrastructure.sqlite_applicability import (
    assert_supported_database,
    evaluate_database_applicability,
    read_database_markers_from_connection,
)
from mediaflow.infrastructure.sqlite_automation_schedule import SQLiteAutomationScheduleRepository
from mediaflow.infrastructure.sqlite_configuration_schema import CONFIGURATION_SCHEMA_VERSION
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
from mediaflow.infrastructure.sqlite_run_queries import run_search_identity
from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories
from mediaflow.infrastructure.sqlite_runtime_schema import SCHEMA_VERSION as SCHEMA_VERSION
from mediaflow.infrastructure.sqlite_runtime_schema import initialize_runtime_schema
from mediaflow.infrastructure.sqlite_source_ownership import SQLiteSourceOwnershipRepository
from mediaflow.infrastructure.sqlite_task_checkpoints import SQLiteTaskCheckpointRepository
from mediaflow.infrastructure.sqlite_task_queue import SQLiteTaskQueueRepository
from mediaflow.infrastructure.sqlite_task_records import SQLiteTaskRecordRepository
from mediaflow.infrastructure.sqlite_task_recovery import SQLiteTaskRecoveryRepository
from mediaflow.infrastructure.sqlite_task_reviews import SQLiteTaskReviewRepository

_P = ParamSpec("_P")
_T = TypeVar("_T")
_R = TypeVar("_R")


def _delegate(
    slot: str, method: Callable[Concatenate[_T, _P], _R]
) -> Callable[Concatenate[SQLiteTaskRepository, _P], _R]:
    """Expose a named child method with its existing callable signature."""

    @wraps(method)
    def call(self: SQLiteTaskRepository, *args: _P.args, **kwargs: _P.kwargs) -> _R:
        repository = getattr(self._repositories, slot)
        return getattr(repository, method.__name__)(*args, **kwargs)

    return call


class SQLiteTaskRepository:
    """Durable runtime repository sharing one connection and lock across its components."""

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
        if not read_only:
            try:
                self._initialize()
            except BaseException:
                self._connection.close()
                raise
        self._repositories = SQLiteRuntimeRepositories(self._connection, self._lock)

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

    list_operations_runs = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.list_operations_runs
    )
    operations_runs_window = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_runs_window
    )
    operations_runs_page = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_runs_page
    )
    operations_run = _delegate("operations_reads", SQLiteOperationsReadRepository.operations_run)
    operations_run_summary = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_run_summary
    )
    automation_run_metrics = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.automation_run_metrics
    )
    automation_latest_admitted_runs = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.automation_latest_admitted_runs
    )
    automation_linked_handling = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.automation_linked_handling
    )
    automation_record_failure_evidence = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.automation_record_failure_evidence
    )
    resolve_operations_run_link = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.resolve_operations_run_link
    )
    is_task_center_run = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.is_task_center_run
    )
    operations_run_with_progress = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_run_with_progress
    )
    operations_run_items_window = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_run_items_window
    )
    operations_run_problem_items_window = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_run_problem_items_window
    )
    operations_problem_files_window = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_problem_files_window
    )
    has_current_four_type_problem = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.has_current_four_type_problem
    )
    has_persisted_recovery_lineage = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.has_persisted_recovery_lineage
    )
    has_resolved_four_type_decision = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.has_resolved_four_type_decision
    )
    has_verified_recovery_follow_up = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.has_verified_recovery_follow_up
    )
    operations_run_records_window = _delegate(
        "operations_reads", SQLiteOperationsReadRepository.operations_run_records_window
    )

    append_operational_log = _delegate(
        "operational_logs", SQLiteOperationalLogRepository.append_operational_log
    )
    list_operational_logs = _delegate(
        "operational_logs", SQLiteOperationalLogRepository.list_operational_logs
    )
    list_operational_logs_for_plan = _delegate(
        "operational_logs", SQLiteOperationalLogRepository.list_operational_logs_for_plan
    )
    prune_operational_logs = _delegate(
        "operational_logs", SQLiteOperationalLogRepository.prune_operational_logs
    )

    register_worker = _delegate(
        "resident_services", SQLiteResidentServiceRepository.register_worker
    )
    heartbeat_worker = _delegate(
        "resident_services", SQLiteResidentServiceRepository.heartbeat_worker
    )
    stop_worker = _delegate("resident_services", SQLiteResidentServiceRepository.stop_worker)
    get_worker = _delegate("resident_services", SQLiteResidentServiceRepository.get_worker)
    list_workers = _delegate("resident_services", SQLiteResidentServiceRepository.list_workers)
    register_resident_service = _delegate(
        "resident_services", SQLiteResidentServiceRepository.register_resident_service
    )
    heartbeat_resident_service = _delegate(
        "resident_services", SQLiteResidentServiceRepository.heartbeat_resident_service
    )
    stop_resident_service = _delegate(
        "resident_services", SQLiteResidentServiceRepository.stop_resident_service
    )
    get_resident_service = _delegate(
        "resident_services", SQLiteResidentServiceRepository.get_resident_service
    )
    list_resident_services = _delegate(
        "resident_services", SQLiteResidentServiceRepository.list_resident_services
    )
    set_resident_service_wait_state = _delegate(
        "resident_services", SQLiteResidentServiceRepository.set_resident_service_wait_state
    )
    get_resident_service_wait_state = _delegate(
        "resident_services", SQLiteResidentServiceRepository.get_resident_service_wait_state
    )
    record_resident_settings_adoption = _delegate(
        "resident_services", SQLiteResidentServiceRepository.record_resident_settings_adoption
    )
    list_resident_settings_adoption = _delegate(
        "resident_services", SQLiteResidentServiceRepository.list_resident_settings_adoption
    )

    count_accounts = _delegate("identity", SQLiteIdentityRepository.count_accounts)
    get_account = _delegate("identity", SQLiteIdentityRepository.get_account)
    get_account_by_username = _delegate(
        "identity", SQLiteIdentityRepository.get_account_by_username
    )
    account_password_hash = _delegate("identity", SQLiteIdentityRepository.account_password_hash)
    create_account = _delegate("identity", SQLiteIdentityRepository.create_account)
    list_accounts = _delegate("identity", SQLiteIdentityRepository.list_accounts)
    create_api_token = _delegate("identity", SQLiteIdentityRepository.create_api_token)
    list_api_tokens = _delegate("identity", SQLiteIdentityRepository.list_api_tokens)
    get_api_token = _delegate("identity", SQLiteIdentityRepository.get_api_token)
    revoke_api_token = _delegate("identity", SQLiteIdentityRepository.revoke_api_token)
    authenticate_api_token = _delegate("identity", SQLiteIdentityRepository.authenticate_api_token)
    create_one_time_code = _delegate("identity", SQLiteIdentityRepository.create_one_time_code)
    consume_first_admin_code = _delegate(
        "identity", SQLiteIdentityRepository.consume_first_admin_code
    )
    consume_reset_code = _delegate("identity", SQLiteIdentityRepository.consume_reset_code)
    create_account_session = _delegate("identity", SQLiteIdentityRepository.create_account_session)
    authenticate_account_session = _delegate(
        "identity", SQLiteIdentityRepository.authenticate_account_session
    )
    revoke_account_session_by_hash = _delegate(
        "identity", SQLiteIdentityRepository.revoke_account_session_by_hash
    )
    revoke_account_sessions = _delegate(
        "identity", SQLiteIdentityRepository.revoke_account_sessions
    )
    change_account_password = _delegate(
        "identity", SQLiteIdentityRepository.change_account_password
    )
    append_account_audit = _delegate("identity", SQLiteIdentityRepository.append_account_audit)
    list_account_auth_audit = _delegate(
        "identity", SQLiteIdentityRepository.list_account_auth_audit
    )
    append_security_audit = _delegate("identity", SQLiteIdentityRepository.append_security_audit)
    list_security_audit = _delegate("identity", SQLiteIdentityRepository.list_security_audit)

    create_delivery = _delegate("deliveries", SQLiteNotificationDeliveryRepository.create_delivery)
    get_delivery = _delegate("deliveries", SQLiteNotificationDeliveryRepository.get_delivery)
    list_deliveries = _delegate("deliveries", SQLiteNotificationDeliveryRepository.list_deliveries)
    claim_next_delivery = _delegate(
        "deliveries", SQLiteNotificationDeliveryRepository.claim_next_delivery
    )
    list_stale_deliveries = _delegate(
        "deliveries", SQLiteNotificationDeliveryRepository.list_stale_deliveries
    )
    update_claimed_delivery = _delegate(
        "deliveries", SQLiteNotificationDeliveryRepository.update_claimed_delivery
    )
    requeue_dead_letter = _delegate(
        "deliveries", SQLiteNotificationDeliveryRepository.requeue_dead_letter
    )
    resolve_stale_delivery = _delegate(
        "deliveries", SQLiteNotificationDeliveryRepository.resolve_stale_delivery
    )

    get_automation_definition_due_state = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.get_automation_definition_due_state
    )
    initialize_automation_definition_due_state = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.initialize_automation_definition_due_state
    )
    reset_automation_definition_due_state = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.reset_automation_definition_due_state
    )
    clear_automation_definition_schedule_states = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.clear_automation_definition_schedule_states
    )
    record_automation_definition_failure = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.record_automation_definition_failure
    )
    admit_due_automation_definition_task = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.admit_due_automation_definition_task
    )
    get_latest_automation_definition_occurrence = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.get_latest_automation_definition_occurrence
    )
    list_automation_definition_occurrences = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.list_automation_definition_occurrences
    )
    list_latest_automation_definition_occurrences = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.list_latest_automation_definition_occurrences
    )
    list_automation_definition_due_states = _delegate(
        "schedule", SQLiteAutomationScheduleRepository.list_automation_definition_due_states
    )
    get_automation_task_definition_due_state = get_automation_definition_due_state
    initialize_automation_task_definition_due_state = initialize_automation_definition_due_state
    get_latest_automation_occurrence = get_latest_automation_definition_occurrence
    list_automation_occurrences = list_automation_definition_occurrences

    admit_scheduled_task = _delegate("queue", SQLiteTaskQueueRepository.admit_scheduled_task)
    has_api_token_run_once_admission = _delegate(
        "queue", SQLiteTaskQueueRepository.has_api_token_run_once_admission
    )
    find_scheduled_admission = _delegate(
        "queue", SQLiteTaskQueueRepository.find_scheduled_admission
    )
    list_run_once_task_admissions = _delegate(
        "queue", SQLiteTaskQueueRepository.list_run_once_task_admissions
    )
    get_task_scheduling = _delegate("queue", SQLiteTaskQueueRepository.get_task_scheduling)
    count_scheduled_capacity_use = _delegate(
        "queue", SQLiteTaskQueueRepository.count_scheduled_capacity_use
    )
    claim_next_scheduled_task = _delegate(
        "queue", SQLiteTaskQueueRepository.claim_next_scheduled_task
    )
    claim_scheduled_task = _delegate("queue", SQLiteTaskQueueRepository.claim_scheduled_task)
    heartbeat_scheduled_claim = _delegate(
        "queue", SQLiteTaskQueueRepository.heartbeat_scheduled_claim
    )
    begin_scheduled_work = _delegate("queue", SQLiteTaskQueueRepository.begin_scheduled_work)
    request_scheduled_control = _delegate(
        "queue", SQLiteTaskQueueRepository.request_scheduled_control
    )
    request_scheduled_discovery_control = _delegate(
        "queue", SQLiteTaskQueueRepository.request_scheduled_discovery_control
    )
    request_scheduled_task_control = _delegate(
        "queue", SQLiteTaskQueueRepository.request_scheduled_task_control
    )
    release_scheduled_claim = _delegate("queue", SQLiteTaskQueueRepository.release_scheduled_claim)
    yield_scheduled_claim = _delegate("queue", SQLiteTaskQueueRepository.yield_scheduled_claim)
    requeue_scheduled_task = _delegate("queue", SQLiteTaskQueueRepository.requeue_scheduled_task)
    requeue_scheduled_analysis = _delegate(
        "queue", SQLiteTaskQueueRepository.requeue_scheduled_analysis
    )
    upsert_scheduled_item = _delegate("queue", SQLiteTaskQueueRepository.upsert_scheduled_item)
    begin_scheduled_item_with_ownership = _delegate(
        "queue", SQLiteTaskQueueRepository.begin_scheduled_item_with_ownership
    )
    begin_scheduled_mutation = _delegate(
        "queue", SQLiteTaskQueueRepository.begin_scheduled_mutation
    )
    publish_scheduled_item_outcome = _delegate(
        "queue", SQLiteTaskQueueRepository.publish_scheduled_item_outcome
    )
    publish_scheduled_task = _delegate("queue", SQLiteTaskQueueRepository.publish_scheduled_task)
    add_task_terminal_observer = _delegate(
        "queue", SQLiteTaskQueueRepository.add_task_terminal_observer
    )

    list_file_review_links = _delegate("reviews", SQLiteTaskReviewRepository.list_file_review_links)
    create_confirmation = _delegate("reviews", SQLiteTaskReviewRepository.create_confirmation)
    create_confirmation_with_evidence = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_confirmation_with_evidence
    )
    create_metadata_correction = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_metadata_correction
    )
    create_metadata_correction_with_evidence = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_metadata_correction_with_evidence
    )
    reopen_metadata_correction = _delegate(
        "reviews", SQLiteTaskReviewRepository.reopen_metadata_correction
    )
    reopen_metadata_correction_with_evidence = _delegate(
        "reviews", SQLiteTaskReviewRepository.reopen_metadata_correction_with_evidence
    )
    publish_task_item_problem = _delegate(
        "reviews", SQLiteTaskReviewRepository.publish_task_item_problem
    )
    create_recognition_review = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_recognition_review
    )
    create_recognition_review_with_evidence = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_recognition_review_with_evidence
    )
    get_recognition_review = _delegate("reviews", SQLiteTaskReviewRepository.get_recognition_review)
    get_recognition_review_for_item = _delegate(
        "reviews", SQLiteTaskReviewRepository.get_recognition_review_for_item
    )
    list_recognition_reviews = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_recognition_reviews
    )
    list_recognition_review_choices = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_recognition_review_choices
    )
    resolve_recognition_review = _delegate(
        "reviews", SQLiteTaskReviewRepository.resolve_recognition_review
    )
    list_recognition_review_audit = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_recognition_review_audit
    )
    create_metadata_review = _delegate("reviews", SQLiteTaskReviewRepository.create_metadata_review)
    create_metadata_review_with_evidence = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_metadata_review_with_evidence
    )
    reopen_metadata_review = _delegate("reviews", SQLiteTaskReviewRepository.reopen_metadata_review)
    reopen_metadata_review_with_evidence = _delegate(
        "reviews", SQLiteTaskReviewRepository.reopen_metadata_review_with_evidence
    )
    get_metadata_review = _delegate("reviews", SQLiteTaskReviewRepository.get_metadata_review)
    get_metadata_review_for_item = _delegate(
        "reviews", SQLiteTaskReviewRepository.get_metadata_review_for_item
    )
    list_metadata_reviews = _delegate("reviews", SQLiteTaskReviewRepository.list_metadata_reviews)
    list_metadata_review_candidates = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_metadata_review_candidates
    )
    resolve_metadata_review = _delegate(
        "reviews", SQLiteTaskReviewRepository.resolve_metadata_review
    )
    list_metadata_review_audit = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_metadata_review_audit
    )
    create_classification_review = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_classification_review
    )
    create_classification_review_with_evidence = _delegate(
        "reviews", SQLiteTaskReviewRepository.create_classification_review_with_evidence
    )
    get_classification_review = _delegate(
        "reviews", SQLiteTaskReviewRepository.get_classification_review
    )
    get_classification_review_for_item = _delegate(
        "reviews", SQLiteTaskReviewRepository.get_classification_review_for_item
    )
    list_classification_reviews = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_classification_reviews
    )
    list_classification_review_choices = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_classification_review_choices
    )
    resolve_classification_review = _delegate(
        "reviews", SQLiteTaskReviewRepository.resolve_classification_review
    )
    list_classification_review_audit = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_classification_review_audit
    )
    get_metadata_correction = _delegate(
        "reviews", SQLiteTaskReviewRepository.get_metadata_correction
    )
    get_metadata_correction_for_item = _delegate(
        "reviews", SQLiteTaskReviewRepository.get_metadata_correction_for_item
    )
    list_metadata_corrections = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_metadata_corrections
    )
    resolve_metadata_correction = _delegate(
        "reviews", SQLiteTaskReviewRepository.resolve_metadata_correction
    )
    list_metadata_correction_audit = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_metadata_correction_audit
    )
    get_confirmation = _delegate("reviews", SQLiteTaskReviewRepository.get_confirmation)
    list_confirmations = _delegate("reviews", SQLiteTaskReviewRepository.list_confirmations)
    resolve_confirmation = _delegate("reviews", SQLiteTaskReviewRepository.resolve_confirmation)
    list_confirmation_audit = _delegate(
        "reviews", SQLiteTaskReviewRepository.list_confirmation_audit
    )

    create_manual_intent_with_audit = _delegate(
        "plans", SQLiteManualPlanRepository.create_manual_intent_with_audit
    )
    create_manual_intent_for_discovery = _delegate(
        "plans", SQLiteManualPlanRepository.create_manual_intent_for_discovery
    )
    create_manual_intent = _delegate("plans", SQLiteManualPlanRepository.create_manual_intent)
    create_manual_preview = _delegate("plans", SQLiteManualPlanRepository.create_manual_preview)
    get_manual_preview = _delegate("plans", SQLiteManualPlanRepository.get_manual_preview)
    list_manual_previews = _delegate("plans", SQLiteManualPlanRepository.list_manual_previews)
    list_manual_previews_by_source = _delegate(
        "plans", SQLiteManualPlanRepository.list_manual_previews_by_source
    )
    get_latest_manual_preview = _delegate(
        "plans", SQLiteManualPlanRepository.get_latest_manual_preview
    )
    list_manual_previews_by_scope = _delegate(
        "plans", SQLiteManualPlanRepository.list_manual_previews_by_scope
    )
    mark_manual_preview_items_stale = _delegate(
        "plans", SQLiteManualPlanRepository.mark_manual_preview_items_stale
    )
    discard_manual_preview = _delegate("plans", SQLiteManualPlanRepository.discard_manual_preview)
    get_manual_intent = _delegate("plans", SQLiteManualPlanRepository.get_manual_intent)
    list_manual_intents = _delegate("plans", SQLiteManualPlanRepository.list_manual_intents)
    list_manual_intent_audit = _delegate(
        "plans", SQLiteManualPlanRepository.list_manual_intent_audit
    )
    update_manual_intent_choice_with_audit = _delegate(
        "plans", SQLiteManualPlanRepository.update_manual_intent_choice_with_audit
    )
    update_manual_intent_status_with_audit = _delegate(
        "plans", SQLiteManualPlanRepository.update_manual_intent_status_with_audit
    )

    create_manual_execution_authorization = _delegate(
        "executions", SQLiteManualExecutionRepository.create_manual_execution_authorization
    )
    get_manual_execution_authorization = _delegate(
        "executions", SQLiteManualExecutionRepository.get_manual_execution_authorization
    )
    list_manual_execution_authorizations = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_execution_authorizations
    )
    list_manual_execution_authorizations_for_preview = _delegate(
        "executions",
        SQLiteManualExecutionRepository.list_manual_execution_authorizations_for_preview,
    )
    list_manual_execution_authorizations_for_intent = _delegate(
        "executions",
        SQLiteManualExecutionRepository.list_manual_execution_authorizations_for_intent,
    )
    list_manual_executions_for_preview = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_executions_for_preview
    )
    list_manual_executions_for_intent = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_executions_for_intent
    )
    list_manual_executions_for_task = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_executions_for_task
    )
    list_manual_execution_item_ids_for_intent = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_execution_item_ids_for_intent
    )
    list_manual_executions_for_task_item = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_executions_for_task_item
    )
    list_manual_executions_for_source = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_executions_for_source
    )
    list_manual_execution_authorization_audit = _delegate(
        "executions", SQLiteManualExecutionRepository.list_manual_execution_authorization_audit
    )
    expire_manual_execution_authorizations = _delegate(
        "executions", SQLiteManualExecutionRepository.expire_manual_execution_authorizations
    )
    revoke_manual_execution_authorization = _delegate(
        "executions", SQLiteManualExecutionRepository.revoke_manual_execution_authorization
    )
    admit_manual_execution = _delegate(
        "executions", SQLiteManualExecutionRepository.admit_manual_execution
    )
    manual_execution_item_for_task_item = _delegate(
        "executions", SQLiteManualExecutionRepository.manual_execution_item_for_task_item
    )
    get_manual_execution = _delegate(
        "executions", SQLiteManualExecutionRepository.get_manual_execution
    )
    claim_manual_execution = _delegate(
        "executions", SQLiteManualExecutionRepository.claim_manual_execution
    )
    manual_execution_claim = _delegate(
        "executions", SQLiteManualExecutionRepository.manual_execution_claim
    )
    begin_manual_execution = _delegate(
        "executions", SQLiteManualExecutionRepository.begin_manual_execution
    )
    heartbeat_manual_execution_claim = _delegate(
        "executions", SQLiteManualExecutionRepository.heartbeat_manual_execution_claim
    )
    release_manual_execution_claim = _delegate(
        "executions", SQLiteManualExecutionRepository.release_manual_execution_claim
    )
    update_manual_execution = _delegate(
        "executions", SQLiteManualExecutionRepository.update_manual_execution
    )
    update_manual_execution_item = _delegate(
        "executions", SQLiteManualExecutionRepository.update_manual_execution_item
    )
    complete_manual_execution_item = _delegate(
        "executions", SQLiteManualExecutionRepository.complete_manual_execution_item
    )
    reconcile_manual_execution = _delegate(
        "executions", SQLiteManualExecutionRepository.reconcile_manual_execution
    )

    create_media_discovery = _delegate(
        "discovery", SQLiteDiscoveryRepository.create_media_discovery
    )
    find_open_media_discovery = _delegate(
        "discovery", SQLiteDiscoveryRepository.find_open_media_discovery
    )
    find_open_definition_run_once = _delegate(
        "discovery", SQLiteDiscoveryRepository.find_open_definition_run_once
    )
    find_media_discovery_by_request_id = _delegate(
        "discovery", SQLiteDiscoveryRepository.find_media_discovery_by_request_id
    )
    get_media_discovery = _delegate("discovery", SQLiteDiscoveryRepository.get_media_discovery)
    get_media_discovery_for_task = _delegate(
        "discovery", SQLiteDiscoveryRepository.get_media_discovery_for_task
    )
    list_media_discoveries = _delegate(
        "discovery", SQLiteDiscoveryRepository.list_media_discoveries
    )
    bind_admission_request = _delegate(
        "discovery", SQLiteDiscoveryRepository.bind_admission_request
    )
    record_media_discovery_admission_outcome = _delegate(
        "discovery", SQLiteDiscoveryRepository.record_media_discovery_admission_outcome
    )
    list_media_discovery_admission_outcomes = _delegate(
        "discovery", SQLiteDiscoveryRepository.list_media_discovery_admission_outcomes
    )
    find_media_discovery_admission_outcome = _delegate(
        "discovery", SQLiteDiscoveryRepository.find_media_discovery_admission_outcome
    )
    list_files_organize_work = _delegate(
        "discovery", SQLiteDiscoveryRepository.list_files_organize_work
    )
    create_files_organize_work = _delegate(
        "discovery", SQLiteDiscoveryRepository.create_files_organize_work
    )
    adopt_files_organize_work = _delegate(
        "discovery", SQLiteDiscoveryRepository.adopt_files_organize_work
    )
    adopt_confirmed_manual_execution = _delegate(
        "discovery", SQLiteDiscoveryRepository.adopt_confirmed_manual_execution
    )
    extend_media_discovery_scope = _delegate(
        "discovery", SQLiteDiscoveryRepository.extend_media_discovery_scope
    )
    find_media_discovery_for_intent = _delegate(
        "discovery", SQLiteDiscoveryRepository.find_media_discovery_for_intent
    )
    list_definition_run_once_discoveries = _delegate(
        "discovery", SQLiteDiscoveryRepository.list_definition_run_once_discoveries
    )
    update_media_discovery = _delegate(
        "discovery", SQLiteDiscoveryRepository.update_media_discovery
    )
    claim_media_discovery = _delegate("discovery", SQLiteDiscoveryRepository.claim_media_discovery)
    media_discovery_claim = _delegate("discovery", SQLiteDiscoveryRepository.media_discovery_claim)
    heartbeat_media_discovery_claim = _delegate(
        "discovery", SQLiteDiscoveryRepository.heartbeat_media_discovery_claim
    )
    release_media_discovery_claim = _delegate(
        "discovery", SQLiteDiscoveryRepository.release_media_discovery_claim
    )
    list_media_discovery_observations = _delegate(
        "discovery", SQLiteDiscoveryRepository.list_media_discovery_observations
    )
    upsert_media_discovery_observations = _delegate(
        "discovery", SQLiteDiscoveryRepository.upsert_media_discovery_observations
    )
    record_media_discovery_progress = _delegate(
        "discovery", SQLiteDiscoveryRepository.record_media_discovery_progress
    )
    publish_media_discovery_plan = _delegate(
        "discovery", SQLiteDiscoveryRepository.publish_media_discovery_plan
    )
    publish_media_discovery_plan_with_plan = _delegate(
        "discovery", SQLiteDiscoveryRepository.publish_media_discovery_plan_with_plan
    )
    settle_media_discovery_control = _delegate(
        "discovery", SQLiteDiscoveryRepository.settle_media_discovery_control
    )

    claim_task_item_with_ownership = _delegate(
        "ownership", SQLiteSourceOwnershipRepository.claim_task_item_with_ownership
    )
    find_owned_source_work = _delegate(
        "ownership", SQLiteSourceOwnershipRepository.find_owned_source_work
    )
    latest_organize_source_outcome = _delegate(
        "ownership", SQLiteSourceOwnershipRepository.latest_organize_source_outcome
    )
    hand_off_superseded_source_owner = _delegate(
        "ownership", SQLiteSourceOwnershipRepository.hand_off_superseded_source_owner
    )

    create_task = _delegate("records", SQLiteTaskRecordRepository.create_task)
    update_task = _delegate("records", SQLiteTaskRecordRepository.update_task)
    cancel_task_if_current = _delegate("records", SQLiteTaskRecordRepository.cancel_task_if_current)
    get_task = _delegate("records", SQLiteTaskRecordRepository.get_task)
    list_tasks = _delegate("records", SQLiteTaskRecordRepository.list_tasks)
    get_run_display_context = _delegate(
        "records", SQLiteTaskRecordRepository.get_run_display_context
    )
    upsert_item = _delegate("records", SQLiteTaskRecordRepository.upsert_item)
    get_item = _delegate("records", SQLiteTaskRecordRepository.get_item)
    list_items = _delegate("records", SQLiteTaskRecordRepository.list_items)
    list_task_item_status_counts = _delegate(
        "records", SQLiteTaskRecordRepository.list_task_item_status_counts
    )
    list_task_items_needing_attention = _delegate(
        "records", SQLiteTaskRecordRepository.list_task_items_needing_attention
    )
    append_result = _delegate("records", SQLiteTaskRecordRepository.append_result)
    append_evidence = _delegate("records", SQLiteTaskRecordRepository.append_evidence)
    complete_item_with_evidence = _delegate(
        "records", SQLiteTaskRecordRepository.complete_item_with_evidence
    )
    list_evidence_for_item = _delegate("records", SQLiteTaskRecordRepository.list_evidence_for_item)
    list_evidence_for_source = _delegate(
        "records", SQLiteTaskRecordRepository.list_evidence_for_source
    )
    list_task_items_for_source = _delegate(
        "records", SQLiteTaskRecordRepository.list_task_items_for_source
    )
    list_results_for_source = _delegate(
        "records", SQLiteTaskRecordRepository.list_results_for_source
    )
    list_results_for_item = _delegate("records", SQLiteTaskRecordRepository.list_results_for_item)
    list_results = _delegate("records", SQLiteTaskRecordRepository.list_results)
    get_latest_result_for_source = _delegate(
        "records", SQLiteTaskRecordRepository.get_latest_result_for_source
    )
    get_latest_result_for_occurrence = _delegate(
        "records", SQLiteTaskRecordRepository.get_latest_result_for_occurrence
    )
    acquire = _delegate("records", SQLiteTaskRecordRepository.acquire)
    lock_owned = _delegate("records", SQLiteTaskRecordRepository.lock_owned)
    release = _delegate("records", SQLiteTaskRecordRepository.release)
    reclaim_task_locks = _delegate("records", SQLiteTaskRecordRepository.reclaim_task_locks)

    list_failed_items = _delegate("recovery", SQLiteTaskRecoveryRepository.list_failed_items)
    request_task_retries = _delegate("recovery", SQLiteTaskRecoveryRepository.request_task_retries)
    list_task_retry_audit = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.list_task_retry_audit
    )
    list_recovery_requests = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.list_recovery_requests
    )
    get_recovery_request = _delegate("recovery", SQLiteTaskRecoveryRepository.get_recovery_request)
    get_active_recovery_request = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.get_active_recovery_request
    )
    admit_recovery_request = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.admit_recovery_request
    )
    settle_stuck_organize_tasks = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.settle_stuck_organize_tasks
    )
    create_manual_recovery_preparation = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.create_manual_recovery_preparation
    )
    get_manual_recovery_preparation = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.get_manual_recovery_preparation
    )
    get_current_manual_recovery_preparation = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.get_current_manual_recovery_preparation
    )
    find_current_manual_recovery_preparation_by_intent = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.find_current_manual_recovery_preparation_by_intent
    )
    list_manual_recovery_preparations = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.list_manual_recovery_preparations
    )
    supersede_manual_recovery_preparation = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.supersede_manual_recovery_preparation
    )
    complete_manual_recovery_preparation = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.complete_manual_recovery_preparation
    )
    list_ignorable_waiting_items = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.list_ignorable_waiting_items
    )
    list_manual_ignore_audit = _delegate(
        "recovery", SQLiteTaskRecoveryRepository.list_manual_ignore_audit
    )

    get_processing_checkpoint_context = _delegate(
        "checkpoints", SQLiteTaskCheckpointRepository.get_processing_checkpoint_context
    )
    get_processing_checkpoint_contexts = _delegate(
        "checkpoints", SQLiteTaskCheckpointRepository.get_processing_checkpoint_contexts
    )
