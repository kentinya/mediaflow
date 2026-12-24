"""Assemble the services that manage the API's published configuration."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING

from mediaflow.application.automation_settings import AutomationSettingsService
from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.package_exchange import PackageExchangeService
from mediaflow.application.rules_object_analysis import RulesObjectAnalysisService
from mediaflow.application.rules_workspace_commands import RulesWorkspaceCommandService
from mediaflow.application.system_settings import SystemSettingsService
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION

if TYPE_CHECKING:
    from mediaflow.application.configuration_snapshot import ManagedConfigurationService
    from mediaflow.domain.storage import Storage


@dataclass
class ConfigurationServices:
    objects: ConfigurationObjectService | None = None
    rules_workspace: RulesWorkspaceCommandService | None = None
    rules_analysis: RulesObjectAnalysisService | None = None
    system_settings: SystemSettingsService | None = None
    automation_settings: AutomationSettingsService | None = None
    package_exchange: PackageExchangeService | None = None


def build_configuration_services(
    repository,
    configuration_service: ManagedConfigurationService | None,
    *,
    metadata_provider_registry_factory,
    storage_adapters: Mapping[str, Storage] | None,
    storage_browser_cursor_secret: bytes | str | None,
    runtime_settings_provider: Callable[[], dict[str, object] | None],
) -> ConfigurationServices:
    if configuration_service is None:
        return ConfigurationServices()

    objects = ConfigurationObjectService(
        configuration_service,
        metadata_provider_registry_factory=metadata_provider_registry_factory,
        storage_adapters=storage_adapters,
        storage_browser_cursor_secret=storage_browser_cursor_secret,
    )
    rules_workspace = RulesWorkspaceCommandService(objects)
    return ConfigurationServices(
        objects=objects,
        rules_workspace=rules_workspace,
        rules_analysis=RulesObjectAnalysisService(rules_workspace, objects),
        system_settings=SystemSettingsService(
            configuration_service, runtime_snapshot_provider=runtime_settings_provider
        ),
        automation_settings=AutomationSettingsService(
            configuration_service,
            resident_repository=repository,
            expected_schema_version=SCHEMA_VERSION,
        ),
        package_exchange=PackageExchangeService(
            configuration_service, repository, publisher=objects.publish_document
        ),
    )
