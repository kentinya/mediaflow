"""Handle the WSGI request lifecycle before and after business dispatch."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from functools import partial
from typing import TYPE_CHECKING
from uuid import uuid4

from mediaflow.interfaces.api_audit import ApiAudit, skip_api_read_audit
from mediaflow.interfaces.api_error_responses import api_error_response
from mediaflow.interfaces.api_http import error_response, json_response
from mediaflow.interfaces.api_routing import API_ROOT, is_retired_api_path
from mediaflow.interfaces.authentication_routes import (
    PUBLIC_ACCOUNT_PATHS,
    AuthenticationRoutes,
    expired_session_cookie,
    same_origin_request,
)
from mediaflow.interfaces.v2_ui import WebAsset, v2_ui_asset

if TYPE_CHECKING:
    from mediaflow.application.notification_delivery import NotificationDeliveryService
    from mediaflow.domain.security import ResolvedApiPrincipal


# The static policy allows Explore posters from the fixed TMDB image host.
# React sets dynamic styles via CSSOM properties; no inline style source is needed.
_V2_STATIC_CSP = (
    "default-src 'self'; connect-src 'self'; "
    "script-src 'self'; style-src 'self'; img-src 'self' https://image.tmdb.org; "
    "object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'none'"
)


def handle_api_request(
    environ: dict,
    start_response: Callable,
    *,
    authentication: AuthenticationRoutes,
    request_audit: ApiAudit,
    dispatch: Callable[[str, str, dict, Callable, ResolvedApiPrincipal], Iterable[bytes]],
    health_document: Callable[[], dict],
    notification_deliveries: NotificationDeliveryService,
    delivery_lease_seconds: Callable[[], float],
) -> Iterable[bytes]:
    method = str(environ.get("REQUEST_METHOD", "GET")).upper()
    path = _request_path(environ.get("PATH_INFO", "/"))
    request_id = str(uuid4())
    principal = None
    try:
        if path == "/health" and method == "GET":
            return json_response(
                start_response,
                200,
                health_document(),
            )
        if path in PUBLIC_ACCOUNT_PATHS:
            return authentication.account(method, path, environ, start_response, request_id)
        if path == API_ROOT or path.startswith(API_ROOT + "/"):
            if is_retired_api_path(path):
                return error_response(start_response, 404, "not_found", "route was not found")
            principal, invalid_session = authentication.authenticate(environ)
            if principal is None:
                request_audit.record(
                    environ, request_id, None, method, path, "authenticate", "denied", 401
                )
                extra_headers = (expired_session_cookie(),) if invalid_session else ()
                return error_response(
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
                request_audit.record(
                    environ,
                    request_id,
                    principal,
                    method,
                    path,
                    "cross_site_write",
                    "denied",
                    403,
                )
                return error_response(
                    start_response,
                    403,
                    "cross_site_write_rejected",
                    "The write request did not come from the same origin.",
                    details={
                        "durableState": "no business or media state changed",
                        "retrySafe": True,
                        "nextAction": ("reload MediaFlow and submit the action from the open page"),
                    },
                )
            if not skip_api_read_audit(path, method, principal):
                request_audit.record(
                    environ, request_id, principal, method, path, "request", "started", 0
                )
            statuses = []

            def capture(status, headers):
                statuses.append(int(status.split()[0]))
                return start_response(status, headers)

            result = dispatch(method, path, environ, capture, principal)
            status = statuses[0] if statuses else 500
            request_audit.record_safely(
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
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        ui_asset = v2_ui_asset(path, request_uri=environ.get("REQUEST_URI"))
        if ui_asset is None:
            return error_response(start_response, 404, "not_found", "route was not found")
        return _static_response(start_response, ui_asset)
    except Exception as error:
        return api_error_response(
            error,
            start_response,
            path=path,
            method=method,
            audit=partial(
                request_audit.record_safely, environ, request_id, principal, method, path
            ),
            notification_deliveries=notification_deliveries,
            delivery_lease_seconds=delivery_lease_seconds,
        )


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


def _static_response(start_response: Callable, asset: WebAsset) -> list[bytes]:
    cache_control = "public, max-age=31536000, immutable" if asset.immutable else "no-store"
    start_response(
        "200 OK",
        [
            ("Content-Type", asset.content_type),
            ("Content-Length", str(len(asset.body))),
            ("Cache-Control", cache_control),
            ("Content-Security-Policy", _V2_STATIC_CSP),
            ("X-Content-Type-Options", "nosniff"),
            ("Referrer-Policy", "no-referrer"),
            ("Permissions-Policy", "camera=(), microphone=(), geolocation=()"),
        ],
    )
    return [asset.body]
