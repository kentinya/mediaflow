"""HTTP authentication, account sessions and API token administration."""

from __future__ import annotations

import hmac
import ipaddress
import re
from collections.abc import Callable
from datetime import UTC, datetime
from http.cookies import SimpleCookie
from urllib.parse import urlsplit

from mediaflow.application.accounts import AccountService
from mediaflow.application.api_tokens import ApiTokenService
from mediaflow.domain.accounts import Account, AccountAuthenticationError, AuthenticatedAccount
from mediaflow.domain.api_tokens import ApiTokenRecord, AuthenticatedApiToken
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    ApiPermissionDenied,
    error_response,
    invalid_request_message,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)

SESSION_COOKIE_NAME = "mediaflow_session"
_ACCOUNT_READ_PATHS = frozenset({"/api/auth/status", "/api/auth/session"})
_ACCOUNT_ENTRY_PATHS = frozenset({"/api/auth/bootstrap", "/api/auth/login", "/api/auth/reset"})
_ACCOUNT_SESSION_WRITE_PATHS = frozenset({"/api/auth/logout", "/api/auth/password"})
PUBLIC_ACCOUNT_PATHS = _ACCOUNT_READ_PATHS | _ACCOUNT_ENTRY_PATHS | _ACCOUNT_SESSION_WRITE_PATHS
_HTTP_DEFAULT_PORTS = {"http": 80, "https": 443}
_HTTP_AUTHORITY = re.compile(r"([a-zA-Z0-9._-]+|\[[0-9a-fA-F:.]+\])(?::([0-9]{1,5}))?")


def _source_address(environ: dict) -> str | None:
    value = environ.get("REMOTE_ADDR")
    if not isinstance(value, str):
        return None
    address = value.split("\n", 1)[0].strip()
    return address[:128] or None


def _session_cookie_value(environ: dict) -> str | None:
    raw = environ.get("HTTP_COOKIE")
    if not isinstance(raw, str) or not raw:
        return None
    try:
        cookie = SimpleCookie()
        cookie.load(raw)
        morsel = cookie.get(SESSION_COOKIE_NAME)
    except Exception:
        return None
    if morsel is None:
        return None
    value = morsel.value
    if not value or len(value) > 512 or any(character.isspace() for character in value):
        return None
    return value


def _session_cookie(token: str, environ: dict, persistent: bool) -> tuple[str, str]:
    parts = [
        f"{SESSION_COOKIE_NAME}={token}",
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
    ]
    if persistent:
        parts.append("Max-Age=2592000")
    if _request_is_https(environ):
        parts.append("Secure")
    return ("Set-Cookie", "; ".join(parts))


def expired_session_cookie() -> tuple[str, str]:
    return (
        "Set-Cookie",
        f"{SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
    )


def _request_is_https(environ: dict) -> bool:
    if str(environ.get("wsgi.url_scheme", "")).casefold() == "https":
        return True
    forwarded = str(environ.get("HTTP_X_FORWARDED_PROTO", "")).split(",", 1)[0].strip()
    if forwarded.casefold() != "https":
        return False
    # Keep the existing scheme-only fallback for deployments with a local
    # TLS proxy. Waitress sets the WSGI scheme itself for a configured peer.
    remote = str(environ.get("REMOTE_ADDR", "")).split(",", 1)[0].strip()
    try:
        address = ipaddress.ip_address(remote)
    except ValueError:
        return False
    return address.is_loopback or address.is_private or address.is_link_local


def _http_authority(value: str, default_port: int) -> tuple[str, int] | None:
    match = _HTTP_AUTHORITY.fullmatch(value)
    if match is None:
        return None
    host, explicit_port = match.groups()
    port = default_port if explicit_port is None else int(explicit_port)
    if not 1 <= port <= 65535:
        return None
    if host.startswith("["):
        try:
            host = str(ipaddress.IPv6Address(host[1:-1]))
        except ValueError:
            return None
    return host.lower(), port


