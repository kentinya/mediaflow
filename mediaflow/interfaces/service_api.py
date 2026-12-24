from __future__ import annotations

import json
import os
import threading
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from enum import Enum
from urllib.parse import parse_qs, quote
from uuid import uuid4

from mediaflow.application.accounts import AccountService
from mediaflow.application.api_tokens import ApiTokenService
from mediaflow.application.automation import ProcessingWorkerService
from mediaflow.application.automation_definition_occurrence import (
    AutomationDefinitionOccurrenceService,
)
from mediaflow.application.automation_execution_authority import (
    AutomationExecutionAuthority,
    AutomationExecutionIntentError,
)
from mediaflow.application.automation_run_once import (
    AutomationRunOnceService,
)
from mediaflow.application.automation_settings import (
    AutomationSettingsPublicationError,
    AutomationSettingsService,
)
from mediaflow.application.automation_workspace_commands import (
    AutomationWorkspaceCommandService,
)
from mediaflow.application.configuration_objects import (
    CandidateValidationFailed,
    ConfigurationObjectService,
    WebhookDefinitionRemoved,
    WebhookIdentifierInUse,
)
from mediaflow.application.configuration_snapshot import (
    InvalidWebhookSecretReference,
    ManagedConfigurationService,
)
from mediaflow.application.explore import ExploreService
from mediaflow.application.manual_organize import ManualOrganizeIntentService
from mediaflow.application.manual_organize_execution import ManualOrganizeExecutionService
from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
from mediaflow.application.manual_recovery_continuation import (
    ManualRecoveryContinuationError,
    ManualRecoveryContinuationService,
)
from mediaflow.application.manual_task_continuation import (
    ManualTaskContinuationError,
    ManualTaskContinuationService,
)
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.application.notification import (
    NotificationPublisher,
    task_terminal_observer,
)
from mediaflow.application.notification_delivery import (
    DELIVERY_LEASE_DEFAULT_SECONDS,
    NotificationDeliveryService,
)
from mediaflow.application.operations_lifecycle import (
    OperationsLifecycleConflict,
    TaskLifecycleService,
    bounded_failure_document,
    bounded_identity_path,
    require_cancellable,
    task_item_operator_document,
    task_operator_document,
    task_result_operator_document,
)
from mediaflow.application.package_exchange import PackageExchangeService
from mediaflow.application.processing_checkpoint import ProcessingCheckpointService
from mediaflow.application.recovery_admission import RecoveryAdmissionService
from mediaflow.application.resident_services import ResidentServiceService
from mediaflow.application.rules_object_analysis import RulesObjectAnalysisService
from mediaflow.application.rules_workspace_commands import (
    RULE_FAMILIES as RULE_WORKSPACE_FAMILIES,
)
from mediaflow.application.rules_workspace_commands import (
    RulesWorkspaceCommandService,
)
from mediaflow.application.storage_browser import (
    RuntimeFilesBrowserService,
    StorageBrowserError,
)
from mediaflow.application.system_settings import (
    SystemSettingsService,
    SystemSettingsValidationError,
)
from mediaflow.application.task_item_recovery import TaskItemRecoveryError, TaskItemRecoveryService
from mediaflow.application.task_scheduling import TaskSchedulingService
from mediaflow.application.webhook_test import WebhookTestService
from mediaflow.domain.api_tokens import (
    ApiTokenAdmissionError,
    AuthenticatedApiToken,
)
from mediaflow.domain.automation import (
    AutomationQueueFull,
)
from mediaflow.domain.automation_settings import AutomationEngineSettingsError
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationActivationConflict,
    ConfigurationFirstDraftConflict,
    ConfigurationObjectKind,
    ConfigurationObjectReferenced,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ResourceLibrarySaveError,
    RulesWorkspaceSaveError,
    RuntimeConfigurationNotConfigured,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.explore import ExploreError, ExploreErrorCode
