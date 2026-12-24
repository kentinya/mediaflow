"""HTTP reads for the Explore catalog and exact work detail."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.explore import ExploreService
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    require_empty_query,
    require_permission,
)


def read_explore(
    service: ExploreService,
    parts: list[str],
    environ: dict,
    start_response: Callable,
    principal: ResolvedApiPrincipal,
) -> list[bytes]:
    detail = len(parts) == 2 and parts[0] in {"movie", "tv"}
    collection = len(parts) == 1 and parts[0] in {"browse", "search", "options"}
    if not (detail or collection):
        return error_response(start_response, 404, "not_found", "route was not found")

    # Permission precedes query parsing and every Provider or cache read.
    require_permission(principal, ApiPermission.READ)
    if detail:
        require_empty_query(environ, "explore detail")
        document = service.detail(parts[0], parts[1])
    else:
        params = _explore_query(environ)
        if parts[0] == "browse":
            document = service.browse(params)
        elif parts[0] == "search":
            document = service.search(params)
        else:
            document = service.options(params)
    return json_response(start_response, 200, document)


def _explore_query(environ: dict) -> dict[str, list[str]]:
    """Bound the raw fields while retaining blanks and repetitions for validation."""

    raw = str(environ.get("QUERY_STRING", ""))
    try:
        return parse_qs(raw, keep_blank_values=True, max_num_fields=32)
    except ValueError as error:
        raise ValueError("explore query is malformed") from error