def same_origin_request(environ: dict) -> bool:
    origin = environ.get("HTTP_ORIGIN")
    source = origin or environ.get("HTTP_REFERER")
    host = environ.get("HTTP_HOST")
    if not isinstance(source, str) or not isinstance(host, str):
        return False
    if any(ord(character) < 32 or ord(character) == 127 for character in source):
        return False
    try:
        parsed = urlsplit(source)
    except ValueError:
        return False
    scheme = "https" if _request_is_https(environ) else "http"
    if parsed.scheme != scheme or (origin and (parsed.path or parsed.query or parsed.fragment)):
        return False
    default_port = _HTTP_DEFAULT_PORTS[scheme]
    request_authority = _http_authority(host.strip(), default_port)
    return request_authority is not None and request_authority == _http_authority(
        parsed.netloc, default_port
    )


def _origin_acceptable(environ: dict) -> bool:
    if environ.get("HTTP_ORIGIN") or environ.get("HTTP_REFERER"):
        return same_origin_request(environ)
    return True


def _cross_site_error(start_response: Callable):
    return error_response(
        start_response,
        403,
        "cross_site_write_rejected",
        "The request did not come from the MediaFlow origin.",
        details={
            "durableState": "no account, session or business state changed",
            "retrySafe": True,
            "nextAction": "reload MediaFlow and submit the form from the open page",
        },
    )


def _account_document(account: Account) -> dict:
    return {
        "principalId": account.account_id,
        "accountId": account.account_id,
        "username": account.username,
        "roles": [role.value for role in account.roles],
        "permissions": sorted(permission.value for permission in account.permissions),
    }


def _api_token_document(record: ApiTokenRecord, now: datetime) -> dict:
    """Non-secret token metadata; the plaintext only rides the issue response."""

    return {
        "tokenId": record.token_id,
        "name": record.name,
        "scope": record.scope.value,
        "permissions": sorted(permission.value for permission in record.permissions),
        "createdAt": record.created_at.isoformat(),
        "expiresAt": record.expires_at.isoformat(),
        "lastUsedAt": record.last_used_at.isoformat() if record.last_used_at else None,
        "revokedAt": record.revoked_at.isoformat() if record.revoked_at else None,
        "status": record.status(now).value,
    }


