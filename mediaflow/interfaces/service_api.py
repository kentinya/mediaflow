from __future__ import annotations

import os
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import partial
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
)
from mediaflow.application.automation_run_once import (
    AutomationRunOnceService,
)
from mediaflow.application.automation_settings import (
    AutomationSettingsService,
)
from mediaflow.application.automation_workspace_commands import (
    AutomationWorkspaceCommandService,
)
from mediaflow.application.configuration_objects import (
    ConfigurationObjectService,
)
from mediaflow.application.configuration_snapshot import (
    ManagedConfigurationService,
)
from mediaflow.application.explore import ExploreService
from mediaflow.application.manual_organize import ManualOrganizeIntentService
from mediaflow.application.manual_organize_execution import ManualOrganizeExecutionService
from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
from mediaflow.application.manual_recovery_continuation import (
    ManualRecoveryContinuationService,
)
from mediaflow.application.manual_task_continuation import (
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
)
from mediaflow.application.system_settings import (
    SystemSettingsService,
)
from mediaflow.application.task_item_recovery import TaskItemRecoveryService
from mediaflow.application.task_scheduling import TaskSchedulingService
from mediaflow.application.webhook_test import WebhookTestService
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationActivationConflict,
    ConfigurationObjectKind,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ResourceLibrarySaveError,
    RulesWorkspaceSaveError,
    RuntimeConfigurationNotConfigured,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.failure import failure_document
from mediaflow.domain.logging import LogLevel
from mediaflow.domain.manual_safety import redact_manual_value
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.system_settings import (
    SystemSettings,
)
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION
from mediaflow.infrastructure.webhook import UrllibWebhookTransport
from mediaflow.interfaces.api_audit import ApiAudit, skip_api_read_audit
from mediaflow.interfaces.api_error_responses import api_error_response
from mediaflow.interfaces.api_http import (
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
from mediaflow.interfaces.automation_read_routes import AutomationReadRoutes
from mediaflow.interfaces.automation_routes import AutomationRoutes
from mediaflow.interfaces.automation_run_once_routes import AutomationRunOnceRoutes
from mediaflow.interfaces.automation_settings_routes import AutomationSettingsRoutes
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
from mediaflow.interfaces.operator_documents import (
    operator_record_value,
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
from mediaflow.interfaces.task_item_routes import TaskItemRoutes
from mediaflow.interfaces.task_routes import TaskRoutes
from mediaflow.interfaces.v2_ui import v2_ui_asset
from mediaflow.interfaces.webhook_publication import WebhookPublication
from mediaflow.interfaces.worker_routes import WorkerRoutes

# The current HTTP API shares one unversioned namespace: the segments after
# ``/api`` identify the resource family directly, and those same segments drive
# dispatch, Active/permission decisions and audit classification. A retired
# versioned prefix is an ordinary unknown route: it ends with the JSON 404
# before authentication, so no old client can reach a business service.
_API_ROOT = "/api"


_RETIRED_API_NAMESPACES = frozenset({"v1", "v2"})

# The static policy allows Explore posters from the fixed TMDB image host.
_V2_STATIC_CSP = (
    "default-src 'self'; connect-src 'self'; "
    "script-src 'self'; style-src 'self'; img-src 'self' https://image.tmdb.org; "
    "object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'none'"
)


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
        self._request_audit = ApiAudit(repository)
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
            audit=self._request_audit.record,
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
        principal = None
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
                    self._request_audit.record(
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
                    self._request_audit.record(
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
                if not skip_api_read_audit(path, method, principal):
                    self._request_audit.record(
                        environ, request_id, principal, method, path, "request", "started", 0
                    )
                statuses = []

                def capture(status, headers):
                    statuses.append(int(status.split()[0]))
                    return start_response(status, headers)

                result = self._dispatch(method, path, environ, capture, principal)
                status = statuses[0] if statuses else 500
                self._request_audit.record_safely(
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
        except Exception as error:
            return api_error_response(
                error,
                start_response,
                path=path,
                method=method,
                audit=partial(
                    self._request_audit.record_safely, environ, request_id, principal, method, path
                ),
                notification_deliveries=self._notification_deliveries,
                delivery_lease_seconds=self._notification_delivery_lease_seconds,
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
        if parts[:2] == ["api", "tasks"]:
            if parts[3:4] == ["items"]:
                task_response = self._task_item_routes().dispatch(
                    parts[4:], method, environ, start_response, principal, parts[2]
                )
            else:
                task_response = self._task_routes().dispatch(
                    parts[2:],
                    method,
                    environ,
                    start_response,
                    principal,
                    bounded=operations_projection,
                )
            if task_response is not None:
                return task_response
        if automation_definition_route:
            automation_response = self._automation_routes().managed_definitions(
                parts, method, environ, start_response, principal
            )
            if automation_response is not None:
                return automation_response
        if parts[:3] == ["api", "operations", "automation"]:
            automation_response = self._automation_routes().operations(
                parts, method, environ, start_response, principal
            )
            if automation_response is not None:
                return automation_response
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
                {
                    "items": [
                        operator_record_value(item)
                        for item in self._repository.list_security_audit()
                    ]
                },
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

    _list_page = staticmethod(list_page)

    _page_window = staticmethod(page_window)

    _page_cursor = staticmethod(page_cursor)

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

    def _task_routes(self) -> TaskRoutes:
        return TaskRoutes(
            repository=self._repository,
            checkpoints=self._checkpoint_service,
            manual_execution=self._manual_execution,
            runtime_snapshot_validator=self._runtime_snapshot_validator,
        )

    def _task_item_routes(self) -> TaskItemRoutes:
        return TaskItemRoutes(
            checkpoints=self._checkpoint_service,
            item_recovery=self._task_item_recovery,
            recovery_admission=self._recovery_admission,
            manual_execution=self._manual_execution,
            manual_recovery=self._manual_recovery,
            manual_task_continuation=self._manual_task_continuation,
        )

    def _task_center_routes(self) -> TaskCenterRoutes:
        return TaskCenterRoutes(
            repository=self._repository,
            checkpoint_service=self._checkpoint_service,
            task_item_recovery=self._task_item_recovery,
            package_exchange=self._package_exchange,
            runtime_snapshot_validator=self._runtime_snapshot_validator,
        )

    def _automation_routes(self) -> AutomationRoutes:
        run_once = AutomationRunOnceRoutes(self._automation_run_once, self._media_discovery)
        return AutomationRoutes(
            configuration_objects=self._configuration_objects,
            refresh_binding=self._refresh_configuration_binding,
            reads=self._automation_read_routes(),
            commands=AutomationCommandRoutes(
                workspace=self._automation_workspace,
                managed=self._configuration_service,
                configuration_objects=self._configuration_objects,
                run_once=run_once,
                apply_publication=self._apply_automation_publication,
            ),
            run_once=run_once,
            settings=AutomationSettingsRoutes(
                self._automation_settings,
                binding_lock=self._runtime_binding_lock,
                refresh_binding=self._refresh_configuration_binding_locked,
                prepare_binding=self._prepare_runtime_binding_for_revision,
                adopt_binding=self._publish_runtime_binding,
                audit=self._request_audit.record_safely,
            ),
        )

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

    _response = staticmethod(json_response)

    _error = staticmethod(error_response)
