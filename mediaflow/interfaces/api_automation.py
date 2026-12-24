"""Wire Automation routes to publication, execution and durable run services."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING

from mediaflow.application.automation_definition_occurrence import (
    AutomationDefinitionOccurrenceService,
)
from mediaflow.application.automation_execution_authority import AutomationExecutionAuthority
from mediaflow.application.automation_execution_intent import (
    assert_schedule_continuity,
    live_definition,
    resolve_principal,
)
from mediaflow.application.automation_workspace_commands import AutomationWorkspaceCommandService
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.automation_commands import AutomationCommandRoutes
from mediaflow.interfaces.automation_read_routes import AutomationReadRoutes
from mediaflow.interfaces.automation_routes import AutomationRoutes
from mediaflow.interfaces.automation_run_once_routes import AutomationRunOnceRoutes
from mediaflow.interfaces.automation_settings_routes import AutomationSettingsRoutes

if TYPE_CHECKING:
    from mediaflow.application.accounts import AccountService
    from mediaflow.application.api_tokens import ApiTokenService
    from mediaflow.application.configuration_snapshot import ManagedConfigurationService
    from mediaflow.application.processing_checkpoint import ProcessingCheckpointService
    from mediaflow.interfaces.api_audit import ApiAudit
    from mediaflow.interfaces.api_configuration import ConfigurationServices
    from mediaflow.interfaces.api_organizing import OrganizingPreparation
    from mediaflow.interfaces.api_runtime import ApiRuntime
    from mediaflow.interfaces.runtime_publication import RuntimePublication


class ConfiguredPermissionAuthority:
    """Resolve the principal's permissions from the current authority."""

    def __init__(
        self,
        fallback: tuple[ResolvedApiPrincipal, ...],
        configuration_service: ManagedConfigurationService | None,
        account_service: AccountService | None,
        api_tokens: ApiTokenService | None = None,
    ) -> None:
        self._fallback = tuple(fallback)
        self._configuration_service = configuration_service
        self._account_service = account_service
        self._api_tokens = api_tokens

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


class ApiAutomation:
    def __init__(
        self,
        repository,
        configuration_service: ManagedConfigurationService | None,
        *,
        principals: tuple[ResolvedApiPrincipal, ...],
        accounts: AccountService | None,
        api_tokens: ApiTokenService | None,
        configuration: ConfigurationServices,
        preparation: OrganizingPreparation,
        checkpoints: ProcessingCheckpointService,
    ) -> None:
        self._repository = repository
        self._configuration = configuration
        self._preparation = preparation
        if configuration_service is not None:
            configuration_service.bind_automation_publication_authority(
                ConfiguredPermissionAuthority(
                    principals, configuration_service, accounts, api_tokens
                )
            )
        self.execution_authority = AutomationExecutionAuthority(
            repository,
            permission_authority=ConfiguredPermissionAuthority(
                principals, configuration_service, accounts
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
        self.occurrences = AutomationDefinitionOccurrenceService(repository)
        self.occurrences.attach_checkpoint_service(checkpoints)
        self.workspace = (
            AutomationWorkspaceCommandService(configuration.objects)
            if configuration.objects is not None
            else None
        )
        if self.workspace is not None:
            # Historical forms read the exact revision pinned by the newest durable occurrence.
            self.workspace.bind_occurrence_store(
                lambda definition_id: self.occurrences.latest(definition_id)
            )

    def routes(
        self,
        configuration_service: ManagedConfigurationService | None,
        *,
        runtime: ApiRuntime,
        publication: RuntimePublication,
        audit: ApiAudit,
    ) -> AutomationRoutes:
        run_once = AutomationRunOnceRoutes(self._preparation.run_once, self._preparation.discovery)
        objects = self._configuration.objects
        return AutomationRoutes(
            configuration_objects=objects,
            refresh_binding=runtime.refresh,
            reads=AutomationReadRoutes(
                repository=self._repository,
                managed=configuration_service,
                configuration_objects=objects,
                occurrences=self.occurrences,
                workspace=self.workspace,
                run_once=self._preparation.run_once,
                now=self.now,
                timezone_name=lambda: _system_timezone(runtime, configuration_service),
            ),
            commands=AutomationCommandRoutes(
                workspace=self.workspace,
                managed=configuration_service,
                configuration_objects=objects,
                run_once=run_once,
                apply_publication=publication.publish_automation,
            ),
            run_once=run_once,
            settings=AutomationSettingsRoutes(
                self._configuration.automation_settings,
                binding_lock=runtime.lock,
                refresh_binding=runtime.refresh_locked,
                prepare_binding=runtime.prepare,
                adopt_binding=runtime.adopt,
                audit=audit.record_safely,
            ),
        )

    @staticmethod
    def now() -> datetime:
        """The evaluation instant shared by the Automation metrics."""

        return datetime.now(UTC)


def _system_timezone(
    runtime: ApiRuntime, configuration_service: ManagedConfigurationService | None
) -> str:
    configuration = getattr(runtime.binding, "runtime_configuration", None)
    timezone = getattr(configuration, "timezone", None)
    if isinstance(timezone, str) and timezone.strip():
        return timezone.strip()
    if configuration_service is not None:
        try:
            active = configuration_service.active()
        except Exception:
            active = None
        if active is not None and isinstance(active.document, dict):
            candidate = active.document.get("timezone")
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()
    return "UTC"
