"""Automation definition inventory, pagination and operator documents."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from urllib.parse import parse_qs

from mediaflow.application.automation_workspace_commands import (
    AUTOMATION_DEFINITION_CAP,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.operations_runs import (
    RUN_DEFINITION_FILTER,
)
from mediaflow.interfaces.operator_documents import (
    active_configuration_document,
    permission_unavailable_reason,
)
from mediaflow.interfaces.pagination import (
    CursorDirection,
    decode_directional_cursor,
    encode_cursor,
    parse_bounded_limit,
)


class AutomationInventoryCursorStale(ValueError):
    """A definition page cursor whose exact boundary left the submitted population.

    This is a *recoverable* read condition: the inventory changed under a
    bounded page, so the operator gets an explicit stale-page read with a
    refresh action instead of a silently different page or a generic rejection.
    """


_AUTOMATION_OPERATOR_DENIED_KEYS = frozenset(
    {
        "plan",
        "planFingerprint",
        "sourceFingerprint",
        "storageFingerprint",
        "definitionFingerprint",
        "definitionCurrentFingerprint",
        "configurationRevisionDigest",
        "configurationSnapshotDigest",
        "digest",
    }
)


def _resource_library_options(objects: object) -> list[dict]:
    """Bounded ResourceLibrary options for the definition form."""

    values = objects.get("resourceLibraries") if isinstance(objects, dict) else None
    options: list[dict] = []
    for value in values or []:
        if not isinstance(value, dict) or not isinstance(value.get("id"), str):
            continue
        options.append(
            {
                "id": value["id"],
                "name": value.get("name") if isinstance(value.get("name"), str) else None,
                "enabled": value.get("enabled") is True,
            }
        )
    return options[:100]


def _strip_operator_evidence(value: object, *, drop_definition_version: bool = False) -> object:
    """Rebuild operator evidence without digests, fingerprints or raw plans.

    The V2 Automation journey consumes bounded operator projections. The
    revision digests, definition fingerprints, source fingerprints and
    organize plans that the managed-configuration and automation services
    publish are server-side binding evidence; they stay on the existing
    surfaces and never enter these documents.
    """

    if isinstance(value, dict):
        return {
            key: _strip_operator_evidence(item, drop_definition_version=drop_definition_version)
            for key, item in value.items()
            if key not in _AUTOMATION_OPERATOR_DENIED_KEYS
            and not (drop_definition_version and key == "definitionVersion")
        }
    if isinstance(value, list):
        return [
            _strip_operator_evidence(item, drop_definition_version=drop_definition_version)
            for item in value
        ]
    return value


def _definition_actions(
    definition_id: str,
    principal: ResolvedApiPrincipal,
    *,
    in_active: bool = True,
) -> dict:
    """Backend-authoritative action metadata for one Active definition.

    Every advertised command consumes the current published definition
    directly; retained history is read-only and is never substituted for a
    definition that can still be copied or run.
    """

    permissions = principal.permissions
    manage = ApiPermission.MANAGE_CONFIGURATION in permissions
    run_once_reason = permission_unavailable_reason(
        ApiPermission.EXECUTE_MANUAL_ORGANIZE in permissions,
        ApiPermission.EXECUTE_MANUAL_ORGANIZE,
        "the connected API principal cannot execute an organizing Run once",
    )
    not_active_reason = (
        "this definition was removed; retained history is read-only and cannot be run"
    )
    return {
        "detail": {
            "available": True,
            "reason": None,
            "method": "GET",
            "path": (f"/api/operations/automation/task-definitions/{definition_id}"),
            "sideEffects": "none",
            "durableOutcome": None,
            "nextAction": ("inspect the durable definition, schedule and occurrence state"),
        },
        "occurrences": {
            "available": True,
            "reason": None,
            "method": "GET",
            "path": (f"/api/operations/automation/task-definitions/{definition_id}/occurrences"),
            "sideEffects": "none",
            "durableOutcome": None,
            "nextAction": "inspect the bounded occurrence history and its linked work",
        },
        "runOnce": {
            # Definition-bound Run once.  The backend derives the manifest
            # from the published definition's own ResourceLibrary/sub-scope,
            # so no file picker is involved.  A *disabled* published schedule
            # is explicitly runnable once; retained history is not.
            "available": run_once_reason is None and in_active,
            "reason": run_once_reason if in_active else not_active_reason,
            "method": "POST",
            "path": f"/api/operations/automation/task-definitions/{definition_id}/run-once",
            "sideEffects": "none",
            "durableOutcome": (
                "a durable organizing task for the saved scope is admitted and executed "
                "through the existing Worker after complete scope and plan checks"
            ),
            "nextAction": (
                "start Run once and inspect progress, independent results and "
                "recovery in its linked task"
            ),
        },
        "copy": {
            "available": manage and in_active,
            "reason": (
                permission_unavailable_reason(
                    manage,
                    ApiPermission.MANAGE_CONFIGURATION,
                    "the connected API principal cannot copy Automation Task Definitions",
                )
                if not manage
                else (
                    None
                    if in_active
                    else "this definition was removed; retained history is read-only"
                )
            ),
            "method": "POST",
            "path": f"/api/automation/task-definitions/{definition_id}/copy",
            "sideEffects": "none",
            "durableOutcome": (
                "the copied definition is validated and published as the new Active"
            ),
            "nextAction": "open the copied definition, then apply any wanted change",
        },
    }


def _operator_execution_state(operator, *, historical):
    state = (
        "historical" if historical else "enabled" if operator.get("enabled") is True else "disabled"
    )
    operator["executionReadiness"] = {
        "state": state,
        "explanation": {
            "enabled": "The saved schedule is enabled. Each run still checks current "
            "execution permission, source availability and its actual plans before effects.",
            "disabled": "The saved schedule is disabled; it emits no new scheduled work.",
            "historical": "This definition was removed; retained history is read-only.",
            "unavailable": "The saved definition cannot currently be consumed safely.",
        }[state],
        "nextAction": (
            "inspect retained results; removed work is never restarted by reading history"
            if historical
            else "review the saved scope and limits in the checked definition editor"
        ),
    }
    return operator


def automation_definition_document(
    document: dict,
    *,
    principal: ResolvedApiPrincipal,
    active=None,
    in_active: bool = True,
    historical: bool = False,
) -> dict:
    """Bounded, digest-free V2 operator projection for one definition."""

    definition_id = str(document.get("id", ""))
    operator = _strip_operator_evidence(document)
    if historical:
        # A removed definition is retained history: truthful labelling,
        # never Active state, never revived authority.
        operator["definitionState"] = "historical"
        operator["historicalState"] = "removed"
        operator["activeConfiguration"] = active_configuration_document(active)
        operator["actions"] = _definition_actions(
            definition_id,
            principal,
            in_active=False,
        )
        return _operator_execution_state(operator, historical=True)
    operator["definitionState"] = "active"
    operator["activeConfiguration"] = active_configuration_document(active)
    operator["actions"] = _definition_actions(
        definition_id,
        principal,
        in_active=in_active,
    )
    return _operator_execution_state(operator, historical=False)


def automation_occurrence_document(document: dict) -> dict:
    """Bounded occurrence projection with exact linked-work transports."""

    operator = _strip_operator_evidence(document)
    actions: dict[str, object] = {}
    task_id = operator.get("taskId")
    if isinstance(task_id, str) and task_id:
        actions["task"] = {
            "available": True,
            "reason": None,
            "method": "GET",
            "path": f"/api/operations/tasks/{task_id}",
            "sideEffects": "none",
            "durableOutcome": None,
            "nextAction": None,
        }
    operator["actions"] = actions
    return operator


class AutomationInventory:
    """Read Active definition inventory, including its bounded operator actions."""

    def __init__(self, configuration_service, configuration_objects, occurrences, repository):
        self._configuration_service = configuration_service
        self._configuration_objects = configuration_objects
        self._automation_occurrences = occurrences
        self._repository = repository

    _AUTOMATION_DEFINITIONS_QUERY_FIELDS = frozenset(
        {
            "limit",
            "cursor",
            "q",
            "enabled",
            "library",
            "sort",
            "direction",
        }
    )

    _AUTOMATION_DEFINITION_SORTS = frozenset(
        {"id", "name", "enabled", "nextRun", "latest", "limit", "published"}
    )

    _AUTOMATION_INVENTORY_CAP = AUTOMATION_DEFINITION_CAP

    # Definition IDs are the cursor boundary. The epoch fills the shared cursor time field.
    _AUTOMATION_INVENTORY_CURSOR_EPOCH = datetime(2026, 1, 1, tzinfo=UTC)

    @classmethod
    def _read_query(cls, query_string: str, principal_id: str) -> dict[str, object]:
        """Submitted Automation inventory filters plus their principal-bound cursor.

        The inventory is a bounded, server-side query over **every** authorized
        Active definition: search, enablement/source filters, a stable total
        ordering and a page cursor that is bound to the exact filter state and
        reading principal.  A cursor minted for one filter state or principal is
        therefore refused instead of silently returning a different population.
        """

        values = parse_qs(query_string, keep_blank_values=True)
        if set(values).difference(cls._AUTOMATION_DEFINITIONS_QUERY_FIELDS) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError(
                "automation definitions query accepts limit, cursor, q, enabled, library, "
                "sort, and direction once"
            )
        limit = parse_bounded_limit(values.get("limit", ["20"])[0], "automation definition")
        raw_search = values.get("q", [""])[0].strip()
        if len(raw_search) > 128:
            raise ValueError("automation definition search text is too long")
        search = raw_search or None
        raw_enabled = values.get("enabled", [""])[0]
        if raw_enabled in {"", "all"}:
            enabled = None
        elif raw_enabled in {"true", "yes"}:
            enabled = True
        elif raw_enabled in {"false", "no"}:
            enabled = False
        else:
            raise ValueError("automation definition enabled filter is invalid")
        raw_library = values.get("library", [""])[0]
        library = None if raw_library in {"", "all"} else raw_library
        if library is not None and not RUN_DEFINITION_FILTER.fullmatch(library):
            raise ValueError("automation definition library filter is invalid")
        sort = values.get("sort", ["name"])[0]
        if sort not in cls._AUTOMATION_DEFINITION_SORTS:
            raise ValueError("automation definition sort is invalid")
        raw_direction = values.get("direction", [""])[0]
        if raw_direction in {"", "auto"}:
            # The default order visits the most operationally relevant rows
            # first for schedule/result orderings and alphabetical otherwise.
            direction = "desc" if sort in {"nextRun", "latest"} else "asc"
        elif raw_direction in {"asc", "desc"}:
            direction = raw_direction
        else:
            raise ValueError("automation definition direction is invalid")
        scope = ";".join(
            (
                f"principal={principal_id}",
                "kind=automation-definitions",
                f"q={search or ''}",
                f"enabled={'all' if enabled is None else str(enabled).lower()}",
                f"library={library or 'all'}",
                f"sort={sort}",
                f"direction={direction}",
            )
        )
        raw_cursor = values.get("cursor", [""])[0]
        cursor = (
            decode_directional_cursor(raw_cursor, "automation_definitions", expected_scope=scope)
            if raw_cursor
            else None
        )
        return {
            "limit": limit,
            "search": search,
            "enabled": enabled,
            "library": library,
            "sort": sort,
            "direction": direction,
            "cursor": cursor,
            "scope": scope,
        }

    @staticmethod
    def _sort_key(document: dict, sort: str, latest: dict | None = None):
        """One stable, total ordering key over a projected definition document.

        ``latest`` is the definition's authoritative latest *original admitted*
        run (manual or scheduled) — the same value the row publishes — so the
        ``最近结果`` ordering sorts by the actual latest processing outcome. A
        manual-only history is therefore ordered by its real admission instead
        of by an empty scheduled occurrence, and a never-run or unreadable row
        sorts by the empty key instead of borrowing an unrelated diagnostic.
        The definition identity is the deterministic tie in every ordering.
        """

        body = document
        occurrence = document.get("occurrenceState") or {}
        if sort == "id":
            return str(body.get("id", ""))
        if sort == "enabled":
            return (1 if body.get("enabled") is True else 0, str(body.get("id", "")))
        if sort == "nextRun":
            return (str(occurrence.get("nextRunAt") or ""), str(body.get("id", "")))
        if sort == "latest":
            admitted_at = ""
            if isinstance(latest, dict) and latest.get("unavailable") is not True:
                value = latest.get("admittedAt")
                if isinstance(value, str):
                    admitted_at = value
            return (admitted_at, str(body.get("id", "")))
        if sort == "limit":
            return (int(body.get("itemLimit") or 0), str(body.get("id", "")))
        return (str(body.get("name", "")).casefold(), str(body.get("id", "")))

    def page(
        self,
        query_string: str,
        principal: ResolvedApiPrincipal,
        read_metrics: Callable[[], dict[str, object]],
    ) -> dict[str, object]:
        query = self._read_query(query_string, principal.principal_id)
        metrics = read_metrics()
        active = self._configuration_service.active()
        if active is None:
            manage = ApiPermission.MANAGE_CONFIGURATION in principal.permissions
            return {
                "activeConfiguration": None,
                "items": [],
                "total": 0,
                "truncated": False,
                "metrics": {
                    **metrics,
                    "inventory": self._counts([]),
                },
                "inventoryCounts": self._counts([]),
                "latestAdmittedRuns": {},
                "query": self._query_echo(query),
                "itemsTruncatedByCap": False,
                "previous_cursor": None,
                "next_cursor": None,
                "resourceLibraryOptions": [],
                "actions": {
                    "create": {
                        "available": False,
                        "reason": (
                            permission_unavailable_reason(
                                manage,
                                ApiPermission.MANAGE_CONFIGURATION,
                                "the connected API principal cannot create "
                                "Automation Task Definitions",
                            )
                            if not manage
                            else "no Active configuration exists; initialize "
                            "configuration in System Settings first"
                        ),
                        "method": "POST",
                        "path": "/api/automation/task-definitions",
                        "sideEffects": "none",
                        "durableOutcome": (
                            "the bounded definition is validated and published as the new Active"
                        ),
                        "nextAction": (
                            "complete configuration initialization in System Settings, "
                            "then create the definition"
                        ),
                    },
                },
            }
        detail = self._configuration_objects.revision_detail(active.revision_id)
        all_items = detail["objects"].get("automationTaskDefinitions", [])
        # Focused publication appends new definitions and edits in place.
        position = {str(item["id"]): index for index, item in enumerate(all_items)}
        at_capacity = len(all_items) >= self._AUTOMATION_INVENTORY_CAP
        projected = self._automation_occurrences.project_definitions(
            all_items,
            configuration=active.summary(),
        )
        items = [
            automation_definition_document(
                value,
                principal=principal,
                active=active,
            )
            for value in projected
        ]
        # The complete published inventory is the filter/search/sort basis; the
        # bounded page below is only a window over it, so no published
        # definition is hidden behind a hidden prefix.
        capped = len(items) > self._AUTOMATION_INVENTORY_CAP
        if capped:
            items = items[: self._AUTOMATION_INVENTORY_CAP]
        # The full-population inventory aggregates are computed from the complete
        # published definition population the backend holds, *before* the
        # submitted filters and the page window.  A filtered or paged read
        # therefore never changes the cards.
        inventory_counts = self._counts(items)
        # The latest processing outcome/time is the newest *original admitted* run
        # per definition, whether scheduled or manual, so a manual-only history is
        # never hidden behind an empty scheduled-occurrence projection.
        latest_runs = self._latest_runs(items)
        filtered = [item for item in items if self._matches(item, query)]
        ordered = sorted(
            filtered,
            key=(
                (lambda item: -position[str(item.get("id"))])
                if query["sort"] == "published"
                else lambda item: self._sort_key(
                    item, query["sort"], latest_runs.get(str(item.get("id", "")))
                )
            ),
            reverse=query["direction"] == "desc",
        )
        total = len(ordered)
        cursor = query["cursor"]
        page, has_previous, has_next = self._window(ordered, query["limit"], cursor)
        scope = query["scope"]
        manage = ApiPermission.MANAGE_CONFIGURATION in principal.permissions
        return {
            "activeConfiguration": active_configuration_document(active),
            "items": page,
            "total": total,
            "truncated": has_next or capped,
            "metrics": {**metrics, "inventory": inventory_counts},
            "inventoryCounts": inventory_counts,
            "latestAdmittedRuns": latest_runs,
            "query": self._query_echo(query),
            "itemsTruncatedByCap": capped,
            "previous_cursor": self._cursor(
                page, has_previous, CursorDirection.PREVIOUS, scope, query["sort"]
            ),
            "next_cursor": self._cursor(page, has_next, CursorDirection.NEXT, scope, query["sort"]),
            "resourceLibraryOptions": _resource_library_options(detail["objects"]),
            "capacityReached": at_capacity,
            "actions": {
                "create": {
                    "available": manage and not at_capacity,
                    "reason": (
                        "已达到自动化任务上限，请先移除不用的任务。"
                        if manage and at_capacity
                        else permission_unavailable_reason(
                            manage,
                            ApiPermission.MANAGE_CONFIGURATION,
                            "the connected API principal cannot create Automation Task Definitions",
                        )
                    ),
                    "method": "POST",
                    "path": "/api/automation/task-definitions",
                    "sideEffects": "none",
                    "durableOutcome": (
                        "the bounded definition is validated and published as the new Active"
                    ),
                    "nextAction": "apply the definition; it becomes effective immediately",
                },
            },
        }

    @staticmethod
    def _counts(items: list[dict]) -> dict[str, object]:
        """Full-population definition aggregates, independent of any filter.

        ``published`` counts the definitions that exist in the exact current
        Active configuration; ``enabled`` counts those whose schedule is
        enabled. None of these numbers is derived from a page.
        """

        published = 0
        enabled = 0
        for item in items:
            published += 1
            document = item.get("document")
            body = document if isinstance(document, dict) else item
            if body.get("enabled") is True:
                enabled += 1
        return {
            "published": published,
            "enabled": enabled,
            "total": published,
            "basis": "exact_current_active",
            "scope": "full_authorized_population",
        }

    def _latest_runs(self, items: list[dict]) -> dict[str, dict[str, object]]:
        """Latest original admitted run per definition, from one durable read.

        The durable read returns the newest *original admitted* run per
        definition whether the Scheduler emitted it or the operator deliberately
        started it once, so a manual-only history reports its real latest
        result.  A successful read that simply holds no run for a definition is
        a legitimate empty history ("no execution yet"), which is a different
        fact from an unreadable history; only a failed/unavailable read is
        published as ``unavailable``.  No scheduled-occurrence diagnostic is
        merged in, so a blocked/disabled emission that never became an admitted
        run can never masquerade as a processing result.
        """

        reader = getattr(self._repository, "automation_latest_admitted_runs", None)
        admitted: dict[str, dict[str, object]] | None = None
        if callable(reader):
            try:
                value = reader()
            except Exception:
                # A failed read stays explicitly unavailable per definition; it
                # is never published as an empty ("no execution yet") history.
                admitted = None
            else:
                admitted = value if isinstance(value, dict) else None
        latest: dict[str, dict[str, object]] = {}
        for item in items:
            definition_id = str(item.get("id", ""))
            if not definition_id:
                continue
            run = admitted.get(definition_id) if admitted is not None else None
            if isinstance(run, dict) and run:
                latest[definition_id] = dict(run)
                continue
            if admitted is None:
                latest[definition_id] = {
                    "definitionId": definition_id,
                    "unavailable": True,
                    "nextAction": (
                        "the durable admitted-run history could not be read; refresh "
                        "to re-read this definition's latest result"
                    ),
                }
        return latest

    @staticmethod
    def _matches(document: dict, query: dict) -> bool:
        """Whether one projected definition document satisfies the submitted filters.

        The predicate is the exact server-side filter basis: the same fields the
        page renders (name, id, source library, scope, schedule text) form the
        search text, and enablement/source are the published document values.
        """

        body = document
        enabled = query["enabled"]
        if enabled is not None and (body.get("enabled") is True) != enabled:
            return False
        library = query["library"]
        if library is not None and body.get("resourceLibraryId") != library:
            return False
        search = query["search"]
        if search is not None:
            haystack = " ".join(
                str(value)
                for value in (
                    body.get("name"),
                    body.get("id"),
                    body.get("resourceLibraryId"),
                    body.get("sourceScope"),
                    body.get("cron"),
                    body.get("timezone"),
                )
                if value is not None
            ).casefold()
            if search.casefold() not in haystack:
                return False
        return True

    def _window(self, ordered: list, limit: int, cursor):
        """One page window over the ordered inventory with honest neighbours.

        The cursor names the exact boundary definition it was minted from, so a
        page boundary never shifts because another definition was published:
        the window starts strictly after (or before) that durable identity in
        the freshly ordered population.  A boundary identity that no longer
        exists in the submitted population is reported as a stale cursor for a
        bounded refresh instead of silently returning a different page.
        """

        if cursor is None:
            page = ordered[:limit]
            return page, False, len(ordered) > limit
        ids = [str(item.get("id", "")) for item in ordered]
        if cursor.record_id not in ids:
            raise AutomationInventoryCursorStale(
                "the definition this page cursor was minted from is no longer in the "
                "submitted population"
            )
        index = ids.index(cursor.record_id)
        if cursor.direction is CursorDirection.PREVIOUS:
            end = index
            start = max(0, end - limit)
            return ordered[start:end], start > 0, bool(ordered[end:])
        start = index + 1
        end = start + limit
        return ordered[start:end], True, len(ordered) > end

    def _cursor(
        self, page: list, available: bool, direction: CursorDirection, scope: str, sort: str
    ) -> str | None:
        if not available or not page:
            return None
        record = page[0] if direction is CursorDirection.PREVIOUS else page[-1]
        identity = str(record.get("id", ""))
        if not identity:
            return None
        return encode_cursor(
            "automation_definitions",
            self._AUTOMATION_INVENTORY_CURSOR_EPOCH,
            identity,
            direction,
            scope=scope,
        )

    @staticmethod
    def _query_echo(query: dict) -> dict[str, object]:
        """The exact submitted read basis, echoed for a rebuildable refresh."""

        return {
            "q": query["search"],
            "enabled": query["enabled"],
            "library": query["library"],
            "sort": query["sort"],
            "direction": query["direction"],
            "limit": query["limit"],
            "scope": "full_authorized_population",
        }
