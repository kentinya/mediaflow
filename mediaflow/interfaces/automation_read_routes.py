"""Read Automation inventory, statistics and definition history over HTTP."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from urllib.parse import parse_qs

from mediaflow.application.automation_definition_occurrence import (
    AutomationDefinitionOccurrenceService,
)
from mediaflow.application.automation_run_once import AutomationRunOnceService
from mediaflow.application.automation_workspace_commands import AutomationWorkspaceCommandService
from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.automation import AutomationTaskDefinition
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.automation_inventory import (
    AutomationInventory,
    automation_definition_document,
    automation_occurrence_document,
)
from mediaflow.interfaces.automation_records import AutomationRecords
from mediaflow.interfaces.operator_documents import active_configuration_document
from mediaflow.interfaces.pagination import (
    CursorDirection,
    DecodedCursor,
    decode_directional_cursor,
    list_page,
    page_cursor,
    page_window,
    parse_bounded_limit,
)

_OCCURRENCE_CURSOR = "automation_definition_occurrences"


def _occurrence_query(environ: dict, definition_id: str) -> tuple[int, DecodedCursor | None]:
    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    if set(values).difference({"limit", "cursor"}) or any(
        len(value) != 1 for value in values.values()
    ):
        raise ValueError("automation occurrence query accepts limit and cursor once")
    limit = parse_bounded_limit(values.get("limit", ["100"])[0], "automation occurrence")
    raw_cursor = values.get("cursor")
    cursor = (
        decode_directional_cursor(raw_cursor[0], _OCCURRENCE_CURSOR, expected_scope=definition_id)
        if raw_cursor
        else None
    )
    return limit, cursor


class AutomationReadRoutes:
    """Serve the operator and management Automation read surfaces."""

    def __init__(
        self,
        *,
        repository,
        managed: ManagedConfigurationService | None,
        configuration_objects: ConfigurationObjectService | None,
        occurrences: AutomationDefinitionOccurrenceService,
        workspace: AutomationWorkspaceCommandService | None,
        run_once: AutomationRunOnceService | None,
        now: Callable[[], datetime],
        timezone_name: Callable[[], str],
    ) -> None:
        self._repository = repository
        self._managed = managed
        self._objects = configuration_objects
        self._occurrences = occurrences
        self._workspace = workspace
        self._run_once = run_once
        self._now = now
        self._timezone_name = timezone_name

    def operations(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        """Dispatch the bounded V2 Automation operator projections.

        The read documents are the exact, digest-free evidence the Web journey
        consumes. The raw managed-configuration and automation documents stay
        on the existing /api/automation and /api/configuration surfaces.
        """

        if len(parts) == 6 and parts[5] in {"draft", "activate-draft"}:
            return error_response(start_response, 404, "not_found", "route was not found")
        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        require_permission(principal, ApiPermission.READ)
        if parts in (
            ["api", "operations", "automation", "metrics"],
            ["api", "operations", "automation", "records"],
        ):
            # Metrics and execution history remain readable without a managed
            # configuration service, including history of removed definitions.
            if parts[3] == "metrics":
                require_empty_query(environ, "automation metrics")
                return json_response(start_response, 200, self._metrics_document())
            document = AutomationRecords(self._repository).page(
                str(environ.get("QUERY_STRING", "")), principal.principal_id
            )
            if document is None:
                return error_response(
                    start_response,
                    503,
                    "service_unavailable",
                    "Automation execution records are unavailable for this runtime",
                )
            return json_response(start_response, 200, document)
        if self._managed is None or self._objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        if len(parts) == 4:
            inventory = AutomationInventory(
                self._managed,
                self._objects,
                self._occurrences,
                self._repository,
            )
            document = inventory.page(
                str(environ.get("QUERY_STRING", "")), principal, self._metrics_document
            )
            return json_response(start_response, 200, document)
        if len(parts) == 5:
            require_empty_query(environ, "operations automation definition")
            return self._operator_detail(parts[4], start_response, principal)
        if len(parts) == 6 and parts[5] == "occurrences":
            return self._operator_occurrences(parts[4], environ, start_response)
        return error_response(start_response, 404, "not_found", "route was not found")

    def managed_definitions(
        self,
        parts: list[str],
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._managed is None or self._objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        if len(parts) == 3:
            return self._managed_list(environ, start_response)
        if len(parts) == 4:
            return self._managed_detail(parts[3], environ, start_response)
        return self._managed_occurrences(parts[3], environ, start_response)

    def _managed_list(self, environ: dict, start_response: Callable):
        active = self._revision(environ)
        if active is None:
            return json_response(
                start_response,
                200,
                {"configuration": None, "items": [], "total": 0, "truncated": False},
            )
        detail = self._objects.revision_detail(active.revision_id)
        all_items = detail["objects"].get("automationTaskDefinitions", [])
        items = self._occurrences.project_definitions(
            all_items[:100],
            configuration=active.summary(),
        )
        return json_response(
            start_response,
            200,
            {
                "configuration": active.summary(),
                "items": items,
                "total": len(all_items),
                "truncated": len(all_items) > len(items),
            },
        )

    def _managed_detail(self, definition_id: str, environ: dict, start_response: Callable):
        active = self._revision(environ)
        if active is None:
            raise LookupError(f"automationTaskDefinitions {definition_id!r} was not found")
        detail = self._objects.revision_detail(active.revision_id)
        item = next(
            (
                candidate
                for candidate in detail["objects"].get("automationTaskDefinitions", [])
                if candidate.get("id") == definition_id
            ),
            None,
        )
        historical = False
        if item is None:
            projection = self._historical_definition(definition_id)
            if projection is None:
                raise LookupError(f"automationTaskDefinitions {definition_id!r} was not found")
            item = projection.get("definition")
            historical = True
        item = self._occurrences.project_definition(
            item,
            configuration=active.summary(),
        )
        if historical:
            item["definitionState"] = "historical"
            item["historicalState"] = "removed"
        return json_response(
            start_response,
            200,
            {"configuration": active.summary(), "definition": item},
        )

    def _managed_occurrences(self, definition_id: str, environ: dict, start_response: Callable):
        active = self._managed.active()
        if active is None:
            raise LookupError(f"automationTaskDefinitions {definition_id!r} was not found")
        detail = self._objects.revision_detail(active.revision_id)
        definition = next(
            (
                candidate
                for candidate in detail["objects"].get("automationTaskDefinitions", [])
                if candidate.get("id") == definition_id
            ),
            None,
        )
        if definition is None and self._historical_definition(definition_id) is None:
            raise LookupError(f"automationTaskDefinitions {definition_id!r} was not found")
        limit, page, has_previous, has_next = self._occurrence_page(environ, definition_id)
        return json_response(
            start_response,
            200,
            {
                "definitionId": definition_id,
                "historicalState": "removed" if definition is None else None,
                "configuration": active.summary(),
                "items": self._occurrences.project_occurrences(page),
                "limit": limit,
                "truncated": has_next,
                "previous_cursor": page_cursor(
                    _OCCURRENCE_CURSOR,
                    page,
                    has_previous,
                    CursorDirection.PREVIOUS,
                    scope=definition_id,
                ),
                "next_cursor": page_cursor(
                    _OCCURRENCE_CURSOR,
                    page,
                    has_next,
                    CursorDirection.NEXT,
                    scope=definition_id,
                ),
            },
        )

    def _revision(self, environ: dict):
        """Resolve one explicit managed revision for Automation inspection."""

        if self._managed is None:
            return None
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"revisionId"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError("Automation Task Definition query accepts one revisionId")
        revision_id = values.get("revisionId", [None])[0]
        if revision_id:
            return self._managed.require(revision_id)
        # Without an explicit revision selector this surface is the runtime
        # Automation view, so only the immutable Active snapshot may be
        # presented. A latest Draft/Validated revision is not an Active
        # authority and must not be labelled or consumed as one.
        return self._managed.active()

    def _definition_resolution(self, definition_id: str, start_response: Callable):
        """Resolve a definition from the Active revision, then durable history.

        Returns ``(active, raw, historical)`` or the bounded 503 response when
        the configuration read fails. Missing definitions raise ``LookupError``.
        """

        if self._managed is None or self._objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        try:
            active = self._managed.active()
            raw = None
            detail = None
            if active is not None:
                detail = self._objects.revision_detail(active.revision_id)
                raw = next(
                    (
                        candidate
                        for candidate in detail["objects"].get("automationTaskDefinitions", [])
                        if isinstance(candidate, dict) and candidate.get("id") == definition_id
                    ),
                    None,
                )
        except Exception:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        if raw is not None:
            resources = detail["objects"].get("resourceLibraries")
            AutomationTaskDefinition.from_document(
                raw,
                **({"resource_libraries": resources} if resources is not None else {}),
            )
            return active, raw, False
        projection = self._historical_definition(definition_id)
        raw = projection.get("definition") if projection is not None else None
        if raw is None:
            raise LookupError(f"automationTaskDefinitions {definition_id!r} was not found")
        return active, raw, True

    def _historical_definition(self, definition_id: str):
        """Read published history, pinned by the latest retained occurrence when available."""

        if self._workspace is None:
            return None
        return self._workspace.historical_definition(
            definition_id,
            occurrence=self._occurrences.latest(definition_id),
        )

    def _metrics_document(self) -> dict[str, object]:
        timezone_name = self._timezone_name()
        return AutomationRecords(self._repository).metrics(
            now=self._now(), timezone_name=timezone_name
        )

    def _operator_detail(
        self, definition_id: str, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        resolution = self._definition_resolution(definition_id, start_response)
        if not isinstance(resolution, tuple):
            return resolution
        active, raw, historical = resolution
        projected = self._occurrences.project_definition(
            raw,
            configuration=active.summary(),
        )
        operator = automation_definition_document(
            projected,
            principal=principal,
            active=active,
            in_active=not historical,
            historical=historical,
        )
        return json_response(
            start_response,
            200,
            {
                "definition": operator,
                "activeConfiguration": active_configuration_document(active),
            },
        )

    def _operator_occurrences(
        self,
        definition_id: str,
        environ: dict,
        start_response: Callable,
    ) -> list[bytes]:
        resolution = self._definition_resolution(definition_id, start_response)
        if not isinstance(resolution, tuple):
            return resolution
        active, _raw, historical = resolution
        limit, page, has_previous, has_next = self._occurrence_page(environ, definition_id)
        items = [
            automation_occurrence_document(item)
            for item in self._occurrences.project_occurrences(page)
        ]
        # Definition-bound Run once admissions are durable *manual* runs of this
        # same definition.  They are published in the same history next to the
        # scheduled occurrences, distinguished by their explicit trigger, and
        # they are never counted as scheduled occurrences.
        manual_runs = self._run_once_history(definition_id)
        return json_response(
            start_response,
            200,
            {
                "definitionId": definition_id,
                "historicalState": "removed" if historical else None,
                "activeConfiguration": active_configuration_document(active),
                "items": items,
                "manualRuns": manual_runs,
                "limit": limit,
                "truncated": has_next,
                "previous_cursor": page_cursor(
                    _OCCURRENCE_CURSOR,
                    page,
                    has_previous,
                    CursorDirection.PREVIOUS,
                    scope=definition_id,
                ),
                "next_cursor": page_cursor(
                    _OCCURRENCE_CURSOR,
                    page,
                    has_next,
                    CursorDirection.NEXT,
                    scope=definition_id,
                ),
            },
        )

    def _occurrence_page(self, environ: dict, definition_id: str):
        limit, cursor = _occurrence_query(environ, definition_id)
        values = list_page(
            lambda **kwargs: self._occurrences.list(definition_id, **kwargs),
            limit,
            cursor,
        )
        page, has_previous, has_next = page_window(values, limit, cursor)
        return limit, page, has_previous, has_next

    def _run_once_history(self, definition_id: str) -> list[dict[str, object]]:
        """Bounded durable manual Run once entries for one definition's history.

        Each entry is the *actual* admitted manual run, read from its durable
        definition origin.  It is distinguished from a scheduled occurrence by
        its explicit ``manual`` trigger and it never claims a schedule
        occurrence, so the definition's history counts each run once.
        """

        service = self._run_once
        reader = getattr(self._repository, "list_definition_run_once_discoveries", None)
        if service is None or not callable(reader):
            return []
        try:
            values = reader(definition_id, limit=50)
        except Exception:
            return []
        task_reader = getattr(service, "list_task_executions", None)
        if callable(task_reader):
            values = (*task_reader(definition_id, limit=50), *values)
        items = []
        for value in values:
            document = service.document(value)
            items.append(
                {
                    "runId": document["discoveryId"],
                    "status": document["status"],
                    "taskId": document.get("taskId"),
                    "kind": document.get("executionKind", "analysis"),
                }
            )
        return items[:50]
