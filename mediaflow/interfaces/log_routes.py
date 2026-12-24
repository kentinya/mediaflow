"""HTTP reads for operational logs and the security audit."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.domain.logging import LogLevel, OperationalLogRepository
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal, SecurityAuditRepository
from mediaflow.interfaces.api_http import json_response, require_permission
from mediaflow.interfaces.operator_documents import operator_record_value
from mediaflow.interfaces.pagination import (
    CursorDirection,
    DecodedCursor,
    decode_directional_cursor,
    list_page,
    page_cursor,
    page_window,
    parse_bounded_limit,
)


def read_security_audit(
    repository: SecurityAuditRepository,
    start_response: Callable,
    principal: ResolvedApiPrincipal,
) -> list[bytes]:
    require_permission(principal, ApiPermission.READ_SECURITY_AUDIT)
    return json_response(
        start_response,
        200,
        {"items": [operator_record_value(item) for item in repository.list_security_audit()]},
    )


def read_operational_logs(
    repository: OperationalLogRepository,
    environ: dict,
    start_response: Callable,
    principal: ResolvedApiPrincipal,
) -> list[bytes]:
    require_permission(principal, ApiPermission.READ)
    limit, minimum_level, cursor = _log_query(environ)
    scope = minimum_level.name if minimum_level else "all"
    values = list_page(
        lambda **kwargs: repository.list_operational_logs(minimum_level=minimum_level, **kwargs),
        limit,
        cursor,
    )
    page, has_previous, has_next = page_window(values, limit, cursor)
    return json_response(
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
            "previous_cursor": page_cursor(
                "operational_logs", page, has_previous, CursorDirection.PREVIOUS, scope=scope
            ),
            "next_cursor": page_cursor(
                "operational_logs", page, has_next, CursorDirection.NEXT, scope=scope
            ),
        },
    )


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
            raw_cursor[0], "operational_logs", expected_scope=level.name if level else "all"
        )
        if raw_cursor
        else None
    )
    return limit, level, cursor
