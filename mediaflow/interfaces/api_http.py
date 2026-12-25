"""Shared request validation and JSON responses for WSGI API routes."""

from __future__ import annotations

import json
from collections.abc import Callable

from mediaflow.domain.manual_safety import redact_manual_text, redact_manual_value
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal


class ApiPermissionDenied(RuntimeError):
    pass


def json_response(
    start_response: Callable,
    status: int,
    document: dict,
    *,
    challenge: bool = True,
    extra_headers: tuple[tuple[str, str], ...] = (),
) -> list[bytes]:
    body = json.dumps(document, ensure_ascii=False, sort_keys=True).encode("utf-8")
    labels = {
        200: "OK",
        201: "Created",
        202: "Accepted",
        400: "Bad Request",
        401: "Unauthorized",
        403: "Forbidden",
        404: "Not Found",
        405: "Method Not Allowed",
        409: "Conflict",
        410: "Gone",
        413: "Payload Too Large",
        422: "Unprocessable Entity",
        429: "Too Many Requests",
        500: "Internal Server Error",
        502: "Bad Gateway",
        503: "Service Unavailable",
        504: "Gateway Timeout",
    }
    headers = [
        ("Content-Type", "application/json; charset=utf-8"),
        ("Content-Length", str(len(body))),
        ("Cache-Control", "no-store"),
        ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "no-referrer"),
        ("X-Frame-Options", "DENY"),
    ]
    if status == 401 and challenge:
        headers.append(("WWW-Authenticate", 'Bearer realm="mediaflow"'))
    headers.extend(extra_headers)
    start_response(f"{status} {labels[status]}", headers)
    return [body]


def error_response(
    start_response: Callable,
    status: int,
    code: str,
    message: str,
    *,
    details: dict[str, object] | None = None,
    challenge: bool = True,
    extra_headers: tuple[tuple[str, str], ...] = (),
):
    error = {"code": code, "message": redact_manual_text(message)}
    if details:
        error["details"] = redact_manual_value(details)
    return json_response(
        start_response,
        status,
        {"error": error},
        challenge=challenge,
        extra_headers=extra_headers,
    )


def require_permission(principal: ResolvedApiPrincipal, permission: ApiPermission) -> None:
    if permission not in principal.permissions:
        raise ApiPermissionDenied(f"principal lacks {permission.value} permission")


def read_json_object(environ: dict, *, max_bytes: int = 16_384) -> dict:
    raw_length = environ.get("CONTENT_LENGTH", "0") or "0"
    try:
        length = int(raw_length)
    except ValueError as error:
        raise ValueError("invalid Content-Length") from error
    if length < 0 or length > max_bytes:
        raise ValueError(f"request body exceeds {max_bytes} bytes")
    raw = environ["wsgi.input"].read(length)
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("request JSON must be an object")
    return value


def require_empty_query(environ: dict, resource: str) -> None:
    if str(environ.get("QUERY_STRING", "")):
        raise ValueError(f"{resource} query does not accept fields")
