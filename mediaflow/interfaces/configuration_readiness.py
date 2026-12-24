"""Readiness projections for configuration status and deployment management."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.resident_services import ResidentServiceService
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.rules_routes import RULE_INVENTORY_FAMILIES


class ConfigurationReadiness:
    def __init__(
        self,
        configuration_service: ManagedConfigurationService | None,
        configuration_objects: ConfigurationObjectService | None,
        resident_services: ResidentServiceService | None,
    ) -> None:
        self._configuration_service = configuration_service
        self._configuration_objects = configuration_objects
        self._resident_services = resident_services

    def management(
        self, method: str, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        require_empty_query(environ, "management readiness")
        require_permission(principal, ApiPermission.READ)
        return json_response(
            start_response,
            200,
            self._management_readiness_document(principal),
        )

    def configuration_status(
        self,
        principal: ResolvedApiPrincipal,
    ) -> dict[str, object]:
        if self._configuration_service is None:
            return {
                "authority": None,
                "managementReady": False,
                "setupRequired": False,
                "runtimeConfigured": False,
                "runtimeReady": False,
                "workflowAvailable": False,
                "unavailableReason": "managed configuration service is unavailable",
                "canManageConfiguration": False,
                "canActivateConfiguration": False,
            }
        status = self._configuration_service.status_document()
        status["canManageConfiguration"] = (
            ApiPermission.MANAGE_CONFIGURATION in principal.permissions
        )
        status["canActivateConfiguration"] = (
            ApiPermission.ACTIVATE_CONFIGURATION in principal.permissions
        )
        status["commandReadiness"] = self._command_readiness_document(principal, status)
        status["ruleReadiness"] = self._rule_readiness_document()
        return status

    def _rule_readiness_document(
        self,
    ) -> dict[str, object]:
        """Bounded rule-family readiness derived from one exact Active read.

        Settings and the rules workspace must not disagree about what the runtime
        consumes. This projection therefore reuses the
        ``ConfigurationObjectService.active_rule_readiness`` projection — the
        same managed Active revision read, the same reference resolution and the
        same gap derivation, bound to the exact revision identity of that one
        in-memory read. A concurrent activation that lands between this
        projection's Active read and the status document's Active read therefore
        cannot masquerade as one consistent snapshot: the status document
        reports its own identity, the readiness reports the identity it actually
        derived, and the frontend treats a mismatch as "refresh required" while
        showing neither the stale counts nor the gaps as current.

        Nothing is cached, generated, written or resolved in the browser, and no
        secret, raw document or credential value crosses this boundary.
        """

        if self._configuration_objects is not None:
            try:
                return self._configuration_objects.active_rule_readiness()
            except Exception:
                pass
        empty_families = {family: 0 for family in RULE_INVENTORY_FAMILIES}
        return {
            "available": False,
            "reason": "unavailable",
            "active": None,
            "state": "UNAVAILABLE",
            "gaps": [],
            "counts": empty_families,
            "enabledCounts": dict(empty_families),
        }

    @staticmethod
    def _readiness_entry(
        *,
        ready: bool,
        condition: str,
        durable_state: str,
        next_action: str,
        recovery_destination: str,
        authorized: bool = True,
    ) -> dict[str, object]:
        return {
            "ready": ready,
            "condition": condition,
            "durableState": durable_state,
            "nextAction": next_action,
            "recoveryDestination": recovery_destination,
            "authorized": authorized,
            "sideEffects": "none",
        }

    def _command_readiness_document(
        self,
        principal: ResolvedApiPrincipal,
        status: dict[str, object] | None = None,
    ) -> dict[str, object]:
        """Bounded command facts for Settings and business-page recovery.

        This projection only reads the managed Active document and in-memory
        service availability. It never constructs a Storage/Provider, checks a
        Webhook, grants authority or starts work.
        """

        status = status or self._configuration_service.status_document()
        required_permissions = {
            "storageConfiguration": frozenset(
                {ApiPermission.MANAGE_CONFIGURATION, ApiPermission.ACTIVATE_CONFIGURATION}
            ),
            "libraryConfiguration": frozenset(
                {ApiPermission.MANAGE_CONFIGURATION, ApiPermission.ACTIVATE_CONFIGURATION}
            ),
            "storageAccess": frozenset({ApiPermission.READ}),
            "libraryBrowse": frozenset({ApiPermission.READ}),
            "directTransfer": frozenset({ApiPermission.EXECUTE_MANUAL_ORGANIZE}),
            "preview": frozenset({ApiPermission.MANAGE_MANUAL_ORGANIZE}),
            "organize": frozenset(
                {ApiPermission.MANAGE_MANUAL_ORGANIZE, ApiPermission.EXECUTE_MANUAL_ORGANIZE}
            ),
            "scheduling": frozenset({ApiPermission.GRANT_UNATTENDED_EXECUTION}),
            "notification": frozenset({ApiPermission.MANAGE_CONFIGURATION}),
        }

        def authorized_for(key: str) -> bool:
            return required_permissions[key].issubset(principal.permissions)

        def unavailable_for(key: str, destination: str, reason: str, next_action: str):
            authorized = authorized_for(key)
            return self._readiness_entry(
                ready=False,
                condition="unauthorized" if not authorized else reason,
                durable_state=(
                    "the connected API principal lacks the permission required for this scope"
                    if not authorized
                    else reason
                ),
                next_action=(
                    "contact an administrator for the required permission"
                    if not authorized
                    else next_action
                ),
                recovery_destination=destination,
                authorized=authorized,
            )

        active = status.get("active")
        if not isinstance(active, dict):
            reason = (
                "no_active_configuration" if status.get("setupRequired") else "active_unavailable"
            )
            next_action = (
                "create and activate the empty baseline in Settings"
                if reason == "no_active_configuration"
                else "repair the Active configuration, then refresh"
            )

            return {
                key: unavailable_for(key, "/configuration", reason, next_action)
                for key in (
                    "storageConfiguration",
                    "libraryConfiguration",
                    "storageAccess",
                    "libraryBrowse",
                    "directTransfer",
                    "preview",
                    "organize",
                    "scheduling",
                    "notification",
                )
            }
        try:
            revision = self._configuration_service.active()
            document = revision.document if revision is not None else None
        except Exception:
            document = None
        if not isinstance(document, dict):
            return {
                key: unavailable_for(
                    key,
                    "/configuration",
                    "active_unavailable",
                    "repair the Active configuration, then refresh",
                )
                for key in (
                    "storageConfiguration",
                    "libraryConfiguration",
                    "storageAccess",
                    "libraryBrowse",
                    "directTransfer",
                    "preview",
                    "organize",
                    "scheduling",
                    "notification",
                )
            }

        storages = [item for item in document.get("storages", []) if isinstance(item, dict)]
        storage_present = bool(storages)
        enabled_storages = {
            item.get("id") for item in storages if item.get("enabled", True) is not False
        }
        resources = [
            item for item in document.get("resourceLibraries", []) if isinstance(item, dict)
        ]
        media = [item for item in document.get("mediaLibraries", []) if isinstance(item, dict)]
        resource_present = bool(resources)
        media_present = bool(media)
        enabled_resources = [
            item
            for item in resources
            if item.get("enabled", True) is not False and item.get("storageId") in enabled_storages
        ]
        enabled_media = [
            item
            for item in media
            if item.get("enabled", True) is not False and item.get("storageId") in enabled_storages
        ]
        processing = all(
            document.get(key)
            for key in (
                "recognitionConfigurations",
                "metadataPolicies",
                "namingPolicies",
                "classificationPolicies",
                "organizePolicies",
            )
        )
        manage = ApiPermission.MANAGE_CONFIGURATION in principal.permissions
        activate = ApiPermission.ACTIVATE_CONFIGURATION in principal.permissions
        preview = ApiPermission.MANAGE_MANUAL_ORGANIZE in principal.permissions
        execute = ApiPermission.EXECUTE_MANUAL_ORGANIZE in principal.permissions

        def permission(allowed: bool, destination: str, label: str):
            if not allowed:
                return self._readiness_entry(
                    ready=False,
                    condition="unauthorized",
                    durable_state=f"{label} permission denied",
                    next_action="contact an administrator for the required permission",
                    recovery_destination=destination,
                    authorized=False,
                )
            return None

        storage_permission = permission(manage and activate, "/storage", "storage configuration")
        library_permission = permission(
            manage and activate, "/resourcelib/files", "library configuration"
        )
        storage_config = storage_permission or self._readiness_entry(
            ready=True,
            condition="ready",
            durable_state="storage configuration is available",
            next_action="add or edit a Storage",
            recovery_destination="/storage",
        )
        library_config = library_permission or self._readiness_entry(
            ready=bool(enabled_storages),
            condition=(
                "ready" if enabled_storages else "disabled" if storage_present else "missing"
            ),
            durable_state="enabled Storage is available"
            if enabled_storages
            else "no enabled Storage",
            next_action="enable a Storage" if storage_present else "add a Storage",
            recovery_destination="/storage",
        )
        storage_access = self._readiness_entry(
            ready=bool(enabled_storages) and authorized_for("storageAccess"),
            condition=(
                "unauthorized"
                if not authorized_for("storageAccess")
                else "admission_ready"
                if enabled_storages
                else "disabled"
                if storage_present
                else "missing"
            ),
            durable_state=(
                "Storage access permission denied"
                if not authorized_for("storageAccess")
                else "enabled Storage is configured; live access is verified by the command"
                if enabled_storages
                else "Storage definitions are disabled"
                if storage_present
                else "no Storage definitions"
            ),
            next_action=(
                "contact an administrator for the required permission"
                if not authorized_for("storageAccess")
                else "enable a Storage"
                if storage_present
                else "add a Storage"
            ),
            recovery_destination="/storage",
            authorized=authorized_for("storageAccess"),
        )
        browse = self._readiness_entry(
            ready=bool(enabled_resources or enabled_media) and authorized_for("libraryBrowse"),
            condition=(
                "unauthorized"
                if not authorized_for("libraryBrowse")
                else "admission_ready"
                if (enabled_resources or enabled_media)
                else "disabled"
                if (resource_present or media_present)
                else "missing"
            ),
            durable_state=(
                "library browse permission denied"
                if not authorized_for("libraryBrowse")
                else "browseable library configured"
                if (enabled_resources or enabled_media)
                else "no enabled library"
            ),
            next_action=(
                "contact an administrator for the required permission"
                if not authorized_for("libraryBrowse")
                else "add a ResourceLibrary or MediaLibrary"
            ),
            recovery_destination="/resourcelib/files",
            authorized=authorized_for("libraryBrowse"),
        )
        transfer = self._readiness_entry(
            ready=bool(enabled_resources or enabled_media) and authorized_for("directTransfer"),
            condition=(
                "unauthorized"
                if not authorized_for("directTransfer")
                else "admission_ready"
                if (enabled_resources or enabled_media)
                else "disabled"
                if (resource_present or media_present)
                else "missing"
            ),
            durable_state=(
                "direct transfer permission denied"
                if not authorized_for("directTransfer")
                else "direct transfer scope available"
                if (enabled_resources or enabled_media)
                else "no transfer scope"
            ),
            next_action=(
                "contact an administrator for the required permission"
                if not authorized_for("directTransfer")
                else "add an enabled library"
            ),
            recovery_destination="/resourcelib/files",
            authorized=authorized_for("directTransfer"),
        )
        organize_permission = permission(preview and execute, "/resourcelib/files", "Organize")
        organize = organize_permission or self._readiness_entry(
            ready=bool(enabled_resources and enabled_media and processing),
            condition="ready" if enabled_resources and enabled_media and processing else "missing",
            durable_state="organize chain and source/destination are available"
            if enabled_resources and enabled_media and processing
            else "source, destination or processing chain is not configured",
            next_action="configure the missing source, destination and processing policies",
            recovery_destination="/configuration",
        )
        notifications = (
            document.get("notifications", {}).get("webhooks", [])
            if isinstance(document.get("notifications"), dict)
            else []
        )
        raw_definitions = (
            document.get("automationTaskDefinitions", [])
            if isinstance(document.get("automationTaskDefinitions"), list)
            else []
        )
        definitions_present = bool(raw_definitions)
        enabled_definitions = [
            item
            for item in raw_definitions
            if isinstance(item, dict) and item.get("enabled", False)
        ]
        notification_present = bool(notifications)
        notifications = [
            item for item in notifications if isinstance(item, dict) and item.get("enabled", True)
        ]
        scheduling = self._readiness_entry(
            ready=bool(enabled_definitions) and authorized_for("scheduling"),
            condition=(
                "unauthorized"
                if not authorized_for("scheduling")
                else "ready"
                if enabled_definitions
                else "disabled"
                if definitions_present
                else "missing"
            ),
            durable_state=(
                "scheduling permission denied"
                if not authorized_for("scheduling")
                else "enabled Automation Task Definitions are available"
                if enabled_definitions
                else "no enabled Automation Task Definition"
            ),
            next_action=(
                "contact an administrator for the required permission"
                if not authorized_for("scheduling")
                else "enable an Automation Task Definition"
                if definitions_present
                else "create an Automation Task Definition"
            ),
            recovery_destination="/operations/automation",
            authorized=authorized_for("scheduling"),
        )
        notification = self._readiness_entry(
            ready=bool(notifications) and authorized_for("notification"),
            condition=(
                "unauthorized"
                if not authorized_for("notification")
                else "ready"
                if notifications
                else "disabled"
                if notification_present
                else "missing"
            ),
            durable_state=(
                "notification configuration permission denied"
                if not authorized_for("notification")
                else "webhook targets are configured"
                if notifications
                else "no webhook targets"
            ),
            next_action=(
                "contact an administrator for the required permission"
                if not authorized_for("notification")
                else "enable a Webhook target"
                if notification_present
                else "add an enabled Webhook target"
            ),
            recovery_destination="/operations/notifications",
            authorized=authorized_for("notification"),
        )
        return {
            "storageConfiguration": storage_config,
            "libraryConfiguration": library_config,
            "storageAccess": storage_access,
            "libraryBrowse": browse,
            "directTransfer": transfer,
            "organize": organize,
            "scheduling": scheduling,
            "notification": notification,
        }

    def _management_readiness_document(
        self,
        principal: ResolvedApiPrincipal,
    ) -> dict[str, object]:
        status = self.configuration_status(principal)
        return {
            "processAlive": True,
            "managementReady": status.get("managementReady", False),
            "setupRequired": status.get("setupRequired", False),
            "runtimeConfigured": status.get("runtimeConfigured", False),
            "runtimeReady": status.get("runtimeReady", False),
            "workflowAvailable": status.get("workflowAvailable", False),
            "businessState": status.get("businessState"),
            "capabilities": status.get("capabilities", {}),
            "emptyActive": status.get("emptyActive", False),
            "authority": status.get("authority"),
            "active": status.get("active"),
            "lastKnownActive": status.get("lastKnownActive"),
            "managedActivation": status.get("managedActivation", False),
            "recoveryRequired": status.get("recoveryRequired", False),
            "health": status.get("health"),
            "unavailableReason": status.get("unavailableReason"),
            "nextAction": status.get("nextAction"),
            "canManageConfiguration": status.get("canManageConfiguration", False),
            "canActivateConfiguration": status.get("canActivateConfiguration", False),
            "commandReadiness": status.get("commandReadiness", {}),
            # Infrastructure and work readiness are deliberately separate.  A
            # correctly-waiting resident service is infrastructure-ready but has
            # no work, and a fully configured deployment whose Scheduler is
            # down is not infrastructure-ready even though its configuration is
            # valid.  Conflating the two is what made the previous surfaces lie.
            "infrastructure": self._infrastructure_readiness_document(),
        }

    def _infrastructure_readiness_document(self) -> dict[str, object]:
        """Bounded, read-only resident-service presence for this deployment.

        This is deliberately side-effect free: it reads the shared runtime
        database only.  It never loads an Active configuration, opens a Storage
        or Provider, sends a Webhook, admits work or migrates schema, so it is
        safe to call during a configuration outage — which is exactly when an
        operator most needs to know whether the rest of the deployment is
        healthy.
        """

        service = self._resident_services
        if service is None:
            return {
                "available": False,
                "durableState": "resident service presence is unavailable in this deployment",
                "nextAction": "start the API with the configured durable database",
                "infrastructureReady": False,
                "sideEffects": "none",
            }
        try:
            projection = service.deployment_readiness()
        except Exception as error:
            # A shared-database fault during a read must stay a bounded reason,
            # not an exception, because this document is itself the recovery
            # surface.
            return {
                "available": False,
                "durableState": (
                    f"resident service presence could not be read ({type(error).__name__})"
                ),
                "nextAction": "restore database access, then refresh this status",
                "infrastructureReady": False,
                "sideEffects": "none",
            }
        return {
            "available": True,
            "infrastructureReady": bool(projection.get("infrastructureReady")),
            "asOf": projection.get("asOf"),
            "sideEffects": "none",
            "services": projection.get("services", {}),
        }