from mediaflow.domain.failure import failure_document
from mediaflow.domain.logging import LogLevel
from mediaflow.domain.manual_organize import ManualIntentError
from mediaflow.domain.manual_safety import redact_manual_text, redact_manual_value
from mediaflow.domain.notification import (
    NotificationDeliveryConflict,
    WebhookFieldError,
)
from mediaflow.domain.package_exchange import (
    PackageExchangeError,
)
from mediaflow.domain.recovery import RecoveryAdmissionError, RecoveryAdmissionReason
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal, SecurityAuditRecord
from mediaflow.domain.system_settings import (
    SystemSettings,
)
from mediaflow.domain.task_persistence import (
    PersistentTaskStatus,
)
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION
from mediaflow.infrastructure.webhook import UrllibWebhookTransport
from mediaflow.interfaces.api_http import (
    ApiPermissionDenied,
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.authentication_routes import (
    PUBLIC_ACCOUNT_PATHS,
    AuthenticationRoutes,
    expired_session_cookie,
    same_origin_request,
)
from mediaflow.interfaces.authentication_routes import (
    SESSION_COOKIE_NAME as SESSION_COOKIE_NAME,
)
from mediaflow.interfaces.automation_commands import AutomationCommandRoutes
from mediaflow.interfaces.automation_inventory import AutomationInventoryCursorStale
from mediaflow.interfaces.automation_read_routes import AutomationReadRoutes
from mediaflow.interfaces.configuration_object_routes import ConfigurationObjectRoutes
from mediaflow.interfaces.configuration_readiness import ConfigurationReadiness
from mediaflow.interfaces.configuration_routes import ConfigurationRoutes
from mediaflow.interfaces.files_browse_routes import browse_files
from mediaflow.interfaces.library_configuration_routes import LibraryConfigurationRoutes
from mediaflow.interfaces.manual_discovery_documents import ManualDiscoveryDocuments
from mediaflow.interfaces.manual_discovery_routes import ManualDiscoveryRoutes
from mediaflow.interfaces.manual_organize_documents import ManualOrganizeDocuments
from mediaflow.interfaces.manual_organize_routes import ManualOrganizeRoutes
from mediaflow.interfaces.notification_routes import NotificationRoutes
from mediaflow.interfaces.operations_runs import (
    TASK_COMMAND_FILTER,
)
from mediaflow.interfaces.operator_documents import (
    task_lifecycle_for_principal,
)
from mediaflow.interfaces.pagination import (
    CursorDirection,
    DecodedCursor,
    decode_directional_cursor,
    list_page,
    page_cursor,
    page_window,
    parse_bounded_limit,
)
from mediaflow.interfaces.rules_routes import RulesRoutes
from mediaflow.interfaces.runtime_publication import (
    BindingPreparationError,
    PublishSuccessor,
    publish_with_runtime_binding,
)
from mediaflow.interfaces.storage_routes import StorageRoutes
from mediaflow.interfaces.system_routes import PublishSettings, SystemRoutes
from mediaflow.interfaces.task_center_routes import TaskCenterRoutes
from mediaflow.interfaces.v2_ui import v2_ui_asset
from mediaflow.interfaces.webhook_publication import WebhookPublication
from mediaflow.interfaces.worker_routes import WorkerRoutes

# A submitted Task command filter is a bounded work-kind token; the repository
# matches it against the exact command and its own ``<kind>:<identity>``
# continuation family.
# The bounded Automation definition identity grammar shared by the definition
# reads and the execution-record selector: one URI-safe, length-bounded token.

# Historical Task/Job/TaskItem/Result keys that must never leave the API: claim
# and fence evidence, internal scope hints and fingerprint values.  The V2
# Operations projection uses an explicit allowlist on top of this filter.
# The current V2 static security policy. Its posters are loaded directly from
# the fixed TMDB image host and nothing else; every other directive keeps the
# shared static hardening.
# The current HTTP API shares one unversioned namespace: the segments after
# ``/api`` identify the resource family directly, and those same segments drive
# dispatch, Active/permission decisions and audit classification. A retired
# versioned prefix is an ordinary unknown route: it ends with the JSON 404
# before authentication, so no old client can reach a business service.
_API_ROOT = "/api"


_RETIRED_API_NAMESPACES = frozenset({"v1", "v2"})

_V2_STATIC_CSP = (
    "default-src 'self'; connect-src 'self'; "
    "script-src 'self'; style-src 'self'; img-src 'self' https://image.tmdb.org; "
    "object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'none'"
)

# One normalized HTTP status per Explore failure category. Upstream TMDB
# 401/403 surface as their own HTTP status with a ``provider_*`` body code, so
# a client can distinguish them from this API's own ``unauthorized``/
# ``forbidden`` answers and never clears the connected principal on an
# upstream credential failure.
_EXPLORE_HTTP_STATUS: dict[ExploreErrorCode, int] = {
    ExploreErrorCode.INVALID_REQUEST: 400,
    ExploreErrorCode.NOT_FOUND: 404,
    ExploreErrorCode.PROVIDER_AUTHENTICATION: 401,
    ExploreErrorCode.PROVIDER_PERMISSION: 403,
    ExploreErrorCode.PROVIDER_RATE_LIMITED: 429,
    ExploreErrorCode.PROVIDER_TIMEOUT: 504,
    ExploreErrorCode.PROVIDER_UNAVAILABLE: 502,
    ExploreErrorCode.PROVIDER_MALFORMED: 502,
    ExploreErrorCode.PROVIDER_NOT_CONFIGURED: 503,
}
#: Read-only Explore failures where repeating the identical request is a
#: useful, safe recovery without any operator configuration change.
_EXPLORE_RETRYABLE: frozenset[ExploreErrorCode] = frozenset(
    {
        ExploreErrorCode.PROVIDER_RATE_LIMITED,
        ExploreErrorCode.PROVIDER_TIMEOUT,
        ExploreErrorCode.PROVIDER_UNAVAILABLE,
        ExploreErrorCode.PROVIDER_MALFORMED,
    }
)

_HIDDEN_DOCUMENT_FIELDS = frozenset(
    {
        "claim_token",
        "scope_path",
        "source_scope",
        "definition_fingerprint",
        "source_fingerprint",
        "source_occurrence_id",
        # The exact file-lock owner generation is an execution fence, not an
        # operator value: it must never appear in a Files/Operations document.
        "lock_owner_token",
    }
)


def _collection_scope(status: str | None, command: str | None) -> str:
    """Deterministic cursor scope binding the submitted collection filters."""

    return f"status={status or 'all'};command={command or 'all'}"


class _CurrentConfiguredPermissionAuthority:
    """Resolve principal permissions from the current managed configuration."""

    def __init__(
        self, fallback, configuration_service=None, account_service=None, api_tokens=None
    ) -> None:
        self._fallback = tuple(fallback)
        self._configuration_service = configuration_service
        self._account_service = account_service
        self._api_tokens = api_tokens
        if configuration_service is not None:
            self._runtime_snapshot_validator = configuration_service.validate_runtime_snapshot

    def token_owner(self, principal_id: str) -> str | None:
        return self._api_tokens.issuing_account_id(principal_id) if self._api_tokens else None

    def has_permission(self, principal_id: str, permission: str | ApiPermission) -> bool:
        if self._account_service is not None:
            return self._account_service.has_permission(principal_id, permission)
        principals = self._current_principals()
        expected = permission.value if isinstance(permission, ApiPermission) else str(permission)
        for principal in principals:
            if principal.principal_id != principal_id:
                continue
            if getattr(principal, "enabled", True) is not True:
                return False
            permissions = getattr(principal, "permissions", ())
            return any(
                item == permission or getattr(item, "value", str(item)) == expected
                for item in permissions
            )
        return False

    def _current_principals(self):
        if self._configuration_service is None:
            return self._fallback
        active = self._configuration_service.active()
        if active is None:
            raise RuntimeError("managed Active configuration is unavailable")
        from mediaflow.infrastructure.runtime_configuration import load_runtime_configuration

        runtime = load_runtime_configuration(active.document)
        return runtime.api_principals


@dataclass(frozen=True)
class _ApiRuntimeBinding:
    """One immutable set of config-derived API behavior and its snapshot pin."""

    snapshot_id: str | None
    snapshot_digest: str | None
    maximum_active_jobs: int
    system_status: object | None
    metadata_policies: tuple
    files_browser: RuntimeFilesBrowserService | None = None
    runtime_settings: dict[str, object] | None = None
    #: The saved Automation Task Definitions of this exact Active revision and a
    #: checker that proves one mutation-authorized Task still holds its live
    #: reusable authority.  Both belong to the revision, not to the process, so
    #: a continuation can never be advertised or admitted under another
    #: revision's definitions.
    automation_task_definitions: tuple = ()


class MediaFlowApi:
    """Small WSGI transport over persistence and queue application boundaries."""

    #: Deterministic page limit for the Operations Automation list: the exact
    #: published definitions share one bounded page that matches the frontend
    #: normalizer contract (more than 100 items fails closed).
    AUTOMATION_DEFINITIONS_PAGE_LIMIT = 100

    #: Deterministic page limit for the Operations Notification list: the
    #: published Webhook definitions share one bounded page that matches the
    #: frontend normalizer contract (more than 100 items fails closed).
    #: The supported ResourceLibrary include/exclude/stability policy fields the
    #: Files Save/edit surface accepts alongside the five immutable basics.  A
    #: request that omits them preserves the exact existing object, so every
    #: legacy client keeps its current behavior.

    def __init__(
        self,
        repository,
        *,
        principals: tuple[ResolvedApiPrincipal, ...] = (),
        account_service: AccountService | None = None,
        maximum_active_jobs: int | None = None,
        initial_maximum_active_jobs: int = 100,
        system_status=None,
        metadata_policies=(),
        configuration_service: ManagedConfigurationService | None = None,
        configuration_snapshot_id: str | None = None,
        configuration_snapshot_digest: str | None = None,
        bootstrap_document: object | None = None,
        metadata_provider_registry_factory=None,
        storage_adapters=None,
        storage_browser_cursor_secret: bytes | str | None = None,
        recovery_snapshot_validator: Callable[[str, str], None] | None = None,
        manual_intent_service: ManualOrganizeIntentService | None = None,
        manual_preview_service: ManualOrganizePreviewService | None = None,
        manual_execution_service: ManualOrganizeExecutionService | None = None,
        manual_recovery_service: ManualRecoveryContinuationService | None = None,
        media_discovery_service=None,
        automation_run_once_service=None,
        management_only: bool = False,
        worker_service: ProcessingWorkerService | None = None,
        webhook_transport: object | None = None,
        resident_services: ResidentServiceService | None = None,
    ) -> None:
        if not principals and account_service is None:
            raise ValueError("a database account service or focused test authority is required")
        self._repository = repository
        self._principals = principals
        self._accounts = account_service
        # Issued bearer tokens belong to the account runtime: they are minted,
        # listed and revoked by an administrator session and authenticate
        # against the same durable rows.  The fixed-principal focused
        # authorities keep their existing construction path and never expose
        # repository capabilities they do not use.
        self._api_tokens = ApiTokenService(repository) if account_service is not None else None
        self._runtime_snapshot_validator = recovery_snapshot_validator
        self._storage_adapters = dict(storage_adapters or {})
        self._configuration_service = configuration_service
        self._authentication = AuthenticationRoutes(
            accounts=self._accounts,
            api_tokens=self._api_tokens,
            principals=self._principals,
            configuration_required=self._configuration_required,
            audit=self._audit,
        )
        self._management_only = bool(management_only)
        self._attach_task_terminal_notifications()
        # A cursor minted by one API/CLI process must be verifiable by a later
        # one, so the shared runtime browser and the setup storage picker use
        # the same persisted internal key when no explicit secret is injected
        # (focused tests still inject their own).
        if storage_browser_cursor_secret is None and configuration_service is not None:
            storage_browser_cursor_secret = configuration_service.storage_browser_cursor_key()
        self._storage_browser_cursor_secret = storage_browser_cursor_secret
        self._maximum_active_jobs_override = maximum_active_jobs
        self._manual_intents = manual_intent_service
        if self._manual_intents is None and configuration_service is not None:
            self._manual_intents = ManualOrganizeIntentService(
                repository,
                configuration_service,
                storage_factory=lambda runtime, ids: runtime.create_storages(
                    external=self._storage_adapters, storage_ids=ids
                ),
            )
        self._manual_previews = manual_preview_service
        if self._manual_previews is None and self._manual_intents is not None:
            self._manual_previews = ManualOrganizePreviewService(
                repository,
                self._manual_intents,
                configuration_service=configuration_service,
                metadata_provider_registry_factory=metadata_provider_registry_factory,
            )
        # The RO-6 bounded selected-scope discovery stage shares this API's
        # exact pinned Active revision and Storage adapters, and hands its frozen
        # source list to the same manual intent authority.  It grants no
        # execution permission and performs metadata-only Storage reads.
        self._media_discovery = media_discovery_service
        if self._media_discovery is None and self._manual_intents is not None:
            self._media_discovery = MediaDiscoveryService(
                repository,
                self._manual_intents,
                configuration_service=configuration_service,
                preview_service=self._manual_previews,
                storage_factory=lambda runtime, ids: runtime.create_storages(
                    external=self._storage_adapters, storage_ids=ids
                ),
            )
        # Definition-bound Run once composes the existing bounded discovery, the
        # existing manual intent admission and the existing exact Preview.  It
        # adds no second queue, no dummy Job and no mutation authority: only the
        # separate explicit execution confirmation can reach OrganizerExecutor.
        self._automation_run_once = automation_run_once_service
        if (
            self._automation_run_once is None
            and self._media_discovery is not None
            and self._manual_previews is not None
        ):
            self._automation_run_once = AutomationRunOnceService(
                self._media_discovery,
                self._manual_previews,
                repository=repository,
                configuration_service=configuration_service,
            )
        if self._automation_run_once is not None:
            binder = getattr(self._automation_run_once, "bind_execution_authority", None)
            if callable(binder):
                binder(
                    repository,
                    configuration_service,
                    _CurrentConfiguredPermissionAuthority(
                        self._principals, configuration_service, self._accounts
                    ),
                )
        self._configuration_objects = (
            ConfigurationObjectService(
                configuration_service,
                metadata_provider_registry_factory=metadata_provider_registry_factory,
                storage_adapters=storage_adapters,
                storage_browser_cursor_secret=storage_browser_cursor_secret,
            )
            if configuration_service is not None
            else None
        )
        # The V2 rules workspace reuses that same application service, so a typed
        # Save cannot diverge from current API/CLI normalization, validation, audit,
        # concurrency or checked activation semantics; it only composes the focused
        # object change and delegates publication.
        self._rules_workspace = (
            RulesWorkspaceCommandService(self._configuration_objects)
            if self._configuration_objects is not None
            else None
        )
        # RO-4's object-scoped analysis reuses the exact candidate composition and
        # the production engines through this one shared boundary, so a local test
        # cannot diverge from Save/Preview semantics or become a second authority.
        self._rules_analysis = (
            RulesObjectAnalysisService(self._rules_workspace, self._configuration_objects)
            if self._rules_workspace is not None and self._configuration_objects is not None
            else None
        )
        self._system_settings = (
            SystemSettingsService(
                configuration_service,
                runtime_snapshot_provider=lambda: self._runtime_settings_evidence(),
            )
            if configuration_service is not None
            else None
        )
        # The focused four-field Automation engine settings command and its
        # per-consumer adoption readback.  It composes the same managed
        # publication authority as every other checked Save and reads adoption
        # only from each resident process's own durable report.
        self._automation_settings = (
            AutomationSettingsService(
                configuration_service,
                resident_repository=repository,
                expected_schema_version=SCHEMA_VERSION,
            )
            if configuration_service is not None
            else None
        )
        self._package_exchange = (
            PackageExchangeService(
                configuration_service,
                self._repository,
                publisher=(
                    self._configuration_objects.publish_document
                    if self._configuration_objects is not None
                    else None
                ),
            )
            if configuration_service is not None
            else None
        )
        self._webhook_tests = (
            WebhookTestService(
                configuration_service,
                webhook_transport if webhook_transport is not None else UrllibWebhookTransport(),
                audit_repository=self._repository,
            )
            if configuration_service is not None
            else None
        )
        self._notification_deliveries = NotificationDeliveryService(
            self._repository,
            audit_repository=self._repository,
            target_resolver=(
                self._notification_recovery_targets if configuration_service else None
            ),
        )
        # The read-only Explore application service holds only the lazy
        # provider-registry factory: no Provider is constructed or contacted
        # here, and no Active/runtime binding is changed by its existence.
        self._explore = ExploreService(metadata_provider_registry_factory)
        self._bootstrap_document = bootstrap_document
        from mediaflow.infrastructure.runtime_configuration import (
            is_minimal_management_bootstrap,
        )

        self._management_only = bool(
            management_only
            or getattr(configuration_service, "management_only", False)
            or (
                bootstrap_document is not None
                and is_minimal_management_bootstrap(bootstrap_document)
            )
        )
        self._configuration_snapshot_id = configuration_snapshot_id
        self._configuration_snapshot_digest = configuration_snapshot_digest
        # Resident-service presence is optional so an embedded/WSGI deployment
        # that constructs the API without a durable database still answers the
        # configuration surfaces it always supported.
        self._resident_services = resident_services
        snapshot_validator = (
            configuration_service.validate_runtime_snapshot
            if configuration_service is not None
            else recovery_snapshot_validator
        )
        self._checkpoint_service = ProcessingCheckpointService(
            repository,
            snapshot_validator=snapshot_validator,
        )
        # One newly admitted Files manual Task continues its own review instead
        # of minting a legacy recovery Job: this boundary re-registers that same
        # Task's zero-mutation analysis through the scheduling kernel.  Work
        # admitted before the kernel switch keeps its original Job path.  A
        # Scheduler/Run once admitted Task re-enters its own analysis through
        # the same kernel; the factory keeps the shared capacity current with
        # the Active runtime binding.
        self._manual_task_continuation = ManualTaskContinuationService(
            repository,
            self._media_discovery,
            checkpoint_service=self._checkpoint_service,
            scheduling=lambda: TaskSchedulingService(
                repository,
                capacity=self._runtime_binding.maximum_active_jobs,
            ),
        )
        self._task_item_recovery = TaskItemRecoveryService(
            repository,
            checkpoint_service=self._checkpoint_service,
            configuration_service=configuration_service,
            metadata_provider_registry_factory=metadata_provider_registry_factory,
        )
        self._manual_execution = manual_execution_service
        if self._manual_execution is None and self._manual_previews is not None:
            self._manual_execution = ManualOrganizeExecutionService(
                repository,
                self._manual_previews,
                self._manual_intents,
                checkpoint_service=self._checkpoint_service,
            )
        if self._manual_execution is not None:
            # A summary was prepared under its own immutable pin.  Confirming it
            # re-enters today's shared organizing queue, so admission must read
            # the current refreshed system allowance rather than that old pin.
            binder = getattr(self._manual_execution, "bind_scheduling_capacity", None)
            if callable(binder):
                binder(lambda: self._runtime_binding.maximum_active_jobs)
        self._manual_recovery = manual_recovery_service
        if (
            self._manual_recovery is None
            and self._manual_intents is not None
            and self._manual_previews is not None
            and self._manual_execution is not None
        ):
            self._manual_recovery = ManualRecoveryContinuationService(
                repository,
                intent_service=self._manual_intents,
                preview_service=self._manual_previews,
                execution_service=self._manual_execution,
                checkpoint_service=self._checkpoint_service,
            )
        from mediaflow.application.automation_execution_intent import (
            assert_schedule_continuity,
            live_definition,
            resolve_principal,
        )

        if configuration_service is not None:
            configuration_service.bind_automation_publication_authority(
                _CurrentConfiguredPermissionAuthority(
                    self._principals, configuration_service, self._accounts, self._api_tokens
                )
            )
        self._automation_execution_authority = AutomationExecutionAuthority(
            repository,
            permission_authority=_CurrentConfiguredPermissionAuthority(
                self._principals, configuration_service, self._accounts
            ),
            publication_principal_resolver=(
                lambda job, definition: resolve_principal(configuration_service, job, definition)
            )
            if configuration_service is not None
            else None,
            live_intent_checker=(
                lambda job, definition: assert_schedule_continuity(
                    configuration_service, job, definition
                )
            )
            if configuration_service is not None
            else None,
            live_definition_resolver=(
                lambda definition_id: live_definition(configuration_service, definition_id)
            )
            if configuration_service is not None
            else None,
        )
        self._automation_occurrences = AutomationDefinitionOccurrenceService(repository)
        self._automation_occurrences.attach_checkpoint_service(self._checkpoint_service)
        # The V2 Automation workspace reuses the same managed-object authority as
        # the current API/CLI, so one checked Save cannot diverge from normalization,
        # validation, audit, concurrency or checked activation semantics; it only
        # composes the focused definition change and delegates publication.
        self._automation_workspace = (
            AutomationWorkspaceCommandService(self._configuration_objects)
            if self._configuration_objects is not None
            else None
        )
        if self._automation_workspace is not None:
            # The workspace's historical definition resolution reads the
            # definition's newest durable occurrence through this bounded
            # reader so a retained occurrence pins the exact published
            # revision its run used.  It is a read-only dependency.
            self._automation_workspace.bind_occurrence_store(
                lambda definition_id: self._automation_occurrences.latest(definition_id)
            )
        self._recovery_admission = RecoveryAdmissionService(
            repository,
            snapshot_validator=snapshot_validator,
            checkpoint_service=self._checkpoint_service,
        )
        self._worker_service = worker_service
        if self._worker_service is None:
            try:
                has_worker = hasattr(repository, "register_worker")
            except AssertionError:
                has_worker = False
            if has_worker:
                self._worker_service = ProcessingWorkerService(
                    repository,
                    active_configuration_snapshot_id=configuration_snapshot_id,
                    active_configuration_snapshot_digest=configuration_snapshot_digest,
                    # The API composition root passes the real runtime schema
                    # explicitly so readiness here can never drift from the
                    # database this process actually opened.
                    runtime_schema_version=SCHEMA_VERSION,
                )
        self._runtime_binding_lock = threading.RLock()
        self._runtime_binding = self._build_runtime_binding(
            snapshot_id=configuration_snapshot_id,
            snapshot_digest=configuration_snapshot_digest,
            maximum_active_jobs=(
                initial_maximum_active_jobs if maximum_active_jobs is None else maximum_active_jobs
            ),
            system_status=system_status,
            metadata_policies=tuple(metadata_policies),
        )

    @staticmethod
    def _request_path(value: object) -> str:
        """The decoded request path.

        WSGI hands ``PATH_INFO`` over as the URL bytes decoded with latin-1.
        Restoring the UTF-8 text is what lets a published identity containing
        non-ASCII characters address its own object; a path that is not UTF-8
        round-trips unchanged, so every ASCII route keeps its exact value.
        """

        text = str(value)
        try:
            return text.encode("latin-1").decode("utf-8")
        except UnicodeError:
            return text

    def __call__(self, environ: dict, start_response: Callable) -> Iterable[bytes]:
        method = str(environ.get("REQUEST_METHOD", "GET")).upper()
        path = self._request_path(environ.get("PATH_INFO", "/"))
        request_id = str(uuid4())
        try:
            if path == "/health" and method == "GET":
                return self._response(
                    start_response,
                    200,
                    self._health_document(),
                )
            if path in PUBLIC_ACCOUNT_PATHS:
                return self._authentication.account(
                    method, path, environ, start_response, request_id
                )
            if path == _API_ROOT or path.startswith(_API_ROOT + "/"):
                if self._is_retired_api_path(path):
                    return self._error(start_response, 404, "not_found", "route was not found")
                principal, invalid_session = self._authentication.authenticate(environ)
                if principal is None:
                    self._audit(
                        environ, request_id, None, method, path, "authenticate", "denied", 401
                    )
                    extra_headers = (expired_session_cookie(),) if invalid_session else ()
                    return self._error(
                        start_response,
                        401,
                        "unauthorized",
                        "sign in with an account to continue",
                        challenge=not invalid_session,
                        extra_headers=extra_headers,
                    )
                if (
                    getattr(principal, "session_id", None) is not None
                    and method not in {"GET", "HEAD", "OPTIONS"}
                    and not same_origin_request(environ)
                ):
                    self._audit(
                        environ,
                        request_id,
                        principal,
                        method,
                        path,
                        "cross_site_write",
                        "denied",
                        403,
                    )
                    return self._error(
                        start_response,
                        403,
                        "cross_site_write_rejected",
                        "The write request did not come from the same origin.",
                        details={
                            "durableState": "no business or media state changed",
                            "retrySafe": True,
                            "nextAction": (
                                "reload MediaFlow and submit the action from the open page"
                            ),
                        },
                    )
                if not self._suppress_file_detail_audit(path, method, principal):
                    self._audit(
                        environ, request_id, principal, method, path, "request", "started", 0
                    )
                statuses = []

                def capture(status, headers):
                    statuses.append(int(status.split()[0]))
                    return start_response(status, headers)

                result = self._dispatch(method, path, environ, capture, principal)
                status = statuses[0] if statuses else 500
                self._safe_audit(
                    environ,
                    request_id,
                    principal,
                    method,
                    path,
                    "request",
                    "allowed" if status < 400 else "denied",
                    status,
                )
                return result
            # Web navigation and built static assets share the canonical root.
            # Nothing here authenticates or resolves configuration: the SPA
            # boundary only ever returns built artifact bytes.
            if method != "GET":
                return self._error(start_response, 405, "method_not_allowed", "GET required")
            ui_asset = v2_ui_asset(path)
            if ui_asset is None:
                return self._error(start_response, 404, "not_found", "route was not found")
            content_type, body = ui_asset
            return self._static_response(
                start_response,
                content_type,
                body,
                content_security_policy=_V2_STATIC_CSP,
            )
        except ApiTokenAdmissionError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "admission",
                "denied",
                error.status,
            )
            route = self._audit_route(path)
            next_action = "use a current credential with permission and review the work"
            if route.endswith("/recovery/continue"):
                next_action = "use a current credential with permission to continue this same item"
            elif route in {
                "/api/operations/organize/discoveries/{id}/analyze",
                "/api/operations/organize/intents/{id}/previews",
            }:
                next_action = (
                    "use a current credential with permission to continue analysis "
                    "of this same organizing work"
                )
            return self._error(
                start_response,
                error.status,
                error.code,
                str(error),
                details={
                    "durableState": "no_new_work_admitted",
                    "sideEffects": "none",
                    "nextAction": next_action,
                },
            )
        except ApiPermissionDenied as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "permission",
                "denied",
                403,
            )
            return self._error(start_response, 403, "forbidden", str(error))
        except AutomationExecutionIntentError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "automation-execution-intent",
                "denied" if error.status < 500 else "error",
                error.status,
            )
            details = {
                "durableState": error.durable_state,
                "sideEffects": "none",
                "retrySafe": error.retry_safe,
                "nextAction": error.next_action,
                **error.details,
            }
            return self._error(
                start_response,
                error.status,
                error.code,
                str(error),
                details=details,
            )
        except RecoveryAdmissionError as error:
            reason = error.reason
            status = (
                404
                if reason
                in {
                    RecoveryAdmissionReason.UNKNOWN_ITEM,
                    RecoveryAdmissionReason.ITEM_TASK_MISMATCH,
                }
                else 503
                if reason is RecoveryAdmissionReason.SNAPSHOT_UNAVAILABLE
                else 403
                if reason is RecoveryAdmissionReason.INSUFFICIENT_AUTHORITY
                else 400
                if reason
                in {
                    RecoveryAdmissionReason.INVALID_INPUT,
                    RecoveryAdmissionReason.INVALID_ACTION,
                    RecoveryAdmissionReason.INVALID_VERSION,
                }
                else 409
            )
            not_found = reason in {
                RecoveryAdmissionReason.UNKNOWN_ITEM,
                RecoveryAdmissionReason.ITEM_TASK_MISMATCH,
            }
            details: dict[str, object] = {"sideEffects": "none"}
            if not not_found:
                details["reason"] = reason.value
            if error.current_checkpoint_version and not not_found:
                details["currentCheckpointVersion"] = error.current_checkpoint_version
            if error.existing_request is not None and not not_found:
                details["existingRequest"] = error.existing_request.document()
                details["nextAction"] = error.existing_request.next_action
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "recovery-admission",
                "denied",
                status,
            )
            return self._error(
                start_response,
                status,
                "not_found" if not_found else "recovery_admission_rejected",
                "TaskItem was not found" if not_found else "recovery request was not admitted",
                details=details,
            )
        except AutomationQueueFull as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "request",
                "denied",
                409,
            )
            return self._error(
                start_response,
                409,
                "queue_full",
                str(error),
                details={
                    "durableState": "no new Task or continuation was admitted",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "wait for an active Task to finish, then submit the same request again"
                    ),
                },
            )
        except AutomationSettingsPublicationError as error:
            # Focused engine-settings publication failure: the four-field scope,
            # preserved previous Active and bounded next action stay explicit.
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "automation-engine-settings",
                "conflict" if error.status < 500 else "error",
                error.status,
            )
            return self._error(
                start_response,
                error.status,
                error.code,
                str(error),
                details=error.details,
            )
        except AutomationEngineSettingsError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "automation-engine-settings",
                "validation_failed",
                422,
            )
            return self._error(
                start_response,
                422,
                error.code,
                str(error),
                details={
                    **error.as_detail(),
                    "durableState": "active_unchanged",
                    "sideEffects": "none",
                    "retrySafe": True,
                },
            )
        except AutomationDefinitionSaveError as error:
            # Handled before the generic page-local Save family because the
            # Automation error adds the affected definition/stage/authority state
            # the operator needs to continue; the bounded details stay secret-free.
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "automation-definition-save",
                "conflict" if error.status < 500 else "error",
                error.status,
            )
            return self._error(
                start_response,
                error.status,
                error.code,
                str(error),
                details=error.details,
            )
        except RulesWorkspaceSaveError as error:
            # Handled before the generic page-local Save family because the
            # rules-workspace error adds the affected object/stage identity that
            # the operator needs to continue; the bounded details stay secret-free.
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "rules-workspace-save",
                "conflict" if error.status < 500 else "error",
                error.status,
            )
            return self._error(
                start_response,
                error.status,
                error.code,
                str(error),
                details=error.details,
            )
        except ResourceLibrarySaveError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "resource-library-save",
                "conflict" if error.status < 500 else "error",
                error.status,
            )
            return self._error(
                start_response,
                error.status,
                error.code,
                str(error),
                details=error.details,
            )
        except ConfigurationActivationConflict as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "configuration",
                "conflict",
                409,
            )
            is_library_save = self._is_page_local_save(path, method)
            is_document_publish = method == "POST" and path in {
                "/api/configuration/publish",
                "/api/configuration/packages",
            }
            details = {
                key: value
                for key, value in {
                    "revisionId": error.revision_id,
                    "currentRevisionId": error.current_revision_id,
                    "currentVersion": error.current_version,
                    "currentDigest": error.current_digest,
                    "durableState": (
                        "active_winner_preserved"
                        if (is_library_save or is_document_publish) and error.current_revision_id
                        else (
                            "draft_preserved_active_unchanged"
                            if error.current_revision_id
                            else "draft_preserved"
                        )
                    ),
                    "candidateState": (
                        "not_published" if is_library_save or is_document_publish else None
                    ),
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        error.next_action
                        or "refresh the current Active/Draft, review the diff, and revalidate"
                    ),
                }.items()
                if value is not None
            }
            return self._error(
                start_response,
                409,
                "configuration_conflict",
                str(error),
                details=details,
            )
        except ConfigurationFirstDraftConflict as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "configuration-first-draft",
                "conflict",
                409,
            )
            existing = error.revision.summary() if error.revision is not None else None
            details = {
                key: value
                for key, value in {
                    "revisionId": error.revision_id,
                    "version": error.version,
                    "digest": error.digest,
                    "existingRevision": existing,
                    "durableState": error.durable_state,
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": error.next_action,
                    "resumeAction": (
                        {
                            "method": "GET",
                            "path": (f"/api/configuration/revisions/{error.revision_id}"),
                        }
                        if error.revision_id
                        else None
                    ),
                }.items()
                if value is not None
            }
            return self._error(
                start_response,
                409,
                "configuration_first_draft_conflict",
                str(error),
                details=details,
            )
        except ConfigurationVersionConflict as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "configuration",
                "conflict",
                409,
            )
            is_library_save = self._is_page_local_save(path, method)
            details = {
                key: value
                for key, value in {
                    "revisionId": error.revision_id,
                    "currentVersion": error.current_version,
                    "currentDigest": error.current_digest,
                    "durableState": (
                        "active_winner_preserved"
                        if is_library_save and error.current_version is not None
                        else error.durable_state or "draft_preserved"
                    ),
                    "candidateState": ("not_published" if is_library_save else None),
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": error.next_action
                    or "refresh the Draft, review the current version, and edit again",
                }.items()
                if value is not None
            }
            return self._error(
                start_response,
                409,
                "configuration_version_conflict",
                str(error),
                details=details,
            )
        except WebhookDefinitionRemoved as error:
            # The submitted form named a definition that left the exact Active
            # it was read from. Nothing was written and the served Active is
            # intact, so the card can say this request saved nothing.
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "configuration",
                "conflict",
                409,
            )
            return self._error(
                start_response,
                409,
                "webhook_definition_not_found",
                str(error),
                details={
                    "durableState": "active_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "read the current Webhook list; this form was not saved",
                },
            )
        except WebhookIdentifierInUse as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "configuration",
                "conflict",
                409,
            )
            return self._error(
                start_response,
                409,
                "webhook_id_already_exists",
                str(error),
                details={
                    "field": "id",
                    "durableState": "active_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "请更换标识符，再保存。",
                },
            )
        except NotificationDeliveryConflict as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "notification-recovery",
                "denied",
                409,
            )
            details: dict[str, object] = {
                "deliveryId": (error.delivery.delivery_id if error.delivery is not None else None),
                "action": error.action,
                "durableState": "delivery_preserved_no_change",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": (
                    "reload the delivery and inspect its current durable state before "
                    "choosing a recovery action"
                ),
            }
            if error.delivery is not None:
                details["delivery"] = self._notification_deliveries.delivery_document(
                    error.delivery,
                    now=datetime.now(UTC),
                    lease_seconds=self._notification_delivery_lease_seconds(),
                )
            return self._error(
                start_response,
                409,
                "notification_delivery_conflict",
                str(error),
                details=details,
            )
        except RuntimeConfigurationNotConfigured as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "runtime-admission",
                "denied",
                503,
            )
            is_library_save = self._is_page_local_save(path, method)
            return self._error(
                start_response,
                503,
                "runtime_not_configured",
                str(error),
                details={
                    "managementReady": True,
                    "setupRequired": True,
                    "runtimeConfigured": False,
                    "workflowAvailable": False,
                    "durableState": (
                        "no_active_configuration" if is_library_save else "no_workflow_work_created"
                    ),
                    "candidateState": "not_saved" if is_library_save else None,
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "create or resume the first setup Draft, complete guided setup, "
                        "validate it, and activate it"
                    ),
                },
            )
        except SystemSettingsValidationError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "system-settings",
                "validation_failed",
                422,
            )
            return self._error(
                start_response,
                422,
                "system_settings_invalid",
                str(error),
                details={
                    "errors": error.errors,
                    "durableState": "active_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "correct invalid settings values and submit again",
                },
            )
        except ConfigurationObjectReferenced as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "configuration",
                "conflict",
                409,
            )
            media_library_disable = (
                method == "PUT"
                and path.startswith("/api/media-libraries/")
                and error.kind is ConfigurationObjectKind.MEDIA_LIBRARY
            )
            return self._error(
                start_response,
                409,
                "configuration_object_referenced",
                str(error),
                details={
                    "objectKind": error.kind.value,
                    "objectId": error.object_id,
                    "referenceCount": error.reference_count,
                    "references": list(error.references),
                    "referenceItems": [item.document() for item in error.reference_items],
                    "referenceEvidence": (
                        error.reference_evidence.document()
                        if error.reference_evidence is not None
                        else {
                            "total": error.reference_count,
                            "items": [{"label": label} for label in error.references],
                            "truncated": error.references_truncated,
                        }
                    ),
                    "referencesTruncated": error.references_truncated,
                    "durableState": "active_preserved"
                    if media_library_disable
                    else "draft_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "update the enabled recognition configurations or keep the library enabled"
                        if media_library_disable
                        else "update the references or cancel deletion"
                    ),
                },
            )
        except RuntimeSnapshotUnavailable as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "configuration",
                "error",
                503,
            )
            is_library_save = self._is_page_local_save(path, method)
            active_unavailable_state = (
                "no_active_configuration"
                if is_library_save and error.reason == "active_missing"
                else "managed_active_unavailable"
            )
            next_action = (
                (
                    "activate a valid managed configuration, then retry Save"
                    if error.reason == "active_missing"
                    else "repair or replace the unavailable Active configuration, then retry Save"
                )
                if is_library_save
                else (
                    "read configuration status and apply an explicit full replacement"
                    if method == "POST" and path == "/api/configuration/publish"
                    else "inspect configuration status and stage a replacement Draft"
                )
            )
            details = {
                key: value
                for key, value in {
                    "revisionId": error.revision_id,
                    "version": error.version,
                    "digest": error.digest,
                    "reason": error.reason,
                    "durableState": active_unavailable_state,
                    "candidateState": "not_saved" if is_library_save else None,
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": next_action,
                }.items()
                if value is not None
            }
            return self._error(
                start_response,
                503,
                "configuration_unavailable",
                str(error),
                details=details,
            )
        except PackageExchangeError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "package-exchange",
                "denied" if error.status < 500 else "error",
                error.status,
            )
            return self._error(
                start_response,
                error.status,
                error.code,
                error.message,
                details=error.document(),
            )
        except ManualIntentError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "manual-intent",
                "conflict" if error.status == 409 else "denied" if error.status < 500 else "error",
                error.status,
            )
            details = {"sideEffects": "none", **error.details}
            if error.next_action:
                details.setdefault("nextAction", error.next_action)
            return self._error(
                start_response, error.status, error.code, str(error), details=details
            )
        except StorageBrowserError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "storage-browser",
                "denied" if error.status < 500 else "error",
                error.status,
            )
            return self._error(
                start_response,
                error.status,
                error.code,
                error.message,
                details=error.details,
            )
        except LookupError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "request",
                "error",
                404,
            )
            return self._error(start_response, 404, "not_found", str(error))
        except OperationsLifecycleConflict as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "operations-lifecycle",
                "conflict",
                409,
            )
            return self._error(
                start_response,
                409,
                "lifecycle_conflict",
                str(error),
                details=error.document(),
            )
        except TaskItemRecoveryError as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "task-item-recovery",
                "conflict" if error.status == 409 else "error" if error.status >= 500 else "denied",
                error.status,
            )
            return self._error(
                start_response,
                error.status,
                error.code,
                str(error),
                details={"sideEffects": "none", "nextAction": error.next_action},
            )
        except AutomationInventoryCursorStale as error:
            # A bounded page whose exact boundary definition left the submitted
            # population is a recoverable stale read, not a malformed request:
            # the operator gets the truthful condition and a refresh action.
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "request",
                "error",
                409,
            )
            return self._error(
                start_response,
                409,
                "stale_page",
                redact_manual_text(error),
                details={
                    "durableState": "inventory_changed_under_cursor",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "refresh the Automation inventory to read the current page "
                        "boundary; no work, Draft or grant was created"
                    ),
                },
            )
        except ExploreError as error:
            # One normalized, secret-free Explore outcome: an invalid query, a
            # genuinely missing title or one bounded upstream failure family,
            # each with its durable state (nothing changed), retry posture and
            # explicit next action. Upstream 401/403 keep their HTTP status but
            # carry a ``provider_*`` body code and no local auth challenge, so
            # a client never confuses them with this API rejecting the caller.
            status = _EXPLORE_HTTP_STATUS[error.code]
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "explore-read",
                "denied" if status < 500 else "error",
                status,
            )
            details: dict[str, object] = {
                "sideEffects": "none",
                "retrySafe": error.code in _EXPLORE_RETRYABLE,
            }
            if error.next_action is not None:
                details["nextAction"] = error.next_action
            return self._error(
                start_response,
                status,
                error.code.value,
                error.message,
                details=details,
                challenge=error.code is not ExploreErrorCode.PROVIDER_AUTHENTICATION,
            )
        except (ValueError, json.JSONDecodeError) as error:
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "request",
                "denied",
                400,
            )
            return self._error(
                start_response,
                400,
                "invalid_request",
                redact_manual_text(error),
                details=(
                    {
                        "objectKind": "Webhook",
                        "field": "secretEnv",
                        "reason": "invalid_environment_variable_name",
                    }
                    if isinstance(error, InvalidWebhookSecretReference)
                    else {"field": error.field}
                    if isinstance(error, WebhookFieldError)
                    else {
                        "objectKind": "Webhook",
                        "reason": "candidate_validation_failed",
                    }
                    if isinstance(error, CandidateValidationFailed) and "/objects/webhooks" in path
                    else None
                ),
            )
        except Exception:
            # One bounded, secret-free diagnostic only: the operator-facing JSON
            # error and the durable audit row already carry the request identity
            # and the exact route.  The raw exception chain may contain
            # credential-shaped content, so it is never written to any log or
            # stream (AGENTS logging invariant, REQ-LOG-003).
            self._safe_audit(
                environ,
                request_id,
                locals().get("principal"),
                method,
                path,
                "request",
                "error",
                500,
            )
            return self._error(
                start_response, 500, "internal_error", "request failed (details redacted)"
            )

    @property
    def _system_status(self):
        """Compatibility diagnostic backed by the current atomic binding."""

        return self._runtime_binding.system_status

    def _dispatch(
        self,
        method: str,
        path: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        parts = [part for part in path.split("/") if part]
        operations_projection = False
        if (
            len(parts) >= 3
            and parts[:2] == ["api", "operations"]
            and parts[2] in {"tasks", "workers"}
        ):
            # The V2 Operations workspace reads one explicit bounded operator
            # projection.  The current /api/tasks and /api/workers reads keep
            # their own documents with their historical fields; this alias
            # never publishes a raw durable error, a fingerprint value or a
            # configured display root.
            operations_projection = True
            parts = ["api", *parts[2:]]
        # Unknown namespaces never resolve Active configuration or adapters.
        supported_roots = {
            "auth",
            "automation",
            "configuration",
            "explore",
            "files",
            "logs",
            "management",
            "media-libraries",
            "notifications",
            "operations",
            "recovery",
            "resource-libraries",
            "security-audit",
            "storage",
            "storages",
            "system",
            "tasks",
            "workers",
        }
        supported_operations = {
            "automation",
            "notifications",
            "organize",
            "problem-items",
            "rules",
            "runs",
            "storage-management",
        }
        if (
            len(parts) < 2
            or parts[1] not in supported_roots
            or (
                parts[1] == "operations"
                and (len(parts) < 3 or parts[2] not in supported_operations)
            )
        ):
            return self._error(start_response, 404, "not_found", "route was not found")
        configuration_route = parts[:2] == ["api", "configuration"]
        recognition_path = ["api", "operations", "rules", "recognition-configurations"]
        recognition_submission_route = (method == "POST" and parts == recognition_path) or (
            method == "GET" and parts == [*recognition_path, "submission"]
        )
        policy_path = ["api", "operations", "rules", "objects"]
        policy_submission_route = (method == "GET" and parts == [*policy_path, "submission"]) or (
            method in {"POST", "PUT", "DELETE"}
            and parts[:4] == policy_path
            and len(parts) >= 5
            and parts[4] in RULE_WORKSPACE_FAMILIES
        )
        storage_form_route = parts[:2] == ["api", "storages"] and (
            (method == "POST" and (len(parts) == 2 or (len(parts) == 4 and parts[3] == "copy")))
            or (method == "PUT" and len(parts) == 3)
        )
        storage_lifecycle_route = parts[:2] == ["api", "storages"] and (
            (method == "POST" and len(parts) == 4 and parts[3] in {"enable", "disable"})
            or (method == "DELETE" and len(parts) == 3)
        )
        storage_submission_route = method == "GET" and parts == [
            "api",
            "operations",
            "storage-management",
            "submission",
        ]
        automation_definition_route = parts[:3] == [
            "api",
            "automation",
            "task-definitions",
        ]
        management_readiness_route = parts == ["api", "management", "readiness"]
        task_read_route = parts[:2] == ["api", "tasks"] and method == "GET"
        # The unified run inventory reads durable repository rows only: it
        # resolves no configuration, so a missing or unreadable current Active
        # must never hide historical runs.  Like the Task read it shares the
        # same durable basis, it skips the Active refresh entirely instead of
        # failing closed on a route that needs no binding.
        operations_runs_read_route = (
            len(parts) >= 3
            and parts[:2] == ["api", "operations"]
            and parts[2] in {"runs", "problem-items"}
            and method == "GET"
        )
        worker_route = parts[:2] == ["api", "workers"]
        resource_library_save_route = parts == ["api", "resource-libraries"] and method == "POST"
        if (
            not recognition_submission_route
            and not storage_form_route
            and not storage_submission_route
            and self._is_management_only_setup()
            and self._is_workflow_producing_route(method, parts)
            and not resource_library_save_route
        ):
            raise RuntimeConfigurationNotConfigured()
        binding = self._runtime_binding
        if (
            not configuration_route
            and not recognition_submission_route
            and not policy_submission_route
            and not storage_form_route
            and not storage_lifecycle_route
            and not storage_submission_route
            and not management_readiness_route
            and not automation_definition_route
            and not task_read_route
            and not worker_route
            and not operations_runs_read_route
        ):
            # Transfer observation is a durable read of an already-admitted
            # task.  Keep the last published binding so a missing current
            # Active cannot hide valid older pinned progress; admission and
            # other workflow routes still refresh and fail closed normally.
            transfer_observation = (
                method == "GET"
                and len(parts) in {6}
                and parts[3:5] == ["files", "transfers"]
                and tuple(parts[:2])
                in {
                    ("api", "resource-libraries"),
                    ("api", "media-libraries"),
                }
            )
            if not transfer_observation:
                binding = self._refresh_configuration_binding()
            else:
                # One progress read converges back to the live binding as soon
                # as a valid Active exists again, and a lost or unreadable
                # Active never turns into a lost durable view: this process
                # keeps its last published binding (or none at all after a
                # restart), and the route below still answers from durable
                # Task state.
                try:
                    binding = self._refresh_configuration_binding()
                except Exception:
                    binding = self._runtime_binding
        if parts[:3] == ["api", "operations", "organize"]:
            if parts[3:4] == ["discoveries"]:
                organize_response = self._manual_discovery_routes().dispatch(
                    parts[4:], method, environ, start_response, principal
                )
            else:
                organize_response = self._manual_organize_routes().dispatch(
                    parts[3:], method, environ, start_response, principal
                )
            if organize_response is not None:
                return organize_response
        if (
            len(parts) == 6
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5] == "recovery"
            and method == "GET"
        ):
            self._require(principal, ApiPermission.READ)
            self._require_empty_query(environ, "task item recovery detail")
            value = self._task_item_recovery.detail(parts[2], parts[4])
            if self._manual_recovery is not None:
                value["manualRecoveryPreparation"] = (
                    self._manual_recovery.discovery_for_preparation(parts[2], parts[4])
                )
                value["manualRecoveryAvailable"] = self._manual_recovery.supports_source_item(
                    parts[2], parts[4]
                )
                value["manualRecoveryAnalysisReady"] = (
                    self._manual_recovery.analysis_summary_available(parts[2], parts[4])
                )
            else:
                value["manualRecoveryAvailable"] = False
                value["manualRecoveryAnalysisReady"] = False
            return self._response(start_response, 200, redact_manual_value(value))
        if (
            len(parts) == 7
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5:7] == ["recovery", "decision"]
            and method == "POST"
        ):
            self._require_empty_query(environ, "task item review decision")
            document = self._document(environ)
            kind = document.get("kind")
            permission = {
                "recognition": ApiPermission.RESOLVE_RECOGNITION_REVIEW,
                "metadata": ApiPermission.RESOLVE_METADATA_REVIEW,
                "metadata_correction": ApiPermission.RESOLVE_METADATA_REVIEW,
                "classification": ApiPermission.RESOLVE_CLASSIFICATION_REVIEW,
                "conflict": ApiPermission.RESOLVE_CONFIRMATION,
            }.get(kind)
            if permission is None:
                raise ValueError("task item decision kind is invalid")
            self._require(principal, permission)
            fields = {
                "recognition": {"kind", "expectedCheckpointVersion", "recognitionTypeId", "note"},
                "metadata": {"kind", "expectedCheckpointVersion", "candidateRank", "note"},
                "metadata_correction": {
                    "kind",
                    "expectedCheckpointVersion",
                    "query",
                    "year",
                    "mediaType",
                    "providerId",
                    "note",
                },
                "classification": {"kind", "expectedCheckpointVersion", "choiceRank", "note"},
                "conflict": {
                    "kind",
                    "expectedCheckpointVersion",
                    "strategy",
                    "confirmOverwrite",
                    "note",
                },
            }[kind]
            if set(document).difference(fields) or not {
                "kind",
                "expectedCheckpointVersion",
            }.issubset(document):
                raise ValueError("task item decision fields are invalid")
            expected = document["expectedCheckpointVersion"]
            if not isinstance(expected, str) or not expected.strip():
                raise ValueError("expectedCheckpointVersion is required")
            decision_fields = {
                "recognitionTypeId": "recognition_type_id",
                "candidateRank": "candidate_rank",
                "choiceRank": "choice_rank",
                "mediaType": "media_type",
                "providerId": "provider_id",
                "confirmOverwrite": "confirm_overwrite",
            }
            decision = {
                decision_fields.get(key, key): value
                for key, value in document.items()
                if key not in {"kind", "expectedCheckpointVersion"}
            }
            result = self._task_item_recovery.resolve(
                parts[2],
                parts[4],
                kind=kind,
                expected_checkpoint_version=expected,
                actor=principal.principal_id,
                decision=decision,
            )
            recovery = self._task_item_recovery.detail(parts[2], parts[4])
            if self._manual_recovery is not None:
                recovery["manualRecoveryPreparation"] = (
                    self._manual_recovery.discovery_for_preparation(parts[2], parts[4])
                )
                recovery["manualRecoveryAvailable"] = self._manual_recovery.supports_source_item(
                    parts[2], parts[4]
                )
                recovery["manualRecoveryAnalysisReady"] = (
                    self._manual_recovery.analysis_summary_available(parts[2], parts[4])
                )
            else:
                recovery["manualRecoveryAvailable"] = False
                recovery["manualRecoveryAnalysisReady"] = False
            return self._response(
                start_response,
                200,
                redact_manual_value(
                    {
                        **recovery,
                        "decision_kind": kind,
                        "decision_result": self._value(result),
                    }
                ),
            )
        if (
            len(parts) == 7
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5:7] == ["recovery", "metadata-search"]
            and method == "POST"
        ):
            self._require(principal, ApiPermission.RESOLVE_METADATA_REVIEW)
            self._require_empty_query(environ, "task item Metadata search")
            document = self._document(environ)
            # ``year`` is optional: a legacy body without it keeps the
            # historical original-year semantics, while an explicit JSON null
            # searches without a year. Any other unknown field is refused.
            if set(document) not in (
                {"expectedCheckpointVersion", "query", "mediaType"},
                {"expectedCheckpointVersion", "query", "mediaType", "year"},
            ):
                raise ValueError("task item Metadata search fields are invalid")
            value = self._task_item_recovery.metadata_search(
                parts[2],
                parts[4],
                expected_checkpoint_version=document["expectedCheckpointVersion"],
                query=document["query"],
                media_type=document["mediaType"],
                **({"year": document["year"]} if "year" in document else {}),
            )
            return self._response(start_response, 200, redact_manual_value(value))
        if (
            len(parts) == 6
            and parts[:4] == ["api", "operations", "automation", "task-definitions"]
            and parts[5] == "run-once"
            and method in {"GET", "POST"}
        ):
            # Definition-bound Run once on the V2 operator surface.  The POST
            # admits (or reconciles) one durable discovery derived from the
            # *published definition's own* ResourceLibrary/sub-scope; the GET
            # reads it back.  Neither the browser nor the URL supplies the
            # manifest, so no file picker and no hand-selected subset is
            # involved, and no execution authority is created here.
            return self._automation_command_routes().run_once(
                parts[4], method, environ, start_response, principal
            )
        if (
            len(parts) == 4
            and parts[:3] == ["api", "operations", "automation"]
            and parts[3] == "run-once"
            and method == "GET"
        ):
            return self._automation_command_routes().list_runs(environ, start_response, principal)
        if (
            len(parts) == 5
            and parts[:3] == ["api", "operations", "automation"]
            and parts[3] == "run-once"
            and method == "GET"
        ):
            return self._automation_command_routes().run_once_detail(
                parts[4], None, method, environ, start_response, principal
            )
        if (
            len(parts) == 6
            and parts[:3] == ["api", "operations", "automation"]
            and parts[3] == "run-once"
            and method == "POST"
            and parts[5] in {"cancel", "finalize"}
        ):
            return self._automation_command_routes().run_once_detail(
                parts[4], parts[5], method, environ, start_response, principal
            )
        if (
            method == "GET"
            and parts[:3] == ["api", "automation", "task-definitions"]
            and (len(parts) in {3, 4} or (len(parts) == 5 and parts[4] == "occurrences"))
        ):
            return self._automation_read_routes().managed_definitions(
                parts, environ, start_response, principal
            )
        if parts == ["api", "automation", "task-definitions"] and method == "POST":
            self._require(principal, ApiPermission.MANAGE_CONFIGURATION)
            self._require(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            if self._configuration_objects is None:
                return self._error(
                    start_response,
                    503,
                    "service_unavailable",
                    "managed configuration service is unavailable",
                )
            document = self._document(environ)
            if set(document).difference({"revisionId", "expectedVersion", "object", "definition"}):
                raise ValueError("Automation Task Definition create fields are invalid")
            revision_id = document.get("revisionId")
            expected = document.get("expectedVersion")
            if not isinstance(revision_id, str) or not revision_id:
                raise ValueError("Automation Task Definition revisionId is required")
            if isinstance(expected, bool) or not isinstance(expected, int):
                raise ValueError("configuration expectedVersion must be an integer")
            if "object" in document and "definition" in document:
                raise ValueError("Automation Task Definition may specify only object")
            value = document.get("object", document.get("definition"))
            if not isinstance(value, dict):
                raise ValueError("Automation Task Definition must be an object")
            revision = self._configuration_objects.publish_object(
                ConfigurationObjectKind.SCHEDULE,
                object_id=None,
                value=value,
                expected_version=expected,
                actor=principal.principal_id,
                action="save",
                source_revision_id=revision_id,
            )
            self._refresh_configuration_binding()
            values = revision.document.get("automationTaskDefinitions", [])
            response = revision.summary()
            response["configurationRevisionId"] = revision.revision_id
            response["automationTaskDefinition"] = values[-1] if values else None
            return self._response(start_response, 200, response)
        if (
            len(parts) == 4
            and parts[:3] == ["api", "automation", "task-definitions"]
            and method == "PUT"
        ):
            self._require(principal, ApiPermission.MANAGE_CONFIGURATION)
            self._require(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            if self._configuration_objects is None:
                return self._error(
                    start_response,
                    503,
                    "service_unavailable",
                    "managed configuration service is unavailable",
                )
            document = self._document(environ)
            if set(document).difference({"revisionId", "expectedVersion", "object", "definition"}):
                raise ValueError("Automation Task Definition update fields are invalid")
            revision_id = document.get("revisionId")
            expected = document.get("expectedVersion")
            if not isinstance(revision_id, str) or not revision_id:
                raise ValueError("Automation Task Definition revisionId is required")
            if isinstance(expected, bool) or not isinstance(expected, int):
                raise ValueError("configuration expectedVersion must be an integer")
            if "object" in document and "definition" in document:
                raise ValueError("Automation Task Definition may specify only object")
            value = document.get("object", document.get("definition"))
            if not isinstance(value, dict):
                raise ValueError("Automation Task Definition must be an object")
            revision = self._configuration_objects.publish_object(
                ConfigurationObjectKind.SCHEDULE,
                object_id=parts[3],
                value=value,
                expected_version=expected,
                actor=principal.principal_id,
                action="save",
                source_revision_id=revision_id,
            )
            self._refresh_configuration_binding()
            definition = next(
                (
                    item
                    for item in revision.document.get("automationTaskDefinitions", [])
                    if item.get("id") == parts[3]
                ),
                None,
            )
            response = revision.summary()
            response["configurationRevisionId"] = revision.revision_id
            response["automationTaskDefinition"] = definition
            return self._response(start_response, 200, response)
        if (
            len(parts) == 5
            and parts[:3] == ["api", "automation", "task-definitions"]
            and parts[4] in {"copy", "enable", "disable"}
            and method == "POST"
        ):
            self._require(principal, ApiPermission.MANAGE_CONFIGURATION)
            if self._configuration_objects is None:
                return self._error(
                    start_response,
                    503,
                    "service_unavailable",
                    "managed configuration service is unavailable",
                )
            document = self._document(environ)
            revision_id = document.get("revisionId")
            expected = document.get("expectedVersion")
            if not isinstance(revision_id, str) or not revision_id:
                raise ValueError("Automation Task Definition revisionId is required")
            if isinstance(expected, bool) or not isinstance(expected, int):
                raise ValueError("configuration expectedVersion must be an integer")
            action = parts[4]
            if action == "copy":
                allowed = {"revisionId", "expectedVersion", "newId", "id", "newName", "name"}
                if set(document).difference(allowed):
                    raise ValueError("Automation Task Definition copy fields are invalid")
                new_id = document.get("newId", document.get("id"))
                new_name = document.get("newName", document.get("name"))
                if new_id is not None and not isinstance(new_id, str):
                    raise ValueError("Automation Task Definition copied id must be a string")
                if new_name is not None and not isinstance(new_name, str):
                    raise ValueError("Automation Task Definition copied name must be a string")
                revision = self._configuration_objects.publish_object(
                    ConfigurationObjectKind.SCHEDULE,
                    object_id=parts[3],
                    value=None,
                    expected_version=expected,
                    actor=principal.principal_id,
                    action="copy",
                    new_object_id=new_id,
                    new_name=new_name,
                    source_revision_id=revision_id,
                )
            else:
                if set(document) != {"revisionId", "expectedVersion"}:
                    raise ValueError(
                        "Automation Task Definition enable/disable requires revisionId "
                        "and expectedVersion"
                    )
                revision = self._configuration_objects.publish_object(
                    ConfigurationObjectKind.SCHEDULE,
                    object_id=parts[3],
                    value=None,
                    expected_version=expected,
                    actor=principal.principal_id,
                    action=action,
                    source_revision_id=revision_id,
                )
            definitions = revision.document.get("automationTaskDefinitions", [])
            target_id = parts[3] if action != "copy" else None
            definition = (
                next((item for item in definitions if item.get("id") == target_id), None)
                if target_id is not None
                else (definitions[-1] if definitions else None)
            )
            response = revision.summary()
            response["configurationRevisionId"] = revision.revision_id
            response["automationTaskDefinition"] = definition
            return self._response(start_response, 200, response)
        if parts[:4] in (
            ["api", "operations", "automation", "task-definitions"],
            ["api", "operations", "automation", "metrics"],
            ["api", "operations", "automation", "records"],
        ) and method in {"GET", "POST", "PUT", "DELETE"}:
            return self._automation_read_routes().operations(
                parts, method, environ, start_response, principal
            )
        if parts[:4] == [
            "api",
            "operations",
            "automation",
            "definitions",
        ] and method in {"GET", "POST", "PUT", "DELETE"}:
            return self._automation_command_routes().definitions(
                parts, method, environ, start_response, principal
            )
        if parts == [
            "api",
            "operations",
            "automation",
            "settings",
        ] and method in {"GET", "PUT"}:
            return self._automation_engine_settings_projection(
                method, environ, start_response, principal
            )
        if parts[:3] == ["api", "operations", "notifications"] and method in {
            "GET",
            "POST",
        }:
            return self._notification_routes().operations(
                parts, method, environ, start_response, principal
            )
        if parts[:3] == ["api", "operations", "storage-management"] and method in {
            "GET",
            "POST",
        }:
            return self._storage_routes().operations(
                parts, method, environ, start_response, principal
            )
        if parts == ["api", "operations", "problem-items"]:
            return self._task_center_routes().problem_files(
                method, environ, start_response, principal
            )
        if parts[:3] == ["api", "operations", "runs"]:
            return self._task_center_routes().runs(
                parts, method, environ, start_response, principal
            )
        if parts[:3] == ["api", "operations", "rules"]:
            return self._rules_routes().dispatch(parts, method, environ, start_response, principal)
        if management_readiness_route:
            return self._configuration_readiness().management(
                method, environ, start_response, principal
            )
        if parts in (["api", "workers"], ["api", "workers", "readiness"]):
            return WorkerRoutes(self._worker_service, self._configuration_service).dispatch(
                method,
                environ,
                start_response,
                principal,
                readiness=len(parts) == 3,
                bounded=operations_projection,
                fallback_snapshot_id=binding.snapshot_id,
                fallback_snapshot_digest=binding.snapshot_digest,
            )
        if configuration_route:
            configuration_response = self._configuration_routes().dispatch(
                parts, method, environ, start_response, principal
            )
            if configuration_response is not None:
                return configuration_response
        if parts[1] in {"resource-libraries", "media-libraries"}:
            libraries = LibraryConfigurationRoutes(
                self._configuration_objects, self._apply_library_publication
            )
            library_response = libraries.dispatch(parts, method, environ, start_response, principal)
            if library_response is not None:
                return library_response
        if storage_form_route:
            action = "edit" if method == "PUT" else "copy" if len(parts) == 4 else "add"
            return self._storage_routes().write_form(
                start_response, principal, environ, action, parts[2] if len(parts) > 2 else None
            )
        if (
            len(parts) == 4
            and parts[:2] == ["api", "storages"]
            and parts[3] == "edit"
            and method == "GET"
        ):
            return self._storage_routes().edit_projection(
                parts[2], environ, start_response, principal
            )
        if storage_lifecycle_route:
            action = "remove" if method == "DELETE" else parts[3]
            return self._storage_routes().write_lifecycle(
                start_response, principal, environ, action, parts[2]
            )
        if parts == ["api", "storages"] and method == "GET":
            return self._storage_routes().form_authority(environ, start_response, principal)
        if parts[1] == "system":
            system_response = SystemRoutes(
                self._configuration_service,
                self._system_settings,
                management_only=self._management_only,
                apply_settings_publication=self._apply_settings_publication,
            ).dispatch(
                parts[2:],
                method,
                environ,
                start_response,
                principal,
                system_status=binding.system_status,
            )
            if system_response is not None:
                return system_response

        if method == "GET" and parts[1] in {
            "resource-libraries",
            "media-libraries",
            "storage",
            "files",
        }:
            browse_response = browse_files(
                binding.files_browser, parts, environ, start_response, principal
            )
            if browse_response is not None:
                return browse_response
        if len(parts) == 5 and parts[:2] == ["api", "resource-libraries"] and parts[3] == "files":
            if method == "POST" and parts[4] == "organize":
                return self._manual_organize_routes().admit_files(
                    environ, start_response, principal, parts[2]
                )
            if method == "GET" and parts[4] == "organize-work":
                return self._manual_discovery_routes().list_files_work(
                    environ, start_response, principal, parts[2]
                )
            if method == "POST" and parts[4] == "discoveries":
                return self._manual_discovery_routes().admit_files(
                    environ, start_response, principal, parts[2]
                )
        if parts == ["api", "security-audit"] and method == "GET":
            self._require(principal, ApiPermission.READ_SECURITY_AUDIT)
            return self._response(
                start_response,
                200,
                {"items": [self._value(item) for item in self._repository.list_security_audit()]},
            )
        if parts == ["api", "auth", "tokens"] or (
            len(parts) == 5 and parts[:3] == ["api", "auth", "tokens"] and parts[4] == "revoke"
        ):
            # Token administration is reserved to an administrator's Web
            # session.  A bearer token can use its issued business permissions,
            # but it can never mint, list or revoke credentials.
            return self._authentication.tokens(parts, method, environ, start_response, principal)
        if parts == ["api", "auth", "principal"] and method == "GET":
            self._require(principal, ApiPermission.READ)
            self._require_empty_query(environ, "authenticated principal")
            return self._response(
                start_response,
                200,
                {"principal_id": principal.principal_id},
            )
        if parts[:2] == ["api", "explore"] and method == "GET":
            # Slice 51 Task 51.1: one read-only Explore boundary. A legitimate
            # READ is proven before any query parsing, Provider resolution,
            # catalog read or cache access, so an unauthorized principal can
            # never trigger an upstream read. All errors normalize through the
            # dedicated ExploreError handler in ``__call__``.
            if tuple(parts) not in {
                ("api", "explore", "browse"),
                ("api", "explore", "search"),
                ("api", "explore", "options"),
            } and not (len(parts) == 4 and parts[2] in {"movie", "tv"}):
                return self._error(start_response, 404, "not_found", "route was not found")
            self._require(principal, ApiPermission.READ)
            if len(parts) == 4:
                # One exact provider+type+id detail; no name re-matching and no
                # extra query fields.
                self._require_empty_query(environ, "explore detail")
                document = self._explore.detail(parts[2], parts[3])
            else:
                params = self._explore_query(environ)
                if parts[2] == "browse":
                    document = self._explore.browse(params)
                elif parts[2] == "search":
                    document = self._explore.search(params)
                else:
                    document = self._explore.options(params)
            return self._response(start_response, 200, document)
        if method == "GET":
            self._require(principal, ApiPermission.READ)
        if parts == ["api", "tasks"] and method == "GET":
            task_status, task_command, limit, cursor = self._task_collection_query(environ)
            scope = _collection_scope(task_status.value if task_status else None, task_command)
            values = self._list_page(
                lambda **kwargs: self._repository.list_tasks(
                    status=task_status.value if task_status else None,
                    command=task_command,
                    **kwargs,
                ),
                limit,
                cursor,
            )
            page, has_previous, has_next = self._page_window(values, limit, cursor)
            return self._response(
                start_response,
                200,
                {
                    "items": [
                        self._task_document(item, bounded=operations_projection) for item in page
                    ],
                    "limit": limit,
                    "status": task_status.value if task_status else None,
                    "command": task_command,
                    "truncated": has_next,
                    "previous_cursor": self._page_cursor(
                        "tasks",
                        page,
                        has_previous,
                        CursorDirection.PREVIOUS,
                        scope=scope,
                    ),
                    "next_cursor": self._page_cursor(
                        "tasks", page, has_next, CursorDirection.NEXT, scope=scope
                    ),
                },
            )
        if (
            len(parts) == 5
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and method == "GET"
        ):
            self._require(principal, ApiPermission.READ)
            self._require_empty_query(environ, "task checkpoint")
            checkpoint = self._checkpoint_service.get(parts[4], task_id=parts[2])
            value = checkpoint.document()
            if self._manual_execution is not None:
                value["manualExecutionDiscovery"] = self._manual_execution.discovery_for_task_item(
                    parts[2], parts[4]
                )
            if self._manual_recovery is not None:
                value["manualRecoveryPreparation"] = (
                    self._manual_recovery.discovery_for_preparation(parts[2], parts[4])
                )
            return self._response(start_response, 200, value)
        if (
            len(parts) == 6
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5] == "recovery"
            and method == "POST"
        ):
            self._require(principal, ApiPermission.SUBMIT_DRY_RUN)
            self._require_empty_query(environ, "task item recovery")
            document = self._document(environ)
            allowed = {"actionId", "expectedCheckpointVersion", "note"}
            if set(document).difference(allowed):
                raise ValueError("task item recovery request fields are invalid")
            if "actionId" not in document or "expectedCheckpointVersion" not in document:
                raise ValueError(
                    "task item recovery requires actionId and expectedCheckpointVersion"
                )
            action_id = document["actionId"]
            expected = document["expectedCheckpointVersion"]
            if not isinstance(action_id, str) or not action_id.strip():
                raise ValueError("recovery actionId is required")
            if not isinstance(expected, str) or not expected.strip():
                raise ValueError("expectedCheckpointVersion is required")
            if (
                "note" in document
                and document["note"] is not None
                and not isinstance(document["note"], str)
            ):
                raise ValueError("recovery note must be a string")
            request = self._recovery_admission.admit(
                parts[2],
                parts[4],
                action_id=action_id,
                expected_checkpoint_version=expected,
                actor=principal.principal_id,
                note=document.get("note"),
            )
            value = request.document()
            return self._response(
                start_response,
                200,
                {
                    "request": value,
                    "requestId": request.request_id,
                    "taskId": request.task_id,
                    "itemId": request.item_id,
                    "actionId": request.action_id,
                    "status": request.status.value,
                    "checkpointVersion": request.checkpoint_version,
                    "nextAction": request.next_action,
                    "sideEffects": "none",
                },
            )
        if (
            len(parts) == 7
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5:7] == ["recovery", "continue"]
            and method == "POST"
        ):
            self._require(principal, ApiPermission.SUBMIT_DRY_RUN)
            self._require_empty_query(environ, "task item recovery continuation")
            document = self._document(environ)
            allowed = {"expectedCheckpointVersion"}
            if set(document).difference(allowed):
                raise ValueError("task item recovery continuation request fields are invalid")
            if set(document) != allowed:
                raise ValueError(
                    "task item recovery continuation requires expectedCheckpointVersion"
                )
            expected = document["expectedCheckpointVersion"]
            if not isinstance(expected, str) or not expected.strip():
                raise ValueError("expectedCheckpointVersion is required")
            native = getattr(self, "_manual_task_continuation", None)
            if native is not None and native.applies(parts[2]):
                # RO-1/RO-3: this Task is its own scheduling authority, so the
                # operator's saved decision continues *this* Task's bounded
                # analysis.  No Job, child Task or execution authority is
                # created; the same Task keeps its identity, pin and evidence.
                try:
                    continuation = native.continue_analysis(
                        parts[2],
                        parts[4],
                        expected_checkpoint_version=expected,
                        actor=principal.principal_id,
                        api_token_id=principal.token_id
                        if isinstance(principal, AuthenticatedApiToken)
                        else None,
                    )
                except ManualTaskContinuationError as error:
                    return self._error(
                        start_response,
                        error.status,
                        error.code,
                        str(error),
                        details={
                            "nextAction": error.next_action,
                            "durableState": "rejected_without_mutation",
                            "sideEffects": "none",
                            "retrySafe": error.status < 500,
                            **error.details,
                        },
                    )
                return self._response(
                    start_response,
                    202,
                    {**continuation.document(), "executionMethod": "task_engine"},
                )
            return self._error(
                start_response,
                409,
                "continuation_unavailable",
                "this Task has no current same-Task analysis to continue",
                details={
                    "durableState": "unchanged",
                    "sideEffects": "none",
                    "retrySafe": False,
                    "nextAction": (
                        "open the Task's current item checkpoint and use its supported "
                        "same-Task recovery action"
                    ),
                },
            )
        if (
            len(parts) == 7
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5:7] == ["recovery", "prepare-summary"]
            and method == "POST"
        ):
            self._require_manual_execution(principal)
            if self._manual_recovery is None:
                return self._error(
                    start_response,
                    503,
                    "service_unavailable",
                    "manual recovery continuation service is unavailable",
                )
            self._require_empty_query(environ, "manual recovery plan summary preparation")
            document = self._document(environ)
            if set(document) != {"expectedCheckpointVersion"}:
                raise ValueError(
                    "manual recovery plan summary preparation requires only "
                    "expectedCheckpointVersion"
                )
            expected = document["expectedCheckpointVersion"]
            if not isinstance(expected, str) or not expected.strip():
                raise ValueError("expectedCheckpointVersion is required")
            # The kernel-managed Task's own linked Files/automatic continuation
            # summary already *is* the durable zero-mutation summary.  Preparing
            # it is a bounded read: no second preparation, authority or mutation
            # is made.
            try:
                native = self._manual_recovery.prepare_native_summary(
                    parts[2],
                    parts[4],
                    expected_checkpoint_version=expected,
                    actor=principal.principal_id,
                )
            except ManualRecoveryContinuationError as error:
                return self._error(
                    start_response,
                    error.status,
                    error.code,
                    str(error),
                    details={
                        "nextAction": error.next_action,
                        "durableState": "rejected_without_mutation",
                        "sideEffects": "none",
                        "retrySafe": error.status < 500,
                        **error.details,
                    },
                )
            return self._response(
                start_response,
                201,
                redact_manual_value(
                    {
                        **native,
                        "hasExecutionAuthority": False,
                        "sideEffects": "none",
                        "executionMode": "not_authorized_yet",
                    }
                ),
            )
        if (
            len(parts) == 4
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "cancel"
            and method == "POST"
        ):
            # Cooperative Task cancellation.  It keeps its safe boundary; a
            # four-type problem continues through its own decision journey.
            self._require(principal, ApiPermission.CANCEL_JOB)
            self._require_empty_query(environ, f"Task {parts[3]}")
            expected_version = self._control_version(environ, f"Task {parts[3]} control")
            service = TaskLifecycleService(
                self._repository,
                snapshot_validator=self._runtime_snapshot_validator,
                mutation_authority=None,
            )
            task = self._cancel_task(service, parts[2], expected_version, binding)
            lifecycle = task_lifecycle_for_principal(
                service, task, principal, results=service.results(task.task_id)
            )
            return self._response(
                start_response,
                200,
                {
                    "action": "cancel",
                    "taskId": task.task_id,
                    "task": task_operator_document(task),
                    "lifecycle": lifecycle,
                    "durableOutcome": next(
                        (
                            item["durableOutcome"]
                            for item in lifecycle["actions"]
                            if item["action"] == "cancel"
                        ),
                        None,
                    ),
                    "sideEffects": "none",
                    "retrySafe": False,
                    "nextAction": lifecycle["nextAction"],
                },
            )
        if len(parts) == 3 and parts[:2] == ["api", "tasks"] and method == "GET":
            item_limit, result_limit, item_cursor, result_cursor = self._task_detail_page(environ)
            task = self._repository.get_task(parts[2])
            if task is None:
                raise LookupError(f"task {parts[2]!r} was not found")
            items = self._list_page(
                lambda **kwargs: self._repository.list_items(task.task_id, **kwargs),
                item_limit,
                item_cursor,
            )
            results = self._list_page(
                lambda **kwargs: self._repository.list_results(task.task_id, **kwargs),
                result_limit,
                result_cursor,
            )
            item_page, has_previous_items, has_next_items = self._page_window(
                items, item_limit, item_cursor
            )
            result_page, has_previous_results, has_next_results = self._page_window(
                results, result_limit, result_cursor
            )
            checkpoint_items = []
            for item in item_page:
                checkpoint_items.append(
                    self._task_item_document(
                        item,
                        bounded=operations_projection,
                        checkpoint=self._checkpoint_service.summary(
                            item.item_id, task_id=task.task_id
                        ),
                    )
                )
            manual_discovery = (
                self._manual_execution.discovery_for_task(task.task_id)
                if self._manual_execution is not None
                else None
            )
            return self._response(
                start_response,
                200,
                {
                    **self._task_document(task, bounded=operations_projection),
                    "items": checkpoint_items,
                    "results": [
                        self._task_result_document(item, bounded=operations_projection)
                        for item in result_page
                    ],
                    "manualExecutionDiscovery": manual_discovery,
                    "item_limit": item_limit,
                    "result_limit": result_limit,
                    "items_truncated": has_next_items,
                    "results_truncated": has_next_results,
                    "previous_item_cursor": self._page_cursor(
                        "task_items", item_page, has_previous_items, CursorDirection.PREVIOUS
                    ),
                    "previous_result_cursor": self._page_cursor(
                        "task_results",
                        result_page,
                        has_previous_results,
                        CursorDirection.PREVIOUS,
                    ),
                    "next_item_cursor": self._page_cursor(
                        "task_items", item_page, has_next_items, CursorDirection.NEXT
                    ),
                    "next_result_cursor": self._page_cursor(
                        "task_results", result_page, has_next_results, CursorDirection.NEXT
                    ),
                    "lifecycle": redact_manual_value(
                        task_lifecycle_for_principal(
                            TaskLifecycleService(
                                self._repository,
                                snapshot_validator=(self._runtime_snapshot_validator),
                                mutation_authority=None,
                            ),
                            task,
                            principal,
                            results=tuple(result_page),
                            # Effect certainty is claimed only from a view that
                            # provably holds every durable Result.
                            results_complete=result_cursor is None and not has_next_results,
                        )
                    ),
                },
            )
        if parts == ["api", "notifications"] and method == "GET":
            return self._notification_routes().list_deliveries(environ, start_response)
        if len(parts) == 3 and parts[:2] == ["api", "notifications"] and method == "GET":
            return self._notification_routes().delivery(
                parts[2], environ, start_response, principal
            )
        if (
            len(parts) == 4
            and parts[:2] == ["api", "notifications"]
            and parts[3] in {"requeue", "resolve-stale"}
            and method == "POST"
        ):
            return self._notification_routes().recover_delivery(
                parts[2], parts[3], environ, start_response, principal
            )
        if parts == ["api", "logs"] and method == "GET":
            limit, minimum_level, cursor = self._log_query(environ)
            scope = minimum_level.name if minimum_level else "all"
            values = self._list_page(
                lambda **kwargs: self._repository.list_operational_logs(
                    minimum_level=minimum_level, **kwargs
                ),
                limit,
                cursor,
            )
            page, has_previous, has_next = self._page_window(values, limit, cursor)
            return self._response(
                start_response,
                200,
                {
                    "items": [
                        {
                            "log_id": item.log_id,
                            "occurred_at": item.occurred_at.isoformat(),
                            "level": item.level.name,
                            "component": item.component,
                            "event": item.event,
                            "task_id": item.task_id,
                            "plan_id": item.plan_id,
                            "status": item.status,
                        }
                        for item in page
                    ],
                    "limit": limit,
                    "level": minimum_level.name if minimum_level else None,
                    "previous_cursor": self._page_cursor(
                        "operational_logs",
                        page,
                        has_previous,
                        CursorDirection.PREVIOUS,
                        scope=scope,
                    ),
                    "next_cursor": self._page_cursor(
                        "operational_logs", page, has_next, CursorDirection.NEXT, scope=scope
                    ),
                },
            )
        return self._error(start_response, 404, "not_found", "route was not found")

    def _health_document(self) -> dict:
        try:
            first_required = self._accounts.setup_required() if self._accounts else False
        except Exception:
            first_required = False
        return {
            "status": "ok",
            "processAlive": True,
            "firstAdministratorRequired": first_required,
            "configurationRequired": self._configuration_required(),
        }

    def _configuration_required(self) -> bool:
        if self._configuration_service is None:
            return True
        try:
            return self._configuration_service.active() is None
        except Exception:
            return True

    @staticmethod
    def _stream_response(
        start_response: Callable,
        status: int,
        headers: list[tuple[str, str]],
        body: Iterable[bytes],
    ) -> Iterable[bytes]:
        """Commit one bounded streaming response body.

        The headers are fixed before the first byte is produced (admission
        already ran with zero mutation), so the body generator is the only
        thing that runs after ``start_response``.  WSGI servers with chunked
        transfer encoding carry the archive case without a Content-Length.
        """

        start_response(f"{status} OK", headers)
        return body

    @staticmethod
    def _rfc5987(value: str) -> str:
        return quote(value, safe="")

    def _static_response(
        self,
        start_response: Callable,
        content_type: str,
        body: bytes,
        *,
        content_security_policy: str,
    ) -> list[bytes]:
        start_response(
            "200 OK",
            [
                ("Content-Type", content_type),
                ("Content-Length", str(len(body))),
                ("Cache-Control", "no-store"),
                (
                    "Content-Security-Policy",
                    content_security_policy,
                ),
                ("X-Content-Type-Options", "nosniff"),
                ("Referrer-Policy", "no-referrer"),
                ("Permissions-Policy", "camera=(), microphone=(), geolocation=()"),
            ],
        )
        return [body]

    _require = staticmethod(require_permission)

    def _active_webhook_definitions(self):
        """The current Active Webhook definitions, or none when unavailable.

        Publication only needs the target definitions; delivery resolves the
        secret per claim.  Any configuration fault yields no deliveries rather
        than changing the Task outcome that has already been committed.
        """

        service = self._configuration_service
        if service is None:
            return ()
        try:
            active = service.active()
            if active is None:
                return ()
            service.verify_integrity(active)
            return tuple(service.load_published_runtime(active.document).webhooks)
        except Exception:
            return ()

    def _attach_task_terminal_notifications(self) -> None:
        """Publish settled Task outcomes from this API's own admissions.

        Remote submission only admits work, but the Task Center can settle a
        queued Task's cancellation at its own safe boundary.  That terminal row
        is the same persistence boundary the Worker uses, so the same bounded
        event is written to the outbox here instead of being lost.
        """

        if self._configuration_service is None:
            return
        try:
            attach = getattr(self._repository, "add_task_terminal_observer", None)
        except Exception:
            # A focused read-only repository double must never be asked to
            # mutate just because the API is constructed over it.
            return
        if not callable(attach):
            return
        attach(
            task_terminal_observer(
                NotificationPublisher(self._repository, self._active_webhook_definitions)
            )
        )

    def _notification_recovery_targets(self):
        service = self._configuration_service
        active = service.active()
        if active is None:
            return {}
        service.verify_integrity(active)
        runtime = service.load_published_runtime(active.document)
        return {
            item.webhook_id: item
            for item in runtime.webhooks
            if item.enabled and os.environ.get(item.secret_env)
        }

    def _configuration_readiness(self) -> ConfigurationReadiness:
        return ConfigurationReadiness(
            self._configuration_service, self._configuration_objects, self._resident_services
        )

    @staticmethod
    def _require_manual_execution(principal: ResolvedApiPrincipal) -> None:
        if ApiPermission.EXECUTE_MANUAL_ORGANIZE not in principal.permissions:
            raise ApiPermissionDenied("principal lacks execute_manual_organize permission")

    def _configuration_routes(self) -> ConfigurationRoutes:
        return ConfigurationRoutes(
            configuration_service=self._configuration_service,
            configuration_objects=self._configuration_objects,
            package_exchange=self._package_exchange,
            system_settings=self._system_settings,
            objects=ConfigurationObjectRoutes(
                configuration_objects=self._configuration_objects,
                publish_configuration_object=self._publish_configuration_object,
                refresh_configuration_binding=self._refresh_configuration_binding,
                webhook_publication=self._webhook_publication(),
                test_webhook=self._notification_routes().test_revision_webhook,
            ),
            status_document=self._configuration_readiness().configuration_status,
            apply_document_publication=self._apply_document_publication,
        )

    def _apply_settings_publication(self, publish: PublishSettings) -> SystemSettings:
        prepared: list[_ApiRuntimeBinding] = []
        with self._runtime_binding_lock:
            try:
                settings = publish(
                    lambda revision: prepared.append(
                        self._prepare_runtime_binding_for_revision(revision)
                    )
                )
            except (ConfigurationActivationConflict, ConfigurationVersionConflict):
                self._refresh_configuration_binding_locked()
                raise
            if len(prepared) != 1:
                raise ResourceLibrarySaveError(
                    "resource_library_runtime_failed",
                    "the successor runtime binding was not prepared; the previous Active "
                    "remains in use",
                    status=503,
                    durable_state="active_preserved",
                    side_effects="none; no candidate revision was persisted",
                    next_action="correct the runtime configuration, then apply again",
                )
            self._publish_runtime_binding(prepared[0])
        return settings

    def _apply_document_publication(
        self, publish: PublishSuccessor
    ) -> ManagedConfigurationRevision:
        prepared: list[_ApiRuntimeBinding] = []
        with self._runtime_binding_lock:
            revision = publish(
                lambda candidate: prepared.append(
                    self._prepare_runtime_binding_for_revision(candidate)
                )
            )
            if len(prepared) != 1:
                raise RuntimeSnapshotUnavailable(
                    "the replacement runtime binding was not prepared; no Active was published",
                    reason="runtime_unavailable",
                )
            self._publish_runtime_binding(prepared[0])
        return revision

    def _publish_configuration_object(
        self,
        kind: ConfigurationObjectKind,
        *,
        on_prepared: Callable[[], None] | None = None,
        **kwargs,
    ):
        if kind not in ConfigurationObjectService.LOCAL_PUBLICATION_KINDS:
            return self._configuration_objects.publish_object(kind, **kwargs)
        with self._runtime_binding_lock:
            self._refresh_configuration_binding_locked()
            prepared = []

            def prepare(revision) -> None:
                prepared.append(self._prepare_runtime_binding_for_revision(revision))
                if on_prepared is not None:
                    on_prepared()

            try:
                revision = self._configuration_objects.publish_object(
                    kind, **kwargs, before_publish=prepare
                )
            except (ConfigurationActivationConflict, ConfigurationVersionConflict):
                self._refresh_configuration_binding_locked()
                raise
            self._publish_runtime_binding(prepared[0])
            return revision

    def _prepare_runtime_binding_for_revision(self, revision):
        """Build a candidate runtime binding before publishing its Active pointer."""

        if self._configuration_service is None:
            return self._runtime_binding
        from mediaflow.infrastructure.configuration_snapshot import build_configuration_snapshot
        from mediaflow.infrastructure.runtime_configuration import (
            load_managed_runtime_configuration,
            with_managed_snapshot,
        )

        try:
            self._configuration_service.verify_integrity(revision)
            runtime = with_managed_snapshot(
                load_managed_runtime_configuration(
                    revision.document,
                    bootstrap_database_path=(
                        self._configuration_service.bootstrap_database_path
                        or getattr(
                            getattr(self._configuration_service, "_repository", None),
                            "database_path",
                            "",
                        )
                    ),
                ),
                snapshot_id=revision.revision_id,
                digest=revision.digest,
                version=revision.version,
            )
            system_status = build_configuration_snapshot(runtime)
            maximum_active_jobs = (
                self._maximum_active_jobs_override
                if self._maximum_active_jobs_override is not None
                else runtime.automation_maximum_active_jobs
            )
            # The repository will assign the persisted ACTIVE status after this
            # callback.  RuntimeFilesBrowserService still needs the exact
            # immutable identity and an Active lifecycle marker during preflight.
            runtime_revision = replace(
                revision,
                status=ManagedConfigurationStatus.ACTIVE,
                activated_at=revision.activated_at or datetime.now(UTC),
            )
            return self._build_runtime_binding(
                snapshot_id=revision.revision_id,
                snapshot_digest=revision.digest,
                maximum_active_jobs=maximum_active_jobs,
                system_status=system_status,
                metadata_policies=runtime.strategy.metadata_policies,
                runtime_revision=runtime_revision,
                runtime_configuration=runtime,
            )
        except ResourceLibrarySaveError:
            raise
        except Exception as error:
            raise ResourceLibrarySaveError(
                "resource_library_runtime_failed",
                "the successor configuration could not be bound to the runtime; the previous "
                "Active remains in use",
                status=503,
                revision_id=getattr(revision, "revision_id", None),
                durable_state="active_preserved",
                side_effects="none",
                next_action="correct the runtime configuration, refresh, and retry Save",
            ) from error

    def _publish_runtime_binding(self, binding: _ApiRuntimeBinding) -> None:
        self._runtime_binding = binding
        # Compatibility diagnostics only; request behavior uses the single
        # immutable binding above rather than these individual attributes.
        self._configuration_snapshot_id = binding.snapshot_id
        self._configuration_snapshot_digest = binding.snapshot_digest

    def _refresh_configuration_binding(self) -> _ApiRuntimeBinding:
        with self._runtime_binding_lock:
            return self._refresh_configuration_binding_locked()

    def _runtime_settings_evidence(self) -> dict[str, object] | None:
        binding = getattr(self, "_runtime_binding", None)
        return binding.runtime_settings if binding is not None else None

    def _is_management_only_setup(self) -> bool:
        if not self._management_only:
            return False
        if self._configuration_service is None:
            return True
        try:
            if self._configuration_service.active() is not None:
                return False
            return not self._configuration_service.has_managed_activation()
        except RuntimeSnapshotUnavailable:
            # A prior managed installation is a recovery/unavailable state;
            # the normal binding refresh will return that more specific error.
            return False

    @staticmethod
    def _is_page_local_save(path: str, method: str) -> bool:
        """Whether the request is a page-local checked Save command.

        The Files ResourceLibrary, MediaLibrary and Storage workspace saves
        capture the save-time Active, run the checked admission gates and
        publish one atomic successor, so their conflict/unavailable failures
        report the candidate truthfully (`not_published` / `not_saved`) instead
        of a generic Draft-only state.  The V2 rules-workspace object commands
        are the same class of page-local publication intent, so they report it
        the same way.
        """

        if path in (
            "/api/resource-libraries",
            "/api/media-libraries",
            "/api/storages",
        ):
            return method == "POST"
        if method in {"POST", "PUT", "DELETE"} and path.startswith(
            "/api/operations/rules/objects/"
        ):
            return True
        if path.startswith("/api/operations/automation/definitions"):
            return method in {"POST", "PUT", "DELETE"} and not path.endswith("schedule-preview")
        return method == "PUT" and path.startswith("/api/storages/")

    @staticmethod
    def _is_workflow_producing_route(method: str, parts: list[str]) -> bool:
        if method in {"GET", "HEAD", "OPTIONS"}:
            return False
        if parts[:2] == ["api", "configuration"]:
            return False
        if parts[:2] == ["api", "system"]:
            return False
        if parts == ["api", "management", "readiness"]:
            return False
        if tuple(parts[:2]) in {
            ("api", "tasks"),
            ("api", "resource-libraries"),
            ("api", "automation"),
            ("api", "files"),
            ("api", "recovery"),
        }:
            return True
        return False

    def _refresh_configuration_binding_locked(self) -> _ApiRuntimeBinding:
        if self._configuration_service is None:
            return self._runtime_binding
        active = self._configuration_service.active()
        if active is None and self._configuration_service.has_managed_activation():
            marker = self._configuration_service.last_known_active()
            raise RuntimeSnapshotUnavailable(
                "managed Active configuration is unavailable; runtime is fail-closed",
                revision_id=marker.get("revisionId") if marker else None,
                version=(marker.get("revisionSequence", marker.get("version")) if marker else None),
                digest=marker.get("digest") if marker else None,
                reason="active_missing",
            )
        runtime = None
        refreshed_status = None
        if active is not None:
            self._configuration_service.verify_integrity(active)
            from mediaflow.infrastructure.configuration_snapshot import build_configuration_snapshot
            from mediaflow.infrastructure.runtime_configuration import with_managed_snapshot

            try:
                runtime = with_managed_snapshot(
                    self._configuration_service.load_published_runtime(active.document),
                    snapshot_id=active.revision_id,
                    digest=active.digest,
                    version=active.version,
                )
                refreshed_status = build_configuration_snapshot(runtime)
            except Exception as error:
                raise RuntimeSnapshotUnavailable(
                    f"managed Active configuration {active.revision_id!r} is unavailable: "
                    f"{type(error).__name__}",
                    revision_id=active.revision_id,
                    version=active.revision_sequence,
                    digest=active.digest,
                    reason="runtime_invalid",
                ) from error
        snapshot_id = active.revision_id if active else None
        digest = active.digest if active else None
        current = self._runtime_binding
        if (
            snapshot_id == current.snapshot_id
            and digest == current.snapshot_digest
            and (runtime is None or (current.files_browser is not None))
        ):
            return current
        if runtime is None or refreshed_status is None:
            return current
        if snapshot_id != current.snapshot_id:
            self._maximum_active_jobs_override = None
        # Construct every config-derived behavior before publishing one pointer.
        # A request captures this immutable binding and cannot combine a new pin
        # with admission or execute settings retained from the previous Active.
        candidate = self._build_runtime_binding(
            snapshot_id=snapshot_id,
            snapshot_digest=digest,
            maximum_active_jobs=(
                self._maximum_active_jobs_override
                if self._maximum_active_jobs_override is not None
                else runtime.automation_maximum_active_jobs
            ),
            system_status=refreshed_status,
            metadata_policies=runtime.strategy.metadata_policies,
            runtime_revision=active,
            runtime_configuration=runtime,
        )
        self._runtime_binding = candidate
        # Compatibility diagnostics only; request behavior uses the single
        # immutable binding above rather than these individual attributes.
        self._configuration_snapshot_id = snapshot_id
        self._configuration_snapshot_digest = digest
        return candidate

    def _build_runtime_binding(
        self,
        *,
        snapshot_id: str | None,
        snapshot_digest: str | None,
        maximum_active_jobs: int,
        system_status,
        metadata_policies: tuple,
        runtime_revision=None,
        runtime_configuration=None,
    ) -> _ApiRuntimeBinding:
        files_browser = None
        if runtime_revision is not None and runtime_configuration is not None:
            files_browser = RuntimeFilesBrowserService(
                self._configuration_service,
                active_revision=runtime_revision,
                runtime_configuration=runtime_configuration,
                storage_adapters=self._storage_adapters,
                cursor_secret=self._storage_browser_cursor_secret,
            )
        runtime_settings = None
        if runtime_configuration is not None:
            retry = runtime_configuration.workflow_retry_policy
            runtime_settings = {
                "snapshotId": snapshot_id,
                "digest": snapshot_digest,
                "settings": {
                    "automation.workerPollSeconds": runtime_configuration.worker_poll_seconds,
                    "automation.schedulerPollSeconds": (
                        runtime_configuration.scheduler_poll_seconds
                    ),
                    "automation.maximumActiveJobs": (
                        runtime_configuration.automation_maximum_active_jobs
                    ),
                    "operationalLogging.enabled": runtime_configuration.operational_logging_enabled,
                    "operationalLogging.minimumLevel": (
                        runtime_configuration.operational_logging_minimum_level.name
                    ),
                    "operationalLogging.retentionDays": (
                        runtime_configuration.operational_logging_retention_days
                    ),
                    "operationalLogging.maximumRecords": (
                        runtime_configuration.operational_logging_maximum_records
                    ),
                    "workflowRetry.enabled": retry.enabled,
                    "workflowRetry.maxAttempts": retry.max_attempts,
                    "workflowRetry.baseDelaySeconds": retry.base_delay_seconds,
                    "workflowRetry.maxDelaySeconds": retry.max_delay_seconds,
                    "workflowRetry.jitterRatio": retry.jitter_ratio,
                    "notifications.pollSeconds": runtime_configuration.notification_poll_seconds,
                    "notifications.deliveryLeaseSeconds": (
                        runtime_configuration.notification_delivery_lease_seconds
                    ),
                },
            }
        return _ApiRuntimeBinding(
            snapshot_id,
            snapshot_digest,
            maximum_active_jobs,
            system_status,
            tuple(metadata_policies),
            files_browser,
            runtime_settings,
            tuple(getattr(runtime_configuration, "automation_task_definitions", ())),
        )

    def _audit(
        self,
        environ,
        request_id,
        principal,
        method,
        path,
        action,
        outcome,
        status,
    ) -> None:
        source_parts = str(environ.get("REMOTE_ADDR", "")).split()
        source = source_parts[0][:128] if source_parts else None
        self._repository.append_security_audit(
            SecurityAuditRecord(
                str(uuid4()),
                datetime.now(UTC),
                principal.principal_id if principal else None,
                method[:16],
                self._audit_route(path),
                action,
                outcome,
                status,
                request_id,
                source,
            )
        )

    @staticmethod
    def _audit_route(path: str) -> str:
        parts = [part for part in path.split("/") if part]
        if len(parts) == 6 and parts[:3] == ["api", "operations", "organize"]:
            family, action = parts[3], parts[5]
            if (family, action) in {("discoveries", "analyze"), ("intents", "previews")}:
                return f"/api/operations/organize/{family}/{{id}}/{action}"
        if (
            len(parts) >= 3
            and parts[:2] == ["api", "operations"]
            and parts[2] in {"tasks", "workers"}
        ):
            # The V2 Operations read alias names its own bounded projection
            # without publishing an object identifier in audit evidence.
            kind = parts[2]
            if len(parts) == 3:
                return f"/api/operations/{kind}"
            if len(parts) == 4:
                if kind == "workers" and parts[3] == "readiness":
                    return "/api/operations/workers/readiness"
                return f"/api/operations/{kind}/{{id}}"
            return "/api/<unmatched>"
        if len(parts) == 3 and parts[:2] == ["api", "operations"] and parts[2] == "problem-items":
            return "/api/operations/problem-items"
        if len(parts) >= 3 and parts[:2] == ["api", "operations"] and parts[2] == "runs":
            # The unified run detail reads name their own bounded operator
            # surface without publishing run, Task, Job or item identifiers
            # in audit evidence.
            if len(parts) == 3:
                return "/api/operations/runs"
            if len(parts) == 4:
                return "/api/operations/runs/{id}"
            if len(parts) == 5 and parts[4] in {"items", "records", "export", "problem-items"}:
                return f"/api/operations/runs/{{id}}/{parts[4]}"
            if len(parts) == 6 and parts[4] == "items":
                return "/api/operations/runs/{id}/items/{itemId}"
            return "/api/<unmatched>"
        exact = {
            ("api", "tasks"),
            ("api", "notifications"),
            ("api", "logs"),
            ("api", "resource-libraries"),
            ("api", "storages"),
            ("api", "security-audit"),
            ("api", "system", "status"),
            ("api", "configuration", "packages"),
            ("api", "configuration", "packages", "export", "configuration"),
            ("api", "configuration", "packages", "export", "results"),
            ("api", "automation", "task-definitions"),
            ("api", "files"),
            ("api", "storage", "files"),
            ("api", "media-libraries"),
        }
        key = tuple(parts)
        if key in exact:
            return "/" + "/".join(parts)
        if len(parts) == 3 and parts[:2] == ["api", "tasks"]:
            return f"/api/{parts[1]}/{{id}}"
        if len(parts) == 4 and parts[:3] == ["api", "automation", "task-definitions"]:
            return "/api/automation/task-definitions/{id}"
        if (
            len(parts) == 5
            and parts[:3] == ["api", "automation", "task-definitions"]
            and parts[4] == "occurrences"
        ):
            return "/api/automation/task-definitions/{id}/occurrences"
        if (
            len(parts) == 5
            and parts[:3] == ["api", "automation", "task-definitions"]
            and parts[4] == "preview"
        ):
            return "/api/automation/task-definitions/{id}/preview"
        if (
            len(parts) == 5
            and parts[:3] == ["api", "automation", "task-definitions"]
            and parts[4] == "previews"
        ):
            return "/api/automation/task-definitions/{id}/previews"
        if (
            len(parts) >= 6
            and parts[:3] == ["api", "automation", "task-definitions"]
            and parts[4] == "previews"
        ):
            return "/api/automation/task-definitions/{id}/previews/{previewId}"
        if (
            len(parts) == 5
            and parts[:3] == ["api", "automation", "task-definitions"]
            and parts[4] in {"copy", "enable", "disable"}
        ):
            return f"/api/automation/task-definitions/{{id}}/{parts[4]}"
        if len(parts) >= 4 and parts[:3] == ["api", "operations", "notifications"]:
            # The V2 Notification projections name their own bounded operator
            # surface without publishing Webhook identifiers, delivery
            # identifiers, endpoints or secret references in audit evidence.
            if len(parts) == 4 and parts[3] == "webhooks":
                return "/api/operations/notifications/webhooks"
            if parts[3] == "webhooks" and len(parts) == 5:
                return "/api/operations/notifications/webhooks/{id}"
            if parts[3] == "webhooks" and len(parts) == 6 and parts[5] == "test":
                return "/api/operations/notifications/webhooks/{id}/test"
            if parts[3] == "deliveries" and len(parts) == 5:
                return "/api/operations/notifications/deliveries/{id}"
            return "/api/<unmatched>"
        if len(parts) >= 3 and parts[:3] == ["api", "operations", "storage-management"]:
            # The V2 Storage management projections name their own bounded
            # operator surface without publishing revision identities or
            # Storage IDs in audit evidence.
            if len(parts) == 4 and parts[3] == "inventory":
                return "/api/operations/storage-management/inventory"
            if parts[3:] == ["submission"]:
                return "/api/operations/storage-management/submission"
            if len(parts) == 5 and parts[3] == "storage":
                return "/api/operations/storage-management/storage/{id}"
            if len(parts) == 6 and parts[3] == "storage" and parts[5] == "check":
                return "/api/operations/storage-management/storage/{id}/check"
            return "/api/<unmatched>"
        if len(parts) >= 3 and parts[:3] == ["api", "operations", "rules"]:
            # The rules-workspace surfaces name their own bounded operator route so
            # neither a family-specific object ID nor a revision identity appears in
            # security audit evidence.
            if len(parts) == 4 and parts[3] == "inventory":
                return "/api/operations/rules/inventory"
            if len(parts) == 4 and parts[3] == "recognition-configurations":
                return "/api/operations/rules/recognition-configurations"
            if len(parts) == 5 and parts[3] == "recognition-configurations":
                if parts[4] in {"editor", "submission"}:
                    return f"/api/operations/rules/recognition-configurations/{parts[4]}"
            if len(parts) == 4 and parts[3] == "form-authority":
                return "/api/operations/rules/form-authority"
            if len(parts) == 5 and parts[3] == "previews":
                return f"/api/operations/rules/previews/{parts[4]}"
            if parts[3] == "objects":
                if parts[4:] == ["submission"]:
                    return "/api/operations/rules/objects/submission"
                if len(parts) == 5:
                    return "/api/operations/rules/objects/{family}"
                if len(parts) == 6:
                    return "/api/operations/rules/objects/{family}/{id}"
                if len(parts) == 7 and parts[6] in {"copy", "impact", "disable-impact"}:
                    return f"/api/operations/rules/objects/{{family}}/{{id}}/{parts[6]}"
                if len(parts) == 8 and parts[6] == "state" and parts[7] in {"enable", "disable"}:
                    return f"/api/operations/rules/objects/{{family}}/{{id}}/state/{parts[7]}"
            return "/api/<unmatched>"
        if (
            len(parts) == 7
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5:7] in (["recovery", "decision"], ["recovery", "metadata-search"])
        ):
            return f"/api/tasks/{{task_id}}/items/{{item_id}}/recovery/{parts[6]}"
        if len(parts) == 5 and parts[:2] == ["api", "tasks"] and parts[3] == "items":
            return "/api/tasks/{task_id}/items/{item_id}"
        if (
            len(parts) == 6
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5] == "recovery"
        ):
            return "/api/tasks/{task_id}/items/{item_id}/recovery"
        if (
            len(parts) == 7
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5:7] == ["recovery", "continue"]
        ):
            return "/api/tasks/{task_id}/items/{item_id}/recovery/continue"
        if (
            len(parts) == 7
            and parts[:2] == ["api", "tasks"]
            and parts[3] == "items"
            and parts[5:7] == ["recovery", "prepare-summary"]
        ):
            return "/api/tasks/{task_id}/items/{item_id}/recovery/prepare-summary"
        if len(parts) == 4 and parts[:2] == ["api", "tasks"] and parts[3] == "cancel":
            return f"/api/tasks/{{id}}/{parts[3]}"
        if (
            len(parts) == 3
            and parts[:2] == ["api", "explore"]
            and parts[2]
            in {
                "browse",
                "search",
                "options",
            }
        ):
            # Explore reads are audited by operation: no keyword or filter
            # value enters security-audit route evidence.
            return f"/api/explore/{parts[2]}"
        if len(parts) == 4 and parts[:2] == ["api", "explore"]:
            # The work identity is logged through its immutable type+id shape,
            # never through a search keyword.
            return "/api/explore/{mediaType}/{id}"
        if (
            len(parts) == 4
            and parts[:2]
            in (
                ["api", "files"],
                ["api", "resource-libraries"],
            )
            and parts[3] in {"preview", "previews"}
        ):
            return f"/api/{parts[1]}/{{id}}/{parts[3]}"
        if len(parts) == 3 and parts[:2] == ["api", "resource-libraries"]:
            return "/api/resource-libraries/{id}"
        if len(parts) == 3 and parts[:2] == ["api", "storages"]:
            # The Storage Add/Edit surface is audited by template so the exact
            # Storage ID never appears in security audit route evidence.
            return "/api/storages/{id}"
        if (
            len(parts) == 4
            and parts[:2] == ["api", "storages"]
            and parts[3] in {"copy", "enable", "disable"}
        ):
            return f"/api/storages/{{id}}/{parts[3]}"
        if len(parts) == 4 and parts[:2] == ["api", "storages"] and parts[3] == "edit":
            return "/api/storages/{id}/edit"
        if (
            len(parts) == 5
            and parts[:2] == ["api", "resource-libraries"]
            and parts[3:] == ["files", "organize"]
        ):
            return "/api/resource-libraries/{id}/files/organize"
        if len(parts) == 4 and parts[:2] == ["api", "media-libraries"] and parts[3] == "files":
            return "/api/media-libraries/{id}/files"
        if (
            len(parts) == 4
            and parts[:2] == ["api", "media-libraries"]
            and parts[3] == "removal-preview"
        ):
            return "/api/media-libraries/{id}/removal-preview"
        if len(parts) == 3 and parts[:2] == ["api", "media-libraries"]:
            return "/api/media-libraries/{id}"
        return "/api/<unmatched>"

    @staticmethod
    def _explore_query(environ: dict) -> dict[str, list[str]]:
        """One bounded raw query dictionary; duplicate/unknown field checks
        belong to the Explore service's strict single-value parser."""

        raw = str(environ.get("QUERY_STRING", ""))
        try:
            return parse_qs(raw, keep_blank_values=True, max_num_fields=32)
        except ValueError as error:
            raise ValueError("explore query is malformed") from error

    _require_empty_query = staticmethod(require_empty_query)

    @staticmethod
    def _require_empty_body(environ: dict, resource: str) -> None:
        raw_length = str(environ.get("CONTENT_LENGTH", "")).strip()
        if not raw_length:
            return
        try:
            length = int(raw_length)
        except ValueError as error:
            raise ValueError("invalid Content-Length") from error
        if length != 0:
            raise ValueError(f"{resource} body must be empty")

    @staticmethod
    def _control_version(environ: dict, resource: str) -> str | None:
        """Read the optional optimistic-concurrency body of a lifecycle control.

        An empty body keeps the pre-existing cancellation contract working.
        When a body is supplied it must carry exactly the version the operator
        read, so a control submitted against a state that has already changed is
        rejected before any durable transition.
        """

        raw_length = str(environ.get("CONTENT_LENGTH", "")).strip()
        if not raw_length:
            return None
        try:
            length = int(raw_length)
        except ValueError as error:
            raise ValueError("invalid Content-Length") from error
        if length == 0:
            return None
        document = MediaFlowApi._document(environ)
        if set(document) != {"expectedUpdatedAt"}:
            raise ValueError(f"{resource} accepts only expectedUpdatedAt")
        expected = document["expectedUpdatedAt"]
        if (
            not isinstance(expected, str)
            or not expected.strip()
            or len(expected) > 128
            or not expected.isascii()
        ):
            raise ValueError("expectedUpdatedAt must be the version read by the operator")
        return expected

    @classmethod
    def _compatibility_document(cls, value) -> dict[str, object]:
        """Keep the historical document keys without the forbidden values.

        Existing clients may read these documents, so the historical field names
        are preserved.  Internal claim/fence, scope and fingerprint values never
        belong in an operator document, and a raw durable error is replaced by
        the normalized failure message plus the bounded failure evidence: a
        legacy or externally written row must never echo a credential, a private
        path or raw adapter text through this API.
        """

        document = {
            key: item
            for key, item in cls._value(value).items()
            if key not in _HIDDEN_DOCUMENT_FIELDS
        }
        raw_error = getattr(value, "error", None)
        failure = bounded_failure_document(raw_error)
        if "error" in document:
            document["error"] = None if failure is None else failure["message"]
        if failure is not None:
            document["failure"] = failure
        for key in (
            "failure_category",
            "failure_durable_state",
            "failure_side_effects",
            "failure_next_action",
        ):
            if key in document and isinstance(document[key], str):
                # Structured failure evidence is app-authored and bounded, but a
                # legacy or externally written row must not smuggle a credential
                # through it either.
                document[key] = redact_manual_text(document[key], limit=512) or None
        return document

    @classmethod
    def _task_document(cls, task, *, bounded: bool) -> dict[str, object]:
        return task_operator_document(task) if bounded else cls._compatibility_document(task)

    @classmethod
    def _task_item_document(
        cls, item, *, bounded: bool, checkpoint: dict[str, object] | None = None
    ) -> dict[str, object]:
        if bounded:
            return task_item_operator_document(item, checkpoint=checkpoint)
        document = cls._compatibility_document(item)
        for key in ("source_path", "destination_path"):
            if key in document:
                # A persisted identity column that is not a provably
                # Storage-relative identity fails closed in the compatibility
                # read too; bounded consumers render source_display, not this.
                document[key] = bounded_identity_path(document[key])
        if checkpoint is not None:
            document["checkpoint"] = checkpoint
        return document

    @classmethod
    def _task_result_document(cls, result, *, bounded: bool) -> dict[str, object]:
        if bounded:
            return task_result_operator_document(result)
        document = cls._compatibility_document(result)
        for key in ("source_path", "destination_path"):
            if key in document:
                document[key] = bounded_identity_path(document[key])
        return document

    def _cancel_task(
        self,
        service: TaskLifecycleService,
        task_id: str,
        expected_version: str | None,
        binding,
    ):
        """Cancel one Task through the execution path that really observes it."""

        task = service.require(task_id)
        require_cancellable(task)
        return service.cancel(task_id, expected_version=expected_version)

    def _notification_delivery_lease_seconds(self) -> float:
        """Return the signed delivery lease window used for staleness evidence.

        Prefer the lease actually consumed by the Notification Worker from the
        current managed Active runtime configuration; fall back to the shared
        domain default when no Active runtime snapshot is available to this
        surface (for example the management-only harness).
        """

        settings = getattr(self._runtime_binding, "runtime_settings", None)
        if isinstance(settings, dict):
            value = settings.get("settings", {}).get("notifications.deliveryLeaseSeconds")
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return float(value)
        return DELIVERY_LEASE_DEFAULT_SECONDS

    @staticmethod
    def _log_query(environ: dict) -> tuple[int, LogLevel | None, DecodedCursor | None]:
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"limit", "level", "cursor"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError("log query accepts limit, level, and cursor once")
        limit = parse_bounded_limit(values.get("limit", ["100"])[0], "log")
        raw_level = values.get("level", ["all"])[0]
        if raw_level == "all":
            level = None
        else:
            try:
                level = LogLevel[raw_level]
            except KeyError as error:
                raise ValueError("log level is invalid") from error
        raw_cursor = values.get("cursor")
        cursor = (
            decode_directional_cursor(
                raw_cursor[0],
                "operational_logs",
                expected_scope=level.name if level else "all",
            )
            if raw_cursor
            else None
        )
        return limit, level, cursor

    @staticmethod
    def _collection_page(environ: dict, resource: str) -> tuple[int, DecodedCursor | None]:
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"limit", "cursor"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError(f"{resource} query accepts limit and cursor once")
        limit = parse_bounded_limit(values.get("limit", ["100"])[0], resource.rstrip("s"))
        raw_cursor = values.get("cursor")
        return limit, decode_directional_cursor(raw_cursor[0], resource) if raw_cursor else None

    @staticmethod
    def _task_collection_query(
        environ: dict,
    ) -> tuple[PersistentTaskStatus | None, str | None, int, DecodedCursor | None]:
        """Bounded Task collection filter state plus its filter-bound cursor.

        The submitted filters are part of the cursor scope, so a cursor minted
        for one filter state is rejected as soon as the submitted status or
        command differs, and a cursor minted without filters is rejected when
        filters are submitted.
        """

        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"limit", "cursor", "status", "command"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError("task query accepts limit, cursor, status, and command once")
        limit = parse_bounded_limit(values.get("limit", ["100"])[0], "task")
        raw_status = values.get("status", ["all"])[0]
        if raw_status in {"", "all"}:
            status = None
        else:
            try:
                status = PersistentTaskStatus(raw_status)
            except ValueError as error:
                raise ValueError("task status is invalid") from error
        raw_command = values.get("command", [""])[0]
        command = None if raw_command in {"", "all"} else raw_command
        if command is not None and not TASK_COMMAND_FILTER.fullmatch(command):
            raise ValueError("task command filter is invalid")
        scope = _collection_scope(status.value if status else None, command)
        raw_cursor = values.get("cursor")
        cursor = (
            decode_directional_cursor(
                raw_cursor[0],
                "tasks",
                expected_scope=scope,
                # Without a submitted filter the collection keeps the
                # pre-existing unfiltered cursor contract.
                scope_optional=status is None and command is None,
            )
            if raw_cursor
            else None
        )
        return status, command, limit, cursor

    @staticmethod
    def _task_detail_page(
        environ: dict,
    ) -> tuple[int, int, DecodedCursor | None, DecodedCursor | None]:
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        allowed = {"itemLimit", "resultLimit", "itemCursor", "resultCursor"}
        if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
            raise ValueError("task detail query fields must be supported and specified once")
        raw_item_cursor = values.get("itemCursor")
        raw_result_cursor = values.get("resultCursor")
        return (
            parse_bounded_limit(values.get("itemLimit", ["100"])[0], "task item"),
            parse_bounded_limit(values.get("resultLimit", ["100"])[0], "task result"),
            decode_directional_cursor(raw_item_cursor[0], "task_items")
            if raw_item_cursor
            else None,
            decode_directional_cursor(raw_result_cursor[0], "task_results")
            if raw_result_cursor
            else None,
        )

    _list_page = staticmethod(list_page)

    _page_window = staticmethod(page_window)

    _page_cursor = staticmethod(page_cursor)

    def _safe_audit(self, *args) -> None:
        try:
            if len(args) >= 6 and self._suppress_file_detail_audit(args[4], args[3], args[2]):
                return
            self._audit(*args)
        except Exception:
            pass

    @staticmethod
    def _is_retired_api_path(path: str) -> bool:
        """Whether the request targets a retired versioned API prefix.

        The canonical namespace is flat, so a second segment that names a
        retired version is never a resource family. Recognizing it here keeps
        every old read and write an unknown route with no authentication,
        Active resolution or business effect.
        """

        parts = [part for part in path.split("/") if part]
        return len(parts) >= 2 and parts[1] in _RETIRED_API_NAMESPACES

    @staticmethod
    def _suppress_file_detail_audit(path: str, method: str, principal) -> bool:
        """Read-only journey projections must not create durable audit mutations.

        A browser session's page reads only project already durable state, so
        they add no audit noise.  An issued API token is an independent script
        identity whose successful calls are the operator's audit evidence, so
        every token read is recorded with its stable token ID.
        """

        if method != "GET" or principal is None:
            return False
        if isinstance(principal, AuthenticatedApiToken):
            return False
        if ApiPermission.READ not in getattr(principal, "permissions", ()):
            return False
        parts = [part for part in str(path).split("/") if part]
        if parts in (
            ["api", "management", "readiness"],
            ["api", "workers", "readiness"],
            ["api", "workers"],
        ):
            return True
        if parts[:2] == ["api", "tasks"]:
            return True
        if parts[:3] == ["api", "automation", "task-definitions"] and (
            len(parts) in {3, 4} or (len(parts) == 5 and parts[4] == "occurrences")
        ):
            return True
        return (
            parts == ["api", "storage", "files"]
            or (
                len(parts) == 4
                and parts[:2] == ["api", "resource-libraries"]
                and parts[3] == "files"
            )
            or parts == ["api", "media-libraries"]
            or (len(parts) == 4 and parts[:2] == ["api", "media-libraries"] and parts[3] == "files")
        )

    _document = staticmethod(read_json_object)

    @staticmethod
    def _file_stats_query(environ: dict) -> tuple[str | None, str | None]:
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        allowed = {"resourceLibrary", "storage"}
        if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
            raise ValueError("file stats query accepts resourceLibrary and storage once")
        return values.get("resourceLibrary", [None])[0], values.get("storage", [None])[0]

    @staticmethod
    def _file_resource_query(environ: dict) -> str | None:
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"resourceLibrary"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError("file detail query accepts resourceLibrary once")
        return values.get("resourceLibrary", [None])[0]

    @staticmethod
    def _file_by_source_query(environ: dict) -> tuple[str, str, str | None]:
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"storageId", "path", "resourceLibrary"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError(
                "file by-source query accepts storageId, path, and resourceLibrary once"
            )
        storage_id = values.get("storageId", [None])[0]
        path = values.get("path", [None])[0]
        if not storage_id or not path:
            raise ValueError("file by-source query requires storageId and path")
        return storage_id, path, values.get("resourceLibrary", [None])[0]

    def _manual_organize_routes(self) -> ManualOrganizeRoutes:
        return ManualOrganizeRoutes(
            intents=self._manual_intents,
            previews=self._manual_previews,
            executions=self._manual_execution,
            recovery=self._manual_recovery,
            discovery=self._media_discovery,
            documents=ManualOrganizeDocuments(
                self._repository,
                worker_service=self._worker_service,
                intents=self._manual_intents,
                previews=self._manual_previews,
                executions=self._manual_execution,
                discovery=self._media_discovery,
            ),
        )

    def _manual_discovery_routes(self) -> ManualDiscoveryRoutes:
        return ManualDiscoveryRoutes(
            self._media_discovery,
            ManualDiscoveryDocuments(
                self._repository,
                worker_service=self._worker_service,
                discovery=self._media_discovery,
            ),
        )

    def _task_center_routes(self) -> TaskCenterRoutes:
        return TaskCenterRoutes(
            repository=self._repository,
            checkpoint_service=self._checkpoint_service,
            task_item_recovery=self._task_item_recovery,
            package_exchange=self._package_exchange,
            runtime_snapshot_validator=self._runtime_snapshot_validator,
        )

    def _automation_engine_settings_projection(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """The focused four-field engine settings read and checked Save.

        This is a distinct contract from the generic managed Settings editor:
        ``GET`` states the published target plus each live consumer's own
        adoption, and ``PUT`` publishes exactly these four fields from the
        checked Active.  The generic ``/api/system/settings`` Draft semantics
        stay unchanged and keep their own validation/activation journey.
        """

        service = getattr(self, "_automation_settings", None)
        if service is None:
            return self._error(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        if method == "GET":
            self._require(principal, ApiPermission.READ)
            self._require_empty_query(environ, "automation engine settings")
            document = service.read()
            document["authority"] = "MANAGED"
            document["canManage"] = self._principal_has_permission(
                principal, ApiPermission.MANAGE_CONFIGURATION
            )
            return self._response(start_response, 200, document)
        self._require(principal, ApiPermission.MANAGE_CONFIGURATION)
        document = self._document(environ)
        expected: dict[str, object] = {}
        for key in ("expectedRevisionId", "expectedRevisionVersion", "expectedDigest"):
            value = document.pop(key, None)
            if value is None:
                continue
            if key == "expectedRevisionVersion":
                if isinstance(value, bool) or not isinstance(value, int):
                    raise ValueError(f"{key} must be an integer")
            elif not isinstance(value, str):
                raise ValueError(f"{key} must be a string")
            expected[key] = value
        # The client-generated submission identity names exactly this request, so
        # a lost response is reconciled against *its own* durable evidence rather
        # than against equal values that another writer published.
        submission_id = document.pop("submissionId", None)
        # An unknown submission is reconciled by reading durable evidence, never
        # by re-submitting the mutation automatically.
        if document.pop("reconcile", False) is True:
            payload = document.pop("settings", document)
            result = service.reconcile(
                payload,
                actor=principal.principal_id,
                submission_id=submission_id,
            )
            return self._response(start_response, 200, result)
        prepared: list[_ApiRuntimeBinding] = []
        with self._runtime_binding_lock:
            # Pin this process to the same save-time Active the predecessor was
            # observed from, exactly like every other checked Save.
            self._refresh_configuration_binding_locked()
            try:
                result = service.save(
                    document,
                    actor=principal.principal_id,
                    expected_revision_id=expected.get("expectedRevisionId"),  # type: ignore[arg-type]
                    expected_version=expected.get("expectedRevisionVersion"),  # type: ignore[arg-type]
                    expected_digest=expected.get("expectedDigest"),  # type: ignore[arg-type]
                    submission_id=submission_id,  # type: ignore[arg-type]
                    before_publish=lambda revision: prepared.append(
                        self._prepare_runtime_binding_for_revision(revision)
                    ),
                )
            except (ConfigurationActivationConflict, ConfigurationVersionConflict):
                # The repository fences concurrency authoritatively: consume the
                # winning Active before returning the stale/conflict result.
                self._refresh_configuration_binding_locked()
                raise
            except AutomationSettingsPublicationError as error:
                self._safe_audit(
                    environ,
                    None,
                    principal,
                    method,
                    "/api/operations/automation/settings",
                    "automation-engine-settings",
                    "conflict" if error.status < 500 else "error",
                    error.status,
                )
                return self._error(
                    start_response,
                    error.status,
                    error.code,
                    str(error),
                    details=error.details,
                )
            if result.get("published") is True:
                if len(prepared) != 1:
                    # Publication prepared no binding: this process must not claim
                    # it now serves the new Active.
                    self._refresh_configuration_binding_locked()
                    raise AutomationSettingsPublicationError(
                        "automation_settings_runtime_failed",
                        "the successor runtime binding was not prepared; the previous Active "
                        "remains in use",
                        status=503,
                        stage="prepare",
                        durable_state="active_preserved",
                        side_effects=(
                            "successor_draft_and_read_only_evidence_retained; "
                            "Active pointer unchanged"
                        ),
                        next_action=(
                            "correct the runtime configuration, refresh the published values and "
                            "save again"
                        ),
                    )
                # Publish the newly prepared runtime binding exactly like every
                # other checked Save, so this API process then reads the new Active.
                self._publish_runtime_binding(prepared[0])
        result["sideEffects"] = result.get("sideEffects", "none")
        result["readback"] = service.read()
        return self._response(start_response, 201 if result.get("published") else 200, result)

    @staticmethod
    def _principal_has_permission(
        principal: ResolvedApiPrincipal, permission: ApiPermission
    ) -> bool:
        return permission in getattr(principal, "permissions", frozenset())

    def _automation_read_routes(self) -> AutomationReadRoutes:
        return AutomationReadRoutes(
            repository=self._repository,
            managed=self._configuration_service,
            configuration_objects=self._configuration_objects,
            occurrences=self._automation_occurrences,
            workspace=self._automation_workspace,
            run_once=self._automation_run_once,
            now=self._automation_now,
            timezone_name=self._automation_system_timezone,
        )

    def _automation_now(self) -> datetime:
        """The single evaluation instant the Automation cards are computed at.

        Overridable so a controlled-clock test can assert one exact calendar
        boundary without freezing the process clock; production always reads
        the real current instant.
        """

        return datetime.now(UTC)

    def _automation_system_timezone(self) -> str:
        """The one configured system timezone the metric calendar uses.

        Read from the same Active managed document the rest of the surface
        reads, never from a Cron/browser value.  An unreadable/absent timezone
        is explicitly ``UTC`` with a truthful ``available: False`` marker at
        the metric level, so a card never silently pretends a different zone.
        """

        binding = getattr(self, "_runtime_binding", None)
        configuration = getattr(binding, "runtime_configuration", None)
        timezone = getattr(configuration, "timezone", None)
        if isinstance(timezone, str) and timezone.strip():
            return timezone.strip()
        if self._configuration_service is not None:
            try:
                active = self._configuration_service.active()
            except Exception:
                active = None
            if active is not None and isinstance(active.document, dict):
                candidate = active.document.get("timezone")
                if isinstance(candidate, str) and candidate.strip():
                    return candidate.strip()
        return "UTC"

    def _apply_automation_publication(
        self, publish: PublishSuccessor, object_id: str | None
    ) -> ManagedConfigurationRevision:
        def preparation_error(
            _revision: ManagedConfigurationRevision,
        ) -> AutomationDefinitionSaveError:
            return AutomationDefinitionSaveError(
                "automation_definition_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                definition_id=object_id,
                stage="activate",
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry",
            )

        return publish_with_runtime_binding(
            publish,
            lock=self._runtime_binding_lock,
            refresh=self._refresh_configuration_binding_locked,
            prepare_binding=self._prepare_automation_binding_for_revision,
            adopt_binding=self._publish_runtime_binding,
            preparation_error=preparation_error,
        )

    def _automation_command_routes(self) -> AutomationCommandRoutes:
        return AutomationCommandRoutes(
            workspace=self._automation_workspace,
            managed=self._configuration_service,
            configuration_objects=self._configuration_objects,
            run_once=self._automation_run_once,
            discovery=self._media_discovery,
            apply_publication=self._apply_automation_publication,
        )

    def _prepare_automation_binding_for_revision(self, revision):
        """Bind the Automation successor to runtime, or fail with its own code."""

        try:
            return self._prepare_runtime_binding_for_revision(revision)
        except ResourceLibrarySaveError as error:
            if error.code != "resource_library_runtime_failed":
                raise
            raise AutomationDefinitionSaveError(
                "automation_definition_runtime_failed",
                str(error),
                status=error.status,
                revision_id=error.revision_id,
                durable_state=error.durable_state,
                side_effects=error.side_effects,
                retry_safe=error.retry_safe,
                next_action=error.next_action,
            ) from error

    def _rules_routes(self) -> RulesRoutes:
        return RulesRoutes(
            configuration_service=self._configuration_service,
            configuration_objects=self._configuration_objects,
            workspace=self._rules_workspace,
            analysis=self._rules_analysis,
            apply_publication=self._apply_rules_publication,
        )

    def _apply_rules_publication(
        self, publish: PublishSuccessor, family: str | None, object_id: str | None
    ) -> ManagedConfigurationRevision:
        def preparation_error(_revision: ManagedConfigurationRevision) -> RulesWorkspaceSaveError:
            return RulesWorkspaceSaveError(
                "rules_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                object_kind=family,
                object_id=object_id,
                stage="activate",
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry Save",
            )

        return publish_with_runtime_binding(
            publish,
            lock=self._runtime_binding_lock,
            refresh=self._refresh_configuration_binding_locked,
            prepare_binding=self._prepare_rules_binding_for_revision,
            adopt_binding=self._publish_runtime_binding,
            preparation_error=preparation_error if family is not None else None,
        )

    def _prepare_rules_binding_for_revision(self, revision):
        """Bind the rules successor to runtime, or fail with its own code."""

        try:
            return self._prepare_runtime_binding_for_revision(revision)
        except ResourceLibrarySaveError as error:
            if error.code != "resource_library_runtime_failed":
                raise
            raise RulesWorkspaceSaveError(
                "rules_runtime_failed",
                str(error),
                status=error.status,
                stage="bind",
                revision_id=error.revision_id,
                durable_state=error.durable_state,
                side_effects=error.side_effects,
                retry_safe=error.retry_safe,
                next_action=error.next_action,
            ) from error

    def _storage_routes(self) -> StorageRoutes:
        return StorageRoutes(
            configuration_service=self._configuration_service,
            configuration_objects=self._configuration_objects,
            apply_publication=self._apply_storage_publication,
        )

    def _apply_library_publication(
        self, publish: PublishSuccessor, preparation_error: BindingPreparationError
    ) -> ManagedConfigurationRevision:
        return publish_with_runtime_binding(
            publish,
            lock=self._runtime_binding_lock,
            refresh=self._refresh_configuration_binding_locked,
            prepare_binding=self._prepare_runtime_binding_for_revision,
            adopt_binding=self._publish_runtime_binding,
            preparation_error=preparation_error,
        )

    def _apply_storage_publication(
        self, publish: PublishSuccessor, *, refresh_on_conflict: bool
    ) -> ManagedConfigurationRevision:
        return publish_with_runtime_binding(
            publish,
            lock=self._runtime_binding_lock,
            refresh=self._refresh_configuration_binding_locked,
            prepare_binding=self._prepare_storage_binding_for_revision,
            adopt_binding=self._publish_runtime_binding,
            refresh_on_conflict=refresh_on_conflict,
        )

    def _prepare_storage_binding_for_revision(self, revision):
        """Bind the Storage Save successor to runtime, or fail with its own code.

        The shared runtime-binding preparation is authoritative; only the
        bounded failure identity differs, so a Storage Save runtime error
        reports `storage_runtime_failed` instead of borrowing the
        ResourceLibrary code family.
        """

        try:
            return self._prepare_runtime_binding_for_revision(revision)
        except ResourceLibrarySaveError as error:
            if error.code != "resource_library_runtime_failed":
                raise
            raise ResourceLibrarySaveError(
                "storage_runtime_failed",
                str(error),
                status=error.status,
                revision_id=error.revision_id,
                durable_state=error.durable_state,
                side_effects=error.side_effects,
                retry_safe=error.retry_safe,
                next_action=error.next_action,
            ) from error

    def _notification_routes(self) -> NotificationRoutes:
        return NotificationRoutes(
            repository=self._repository,
            configuration_service=self._configuration_service,
            configuration_objects=self._configuration_objects,
            webhook_tests=self._webhook_tests,
            notification_deliveries=self._notification_deliveries,
            delivery_lease_seconds=self._notification_delivery_lease_seconds,
        )

    def _webhook_publication(self) -> WebhookPublication:
        return WebhookPublication(self._publish_configuration_object, self._system_settings)

    def _pipeline_evidence_value(evidence) -> dict:
        return evidence.document()

    @staticmethod
    def _file_detail_item_value(item) -> dict:
        return {
            "taskId": item.task_id,
            "itemId": item.item_id,
            "status": item.status,
            "stage": item.stage,
            "updatedAt": item.updated_at.isoformat(),
            "sourceStorageId": item.source_storage_id,
            "resourceLibraryId": item.resource_library_id,
            "sourcePath": item.source_path,
            "sourceOccurrenceId": item.source_occurrence_id,
            "sourceFingerprint": item.source_fingerprint,
            "sourceFingerprintState": item.source_fingerprint_state,
            "checkpoint": item.checkpoint,
        }

    @staticmethod
    def _file_result_value(
        result,
        *,
        include_source: bool = True,
        latest: bool = False,
        relevance: str | None = None,
    ) -> dict:
        document = {
            "resultId": result.result_id,
            "taskId": result.task_id,
            "itemId": result.item_id,
            "status": result.status,
            "recognitionType": result.recognition_type,
            "provider": result.provider,
            "providerId": result.provider_id,
            "title": result.title,
            "metadataPolicyId": result.metadata_policy_id,
            "namingPolicyId": result.naming_policy_id,
            "classificationPolicyId": result.classification_policy_id,
            "organizePolicyId": result.organize_policy_id,
            "operation": result.operation,
            "destinationStorageId": result.destination_storage_id,
            "destinationPath": result.destination_path,
            "createdAt": result.created_at.isoformat(),
            "retryAttempts": result.retry_attempts,
            "cleanupStatus": result.cleanup_status,
            "error": result.error,
            "sourceOccurrenceId": result.source_occurrence_id,
            "sourceFingerprint": result.source_fingerprint,
            "sourceFingerprintState": result.source_fingerprint_state,
        }
        explanation = failure_document(result.error)
        if explanation is not None:
            document["failureExplanation"] = explanation
        if include_source:
            document["sourceStorageId"] = result.source_storage_id
            document["sourcePath"] = result.source_path
        if not latest:
            document["effectCertainty"] = result.effect_certainty
            document["uncertainEffects"] = list(result.uncertain_effects)
            document["completedOperations"] = list(result.completed_operations)
            document["attachmentCount"] = result.attachment_count
            document["primaryCompleted"] = result.primary_completed
            document["attachmentResults"] = list(result.attachment_results)
        if relevance is not None:
            document["relevance"] = relevance
            document["current"] = relevance == "current"
        return redact_manual_value(document)

    @classmethod
    def _value(cls, value):
        if hasattr(value, "__dataclass_fields__"):
            document = {
                key: cls._value(item)
                for key, item in asdict(value).items()
                if key not in {"claim_token", "scope_path"}
            }
            explanation = failure_document(document.get("error"))
            if explanation is not None:
                document["failureExplanation"] = explanation
            return document
        if isinstance(value, datetime):
            return value.isoformat()
        if isinstance(value, Enum):
            return value.value
        if isinstance(value, tuple):
            return [cls._value(item) for item in value]
        if isinstance(value, dict):
            return {str(key): cls._value(item) for key, item in value.items()}
        return value

    _response = staticmethod(json_response)

    _error = staticmethod(error_response)
