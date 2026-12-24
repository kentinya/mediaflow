"""Dispatch Automation HTTP requests and manage the configuration-oriented definition forms."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.domain.configuration_management import (
    ConfigurationObjectKind,
    ManagedConfigurationRevision,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_permission,
)
from mediaflow.interfaces.automation_commands import AutomationCommandRoutes
from mediaflow.interfaces.automation_read_routes import AutomationReadRoutes
from mediaflow.interfaces.automation_run_once_routes import AutomationRunOnceRoutes
from mediaflow.interfaces.automation_settings_routes import AutomationSettingsRoutes


class AutomationRoutes:
    def __init__(
        self,
        *,
        configuration_objects: ConfigurationObjectService | None,
        refresh_binding: Callable[[], object],
        reads: AutomationReadRoutes,
        commands: AutomationCommandRoutes,
        run_once: AutomationRunOnceRoutes,
        settings: AutomationSettingsRoutes,
    ) -> None:
        self._configuration_objects = configuration_objects
        self._refresh_binding = refresh_binding
        self._reads = reads
        self._commands = commands
        self._run_once = run_once
        self._settings = settings

    def operations(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes] | None:
        path = parts[3:]
        if path[:1] == ["run-once"]:
            if method == "GET":
                if len(path) == 1:
                    return self._run_once.list_runs(environ, start_response, principal)
                if len(path) == 2:
                    return self._run_once.run_once_detail(
                        path[1], None, method, environ, start_response, principal
                    )
            if method == "POST" and len(path) == 3 and path[2] in {"cancel", "finalize"}:
                return self._run_once.run_once_detail(
                    path[1], path[2], method, environ, start_response, principal
                )
        if (
            len(path) == 3
            and path[0] == "task-definitions"
            and path[2] == "run-once"
            and method in {"GET", "POST"}
        ):
            return self._run_once.run_once(path[1], method, environ, start_response, principal)
        if method in {"GET", "POST", "PUT", "DELETE"}:
            if path[:1] in (["task-definitions"], ["metrics"], ["records"]):
                return self._reads.operations(parts, method, environ, start_response, principal)
            if path[:1] == ["definitions"]:
                return self._commands.definitions(parts, method, environ, start_response, principal)
        if path == ["settings"] and method in {"GET", "PUT"}:
            return self._settings.dispatch(method, environ, start_response, principal)
        return None

    def managed_definitions(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes] | None:
        path = parts[3:]
        if method == "GET" and (len(path) <= 1 or (len(path) == 2 and path[1] == "occurrences")):
            return self._reads.managed_definitions(parts, environ, start_response, principal)
        if method == "POST" and not path:
            return self._save_definition(environ, start_response, principal, None)
        if method == "PUT" and len(path) == 1:
            return self._save_definition(environ, start_response, principal, path[0])
        if method == "POST" and len(path) == 2 and path[1] in {"copy", "enable", "disable"}:
            return self._change_definition_lifecycle(
                environ, start_response, principal, path[0], path[1]
            )
        return None

    def _save_definition(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        definition_id: str | None,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return _configuration_unavailable(start_response)
        document = read_json_object(environ)
        if set(document).difference({"revisionId", "expectedVersion", "object", "definition"}):
            action = "create" if definition_id is None else "update"
            raise ValueError(f"Automation Task Definition {action} fields are invalid")
        revision_id, expected = _definition_revision(document)
        if "object" in document and "definition" in document:
            raise ValueError("Automation Task Definition may specify only object")
        value = document.get("object", document.get("definition"))
        if not isinstance(value, dict):
            raise ValueError("Automation Task Definition must be an object")
        revision = self._configuration_objects.publish_object(
            ConfigurationObjectKind.SCHEDULE,
            object_id=definition_id,
            value=value,
            expected_version=expected,
            actor=principal.principal_id,
            action="save",
            source_revision_id=revision_id,
        )
        self._refresh_binding()
        return _definition_response(start_response, revision, definition_id)

    def _change_definition_lifecycle(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        definition_id: str,
        action: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return _configuration_unavailable(start_response)
        document = read_json_object(environ)
        revision_id, expected = _definition_revision(document)
        copy_fields = {}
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
            copy_fields = {"new_object_id": new_id, "new_name": new_name}
        elif set(document) != {"revisionId", "expectedVersion"}:
            raise ValueError(
                "Automation Task Definition enable/disable requires revisionId and expectedVersion"
            )
        revision = self._configuration_objects.publish_object(
            ConfigurationObjectKind.SCHEDULE,
            object_id=definition_id,
            value=None,
            expected_version=expected,
            actor=principal.principal_id,
            action=action,
            source_revision_id=revision_id,
            **copy_fields,
        )
        return _definition_response(
            start_response, revision, None if action == "copy" else definition_id
        )


def _configuration_unavailable(start_response: Callable) -> list[bytes]:
    return error_response(
        start_response, 503, "service_unavailable", "managed configuration service is unavailable"
    )


def _definition_revision(document: dict) -> tuple[str, int]:
    revision_id = document.get("revisionId")
    expected = document.get("expectedVersion")
    if not isinstance(revision_id, str) or not revision_id:
        raise ValueError("Automation Task Definition revisionId is required")
    if isinstance(expected, bool) or not isinstance(expected, int):
        raise ValueError("configuration expectedVersion must be an integer")
    return revision_id, expected


def _definition_response(
    start_response: Callable,
    revision: ManagedConfigurationRevision,
    definition_id: str | None,
) -> list[bytes]:
    definitions = revision.document.get("automationTaskDefinitions", [])
    if definition_id is None:
        definition = definitions[-1] if definitions else None
    else:
        definition = next((item for item in definitions if item.get("id") == definition_id), None)
    response = revision.summary()
    response["configurationRevisionId"] = revision.revision_id
    response["automationTaskDefinition"] = definition
    return json_response(start_response, 200, response)