class AuthenticationRoutes:
    """Use the existing account and token services at the HTTP boundary."""

    def __init__(
        self,
        *,
        accounts: AccountService | None,
        api_tokens: ApiTokenService | None,
        principals: tuple[ResolvedApiPrincipal, ...],
        configuration_required: Callable[[], bool],
        audit: Callable[..., None],
    ) -> None:
        self._accounts = accounts
        self._api_tokens = api_tokens
        self._principals = principals
        self._configuration_required = configuration_required
        self._audit = audit

    def authenticate(
        self, environ: dict
    ) -> tuple[ResolvedApiPrincipal | AuthenticatedAccount | AuthenticatedApiToken | None, bool]:
        """Return the current identity and whether a stale session cookie was sent.

        An explicit Authorization header is always authoritative.  A presented
        bearer credential resolves to exactly one issued token identity (or the
        focused legacy test authority) and never silently falls back to a
        browser cookie when it is missing, expired or revoked.
        """

        if "HTTP_AUTHORIZATION" in environ:
            header = str(environ["HTTP_AUTHORIZATION"])
            prefix = "Bearer "
            candidate = header[len(prefix) :] if header.startswith(prefix) else ""
            valid = (
                len(header) <= 4096
                and 1 <= len(candidate) <= 2048
                and not any(character.isspace() for character in candidate)
            )
            presented = candidate if valid else ""
            if presented and self._api_tokens is not None:
                issued = self._api_tokens.authenticate(presented)
                if issued is not None:
                    return issued, False
            matched = None
            for principal in self._principals:
                if hmac.compare_digest(presented, principal.token):
                    matched = principal
            return matched, False
        cookie_token = _session_cookie_value(environ)
        if self._accounts is None or not cookie_token:
            return None, False
        account = self._accounts.authenticate(
            cookie_token,
            source_address=_source_address(environ),
        )
        return account, account is None

    def account(
        self,
        method: str,
        path: str,
        environ: dict,
        start_response: Callable,
        request_id: str,
    ) -> list[bytes]:
        if self._accounts is None:
            return error_response(start_response, 404, "not_found", "route was not found")
        if path in _ACCOUNT_READ_PATHS:
            return self._read_session(method, path, environ, start_response)
        if path in _ACCOUNT_ENTRY_PATHS:
            return self._start_session_or_reset(method, path, environ, start_response, request_id)
        if path in _ACCOUNT_SESSION_WRITE_PATHS:
            return self._end_session_or_change_password(
                method, path, environ, start_response, request_id
            )
        return error_response(start_response, 404, "not_found", "route was not found")

    def tokens(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal | AuthenticatedAccount | AuthenticatedApiToken,
    ) -> list[bytes]:
        if not isinstance(principal, AuthenticatedAccount):
            raise ApiPermissionDenied(
                "API token management requires a signed-in administrator session"
            )
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if parts == ["api", "auth", "tokens"] and method == "GET":
            require_empty_query(environ, "API token list")
            now = datetime.now(UTC)
            return json_response(
                start_response,
                200,
                {
                    "items": [
                        _api_token_document(record, now)
                        for record in self._api_tokens.list(account_id=principal.account_id)
                    ]
                },
            )
        if parts == ["api", "auth", "tokens"] and method == "POST":
            if not _origin_acceptable(environ):
                return _cross_site_error(start_response)
            require_empty_query(environ, "API token issue")
            document = read_json_object(environ)
            if set(document).difference({"name", "scope", "expiresInDays"}):
                raise ValueError("API token issue accepts name, scope and expiresInDays only")
            grant = self._api_tokens.issue(
                account_id=principal.account_id,
                name=document.get("name"),
                scope=document.get("scope"),
                expires_in_days=document.get("expiresInDays"),
            )
            return json_response(
                start_response,
                201,
                {
                    **_api_token_document(grant.record, datetime.now(UTC)),
                    "token": grant.token,
                    "plaintextShownOnce": True,
                },
            )
        if len(parts) == 5 and parts[4] == "revoke" and method == "POST":
            if not _origin_acceptable(environ):
                return _cross_site_error(start_response)
            require_empty_query(environ, "API token revocation")
            record = self._api_tokens.revoke(parts[3], account_id=principal.account_id)
            if record is None:
                return error_response(
                    start_response,
                    404,
                    "not_found",
                    "API token was not found",
                    details={
                        "durableState": "no API token was changed",
                        "sideEffects": "none",
                        "retrySafe": False,
                        "nextAction": "refresh the API token list and choose an existing token",
                    },
                )
            return json_response(
                start_response,
                200,
                _api_token_document(record, datetime.now(UTC)),
            )
        return error_response(start_response, 405, "method_not_allowed", "GET or POST required")

    def _read_session(
        self,
        method: str,
        path: str,
        environ: dict,
        start_response: Callable,
    ) -> list[bytes]:
        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        account = self._account_from_cookie(environ)
        if path == "/api/auth/session" and account is None:
            extra_headers = (expired_session_cookie(),) if _session_cookie_value(environ) else ()
            return error_response(
                start_response,
                401,
                "unauthorized",
                "sign in with an account to continue",
                challenge=False,
                extra_headers=extra_headers,
            )
        document = self._auth_status_document(account)
        if path == "/api/auth/session":
            document = {
                "account": document["account"],
                "expiresAt": account.expires_at.isoformat() if account else None,
                "absoluteExpiresAt": (account.absolute_expires_at.isoformat() if account else None),
            }
        return json_response(start_response, 200, document)

    def _start_session_or_reset(
        self,
        method: str,
        path: str,
        environ: dict,
        start_response: Callable,
        request_id: str,
    ) -> list[bytes]:
        if method != "POST":
            return error_response(start_response, 405, "method_not_allowed", "POST required")
        if not _origin_acceptable(environ):
            return _cross_site_error(start_response)
        try:
            body = read_json_object(environ)
        except (ValueError, KeyError) as error:
            return error_response(
                start_response,
                422,
                "invalid_request",
                invalid_request_message(error),
                details={
                    "durableState": "no account or session changed",
                    "retrySafe": True,
                    "nextAction": "submit the form again",
                },
            )
        source = _source_address(environ)
        try:
            if path == "/api/auth/bootstrap":
                grant = self._accounts.bootstrap(
                    code=body.get("code"),
                    username=body.get("username"),
                    password=body.get("password"),
                    remember=body.get("remember", False),
                    source_address=source,
                )
                self._audit(
                    environ,
                    request_id,
                    grant.account,
                    method,
                    path,
                    "first_administrator",
                    "allowed",
                    201,
                )
                return json_response(
                    start_response,
                    201,
                    {"account": _account_document(grant.account)},
                    extra_headers=(_session_cookie(grant.token, environ, grant.persistent),),
                )
            if path == "/api/auth/login":
                grant = self._accounts.login(
                    username=body.get("username"),
                    password=body.get("password"),
                    remember=body.get("remember", False),
                    source_address=source,
                )
                self._audit(
                    environ,
                    request_id,
                    grant.account,
                    method,
                    path,
                    "login",
                    "allowed",
                    200,
                )
                return json_response(
                    start_response,
                    200,
                    {"account": _account_document(grant.account)},
                    extra_headers=(_session_cookie(grant.token, environ, grant.persistent),),
                )
            account = self._accounts.reset_password(
                code=body.get("code"),
                new_password=body.get("newPassword"),
                source_address=source,
            )
            self._audit(
                environ,
                request_id,
                account,
                method,
                path,
                "password_reset",
                "allowed",
                200,
            )
            return json_response(
                start_response,
                200,
                {
                    "account": _account_document(account),
                    "signedOut": True,
                    "nextAction": "sign in with the new password",
                },
                extra_headers=(expired_session_cookie(),),
            )
        except AccountAuthenticationError as error:
            self._audit(
                environ,
                request_id,
                None,
                method,
                path,
                "authenticate",
                "denied",
                error.status,
            )
            headers: tuple[tuple[str, str], ...] = ()
            if error.status == 429:
                headers = (("Retry-After", "900"),)
            return error_response(
                start_response,
                error.status,
                error.code,
                error.message,
                details=error.document(),
                challenge=error.status == 401,
                extra_headers=headers,
            )

    def _end_session_or_change_password(
        self,
        method: str,
        path: str,
        environ: dict,
        start_response: Callable,
        request_id: str,
    ) -> list[bytes]:
        if method != "POST":
            return error_response(start_response, 405, "method_not_allowed", "POST required")
        if not same_origin_request(environ):
            return _cross_site_error(start_response)
        account = self._account_from_cookie(environ)
        if account is None:
            return error_response(
                start_response,
                401,
                "unauthorized",
                "sign in with an account to continue",
                challenge=False,
                extra_headers=(expired_session_cookie(),),
            )
        try:
            body = read_json_object(environ)
        except (ValueError, KeyError) as error:
            return error_response(
                start_response,
                422,
                "invalid_request",
                invalid_request_message(error),
                details={
                    "durableState": "no session or password changed",
                    "retrySafe": True,
                    "nextAction": "submit the form again",
                },
            )
        if path == "/api/auth/logout":
            self._accounts.logout(
                _session_cookie_value(environ),
                source_address=_source_address(environ),
            )
            self._audit(
                environ,
                request_id,
                account,
                method,
                path,
                "logout",
                "allowed",
                200,
            )
            return json_response(
                start_response,
                200,
                {"signedOut": True},
                extra_headers=(expired_session_cookie(),),
            )
        try:
            self._accounts.change_password(
                account_id=account.account_id,
                current_password=body.get("currentPassword"),
                new_password=body.get("newPassword"),
                source_address=_source_address(environ),
            )
        except AccountAuthenticationError as error:
            self._audit(
                environ,
                request_id,
                account,
                method,
                path,
                "password_change",
                "denied",
                error.status,
            )
            return error_response(
                start_response,
                error.status,
                error.code,
                error.message,
                details=error.document(),
                challenge=False,
            )
        self._audit(
            environ,
            request_id,
            account,
            method,
            path,
            "password_change",
            "allowed",
            200,
        )
        return json_response(
            start_response,
            200,
            {
                "passwordChanged": True,
                "signedOut": True,
                "nextAction": "sign in again with the new password",
            },
            extra_headers=(expired_session_cookie(),),
        )

    def _account_from_cookie(self, environ: dict) -> AuthenticatedAccount | None:
        if self._accounts is None:
            return None
        token = _session_cookie_value(environ)
        if not token:
            return None
        return self._accounts.authenticate(token, source_address=_source_address(environ))

    def _auth_status_document(self, account: AuthenticatedAccount | None) -> dict:
        first_required = self._accounts.setup_required() if self._accounts else False
        return {
            "authenticated": account is not None,
            "firstAdministratorRequired": first_required,
            "configurationRequired": self._configuration_required(),
            "account": _account_document(account.account) if account else None,
            "expiresAt": account.expires_at.isoformat() if account else None,
            "absoluteExpiresAt": (account.absolute_expires_at.isoformat() if account else None),
        }
