from __future__ import annotations

import hashlib
import io
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.accounts import AccountService
from mediaflow.application.api_tokens import ApiTokenService
from mediaflow.domain.accounts import Account, AccountAuthenticationError
from mediaflow.domain.security import ROLE_PERMISSIONS, ApiRole
from mediaflow.infrastructure import sqlite_runtime_schema
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION, SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi

ORIGIN = "http://127.0.0.1:8080"
HOST = "127.0.0.1:8080"


def request(
    api,
    method,
    path,
    *,
    document=None,
    cookie=None,
    origin=None,
    authorization=None,
    host=HOST,
    source="127.0.0.1",
    forwarded_proto=None,
    query="",
):
    body = b"" if document is None else json.dumps(document).encode("utf-8")
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "QUERY_STRING": query,
        "CONTENT_LENGTH": str(len(body)),
        "wsgi.input": io.BytesIO(body),
        "REMOTE_ADDR": source,
        "HTTP_HOST": host,
    }
    if cookie is not None:
        environ["HTTP_COOKIE"] = cookie
    if origin is not None:
        environ["HTTP_ORIGIN"] = origin
    if authorization is not None:
        environ["HTTP_AUTHORIZATION"] = authorization
    if forwarded_proto is not None:
        environ["HTTP_X_FORWARDED_PROTO"] = forwarded_proto
    statuses: list[str] = []
    headers: list[tuple[str, str]] = []
    raw = b"".join(
        api(environ, lambda status, values: (statuses.append(status), headers.extend(values)))
    )
    document_value = json.loads(raw) if raw else {}
    return int(statuses[0].split()[0]), document_value, headers


def cookie_for(grant) -> str:
    return f"mediaflow_session={grant.token}"


def set_cookie(headers) -> str | None:
    for name, value in headers:
        if name.casefold() == "set-cookie":
            return value
    return None


class WebAccountAuthTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.database = Path(self.directory.name, "runtime.sqlite3")
        self.repository = SQLiteTaskRepository(self.database)
        self.addCleanup(self.repository.close)
        self.clock_now = [datetime(2026, 1, 1, 12, 0, tzinfo=UTC)]
        self.service = AccountService(self.repository, clock=lambda: self.clock_now[0])
        self.api = MediaFlowApi(self.repository, account_service=self.service)

    def _admin(self):
        code, _ = self.service.issue_first_admin_code()
        return self.service.bootstrap(
            code=code,
            username="admin",
            password="correct-horse",
            remember=True,
        )

    def test_fresh_status_health_and_first_admin_creation(self) -> None:
        status, health, _ = request(self.api, "GET", "/health")
        self.assertEqual(200, status)
        self.assertEqual("ok", health["status"])
        self.assertTrue(health["processAlive"])
        self.assertTrue(health["firstAdministratorRequired"])
        self.assertTrue(health["configurationRequired"])

        status, document, _ = request(self.api, "GET", "/api/auth/status")
        self.assertEqual(200, status)
        self.assertFalse(document["authenticated"])
        self.assertTrue(document["firstAdministratorRequired"])
        self.assertIsNone(document["account"])

        code, _ = self.service.issue_first_admin_code()
        status, created, headers = request(
            self.api,
            "POST",
            "/api/auth/bootstrap",
            document={
                "code": code,
                "username": "admin",
                "password": "correct-horse",
                "remember": True,
            },
            origin=ORIGIN,
        )
        self.assertEqual(201, status, created)
        self.assertEqual("admin", created["account"]["username"])
        self.assertEqual(["admin"], created["account"]["roles"])
        self.assertNotIn("token", json.dumps(created).lower())
        cookie = set_cookie(headers)
        self.assertIsNotNone(cookie)
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Lax", cookie)
        self.assertNotIn("Secure", cookie)

        status, health, _ = request(self.api, "GET", "/health")
        self.assertEqual(200, status)
        self.assertFalse(health["firstAdministratorRequired"])

    def test_session_refresh_uses_its_issued_idle_window_after_reopen(self) -> None:
        remembered = self._admin()
        status, _, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            origin=ORIGIN,
            document={"username": "admin", "password": "correct-horse", "remember": False},
        )
        self.assertEqual(200, status)
        browser_cookie = set_cookie(headers).split(";", 1)[0]
        self.clock_now[0] += timedelta(hours=2)
        with SQLiteTaskRepository(self.database) as reopened:
            api = MediaFlowApi(
                reopened, account_service=AccountService(reopened, clock=lambda: self.clock_now[0])
            )
            for cookie, idle in (
                (browser_cookie, timedelta(hours=12)),
                (cookie_for(remembered), timedelta(days=7)),
            ):
                with self.subTest(idle=idle):
                    status, session, _ = request(api, "GET", "/api/auth/session", cookie=cookie)
                    self.assertEqual(200, status, session)
                    self.assertEqual((self.clock_now[0] + idle).isoformat(), session["expiresAt"])
            self.clock_now[0] += timedelta(hours=12)
            status, session, _ = request(api, "GET", "/api/auth/session", cookie=browser_cookie)
            self.assertEqual(401, status, session)
            self.assertEqual("unauthorized", session["error"]["code"])
            status, session, _ = request(
                api, "GET", "/api/auth/session", cookie=cookie_for(remembered)
            )
            self.assertEqual(200, status, session)
            self.assertEqual("admin", session["account"]["username"])

    def test_active_sessions_cannot_slide_past_their_absolute_deadlines(self) -> None:
        remembered = self._admin()
        browser = self.service.login(username="admin", password="correct-horse", remember=False)
        issued = self.clock_now[0]
        for grant, visits in (
            (browser, (timedelta(hours=11), timedelta(hours=22))),
            (remembered, tuple(timedelta(days=day) for day in (6, 12, 18, 24, 29))),
        ):
            with self.subTest(persistent=grant.persistent):
                cookie = cookie_for(grant)
                for offset in visits:
                    self.clock_now[0] = issued + offset
                    status, session, _ = request(
                        self.api, "GET", "/api/auth/session", cookie=cookie
                    )
                    self.assertEqual(200, status, session)
                self.assertEqual(grant.absolute_expires_at.isoformat(), session["expiresAt"])
                self.clock_now[0] = grant.absolute_expires_at
                self.assertEqual(
                    401, request(self.api, "GET", "/api/auth/session", cookie=cookie)[0]
                )

    def test_existing_session_modes_backfill_atomically_without_extending_old_expiry(self) -> None:
        remembered = self._admin()
        began = self.clock_now[0]
        browser = self.service.login(username="admin", password="correct-horse", remember=False)
        with self.repository._connection as connection:
            connection.execute("ALTER TABLE account_sessions DROP COLUMN persistent")
            # Before the fix, reading the browser session extended it to the absolute limit.
            connection.execute(
                "UPDATE account_sessions SET last_used_at = ?, expires_at = ? WHERE session_id = ?",
                (
                    (began + timedelta(hours=1)).isoformat(),
                    browser.absolute_expires_at.isoformat(),
                    browser.session_id,
                ),
            )

        migrate = sqlite_runtime_schema._migrate_account_session_modes

        def migrate_then_fail(connection: sqlite3.Connection) -> None:
            migrate(connection)
            raise sqlite3.OperationalError("test initializer failure")

        with (
            patch.object(
                sqlite_runtime_schema,
                "_migrate_account_session_modes",
                side_effect=migrate_then_fail,
            ),
            self.assertRaisesRegex(sqlite3.OperationalError, "test initializer failure"),
        ):
            SQLiteTaskRepository(self.database)
        columns = self.repository._connection.execute("PRAGMA table_info(account_sessions)")
        self.assertNotIn("persistent", {row["name"] for row in columns})

        self.clock_now[0] = began + timedelta(hours=13)
        with SQLiteTaskRepository(self.database) as reopened:
            self.assertEqual(SCHEMA_VERSION, reopened.schema_version)
            service = AccountService(reopened, clock=lambda: self.clock_now[0])
            api = MediaFlowApi(reopened, account_service=service)
            self.assertEqual(
                401, request(api, "GET", "/api/auth/session", cookie=cookie_for(browser))[0]
            )
            status, session, _ = request(
                api, "GET", "/api/auth/session", cookie=cookie_for(remembered)
            )
            self.assertEqual(200, status, session)
            self.assertEqual(
                (self.clock_now[0] + timedelta(days=7)).isoformat(), session["expiresAt"]
            )
            self.assertEqual(
                remembered.absolute_expires_at.isoformat(), session["absoluteExpiresAt"]
            )

    def test_setup_code_single_use_and_two_codes_create_only_one_admin(self) -> None:
        first, _ = self.service.issue_first_admin_code()
        second, _ = self.service.issue_first_admin_code()
        grant = self.service.bootstrap(
            code=first, username="admin", password="correct-horse", remember=False
        )
        self.assertEqual("admin", grant.account.username)
        with self.assertRaises(AccountAuthenticationError) as used:
            self.service.bootstrap(
                code=first, username="other", password="correct-horse", remember=False
            )
        self.assertEqual("setup_code_invalid", used.exception.code)
        with self.assertRaises(AccountAuthenticationError) as second_code:
            self.service.bootstrap(
                code=second, username="other", password="correct-horse", remember=False
            )
        self.assertEqual("setup_completed", second_code.exception.code)
        self.assertEqual(1, self.repository.count_accounts())
        self.assertEqual(
            ("admin",), tuple(item.username for item in self.repository.list_accounts())
        )

    def test_concurrent_setup_codes_create_exactly_one_first_administrator(self) -> None:
        first, _ = self.service.issue_first_admin_code()
        second, _ = self.service.issue_first_admin_code()
        barrier = threading.Barrier(2)
        results: list[object] = []
        lock = threading.Lock()

        def submit(code: str, username: str) -> None:
            try:
                with SQLiteTaskRepository(self.database) as repository:
                    service = AccountService(repository, clock=lambda: self.clock_now[0])
                    barrier.wait(timeout=5)
                    try:
                        value = service.bootstrap(
                            code=code,
                            username=username,
                            password="correct-horse",
                            remember=False,
                            source_address=f"198.51.100.{10 if username == 'admin' else 11}",
                        )
                    except AccountAuthenticationError as error:
                        value = error
                    with lock:
                        results.append(value)
            except BaseException as error:  # pragma: no cover - diagnostic
                with lock:
                    results.append(error)

        threads = [
            threading.Thread(target=submit, args=(first, "admin")),
            threading.Thread(target=submit, args=(second, "other")),
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
        self.assertFalse(any(thread.is_alive() for thread in threads))
        grants = [item for item in results if not isinstance(item, Exception)]
        failures = [item for item in results if isinstance(item, AccountAuthenticationError)]
        self.assertEqual(1, len(grants), results)
        self.assertEqual(1, len(failures))
        self.assertIn(
            failures[0].code,
            {"setup_completed", "setup_code_invalid"},
            failures[0].code,
        )
        self.assertEqual(1, self.repository.count_accounts())

    def test_expired_code_and_reset_code_are_rejected_without_mutation(self) -> None:
        code, _ = self.service.issue_first_admin_code()
        self.clock_now[0] += timedelta(minutes=16)
        with self.assertRaises(AccountAuthenticationError) as expired:
            self.service.bootstrap(
                code=code, username="admin", password="correct-horse", remember=False
            )
        self.assertEqual("setup_code_expired", expired.exception.code)
        self.assertEqual(0, self.repository.count_accounts())

        self.clock_now[0] = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)
        grant = self._admin()
        reset_code, _ = self.service.issue_reset_code("admin")
        self.clock_now[0] += timedelta(minutes=16)
        status, document, _ = request(
            self.api,
            "POST",
            "/api/auth/reset",
            document={"code": reset_code, "newPassword": "new-correct-horse"},
            origin=ORIGIN,
        )
        self.assertEqual(401, status)
        self.assertEqual("setup_code_expired", document["error"]["code"])
        self.assertIsNotNone(self.service.authenticate(grant.token))

    def test_logout_and_password_change_revoke_server_sessions(self) -> None:
        grant = self._admin()
        cookie = cookie_for(grant)
        status, _, _ = request(self.api, "GET", "/api/tasks", cookie=cookie)
        self.assertEqual(200, status)

        status, document, _ = request(
            self.api,
            "POST",
            "/api/auth/logout",
            document={},
            cookie=cookie,
            origin=ORIGIN,
        )
        self.assertEqual(200, status, document)
        self.assertTrue(document["signedOut"])
        self.assertEqual(401, request(self.api, "GET", "/api/tasks", cookie=cookie)[0])

        first = self.service.login(username="admin", password="correct-horse")
        second = self.service.login(username="admin", password="correct-horse")
        status, document, headers = request(
            self.api,
            "POST",
            "/api/auth/password",
            document={
                "currentPassword": "correct-horse",
                "newPassword": "another-correct-horse",
            },
            cookie=cookie_for(first),
            origin=ORIGIN,
        )
        self.assertEqual(200, status, document)
        self.assertTrue(document["signedOut"])
        self.assertIn("Max-Age=0", set_cookie(headers) or "")
        self.assertIsNone(self.service.authenticate(first.token))
        self.assertIsNone(self.service.authenticate(second.token))
        with self.assertRaises(AccountAuthenticationError):
            self.service.login(username="admin", password="correct-horse")
        self.assertEqual(
            "admin",
            self.service.login(username="admin", password="another-correct-horse").account.username,
        )

    def test_chinese_password_change_uses_utf8_and_revokes_sessions(self) -> None:
        code, _ = self.service.issue_first_admin_code()
        grant = self.service.bootstrap(
            code=code,
            username="admin",
            password="旧密码正确12345",
            remember=False,
        )
        other = self.service.login(username="admin", password="旧密码正确12345")
        status, document, headers = request(
            self.api,
            "POST",
            "/api/auth/password",
            document={
                "currentPassword": "旧密码正确12345",
                "newPassword": "新密码正确67890",
            },
            cookie=cookie_for(grant),
            origin=ORIGIN,
        )
        self.assertEqual(200, status, document)
        self.assertTrue(document["signedOut"])
        self.assertIn("Max-Age=0", set_cookie(headers) or "")
        self.assertIsNone(self.service.authenticate(grant.token))
        self.assertIsNone(self.service.authenticate(other.token))
        with self.assertRaises(AccountAuthenticationError):
            self.service.login(username="admin", password="旧密码正确12345")
        self.assertEqual(
            "admin",
            self.service.login(username="admin", password="新密码正确67890").account.username,
        )

        # Submitting the same non-ASCII value is a bounded input error, never a
        # server failure, and leaves the password and sessions unchanged.
        fresh = self.service.login(username="admin", password="新密码正确67890")
        status, document, _ = request(
            self.api,
            "POST",
            "/api/auth/password",
            document={
                "currentPassword": "新密码正确67890",
                "newPassword": "新密码正确67890",
            },
            cookie=cookie_for(fresh),
            origin=ORIGIN,
        )
        self.assertEqual(422, status, document)
        self.assertEqual("password_unchanged", document["error"]["code"])
        self.assertIsNotNone(self.service.authenticate(fresh.token))

    def test_reset_code_is_bound_and_revokes_only_its_account_sessions(self) -> None:
        admin = self._admin()
        viewer = Account(
            "viewer-id",
            "viewer",
            (ApiRole.VIEWER,),
            True,
            self.clock_now[0],
            self.clock_now[0],
            self.clock_now[0],
        )
        from mediaflow.application.accounts import hash_password

        self.repository.create_account(viewer, hash_password("viewer-password"))
        viewer_grant = self.service.login(username="viewer", password="viewer-password")
        reset_code, _ = self.service.issue_reset_code("admin")
        status, document, _ = request(
            self.api,
            "POST",
            "/api/auth/reset",
            document={"code": reset_code, "newPassword": "reset-admin-password"},
            origin=ORIGIN,
        )
        self.assertEqual(200, status, document)
        self.assertIsNone(self.service.authenticate(admin.token))
        self.assertIsNotNone(self.service.authenticate(viewer_grant.token))
        with self.assertRaises(AccountAuthenticationError):
            self.service.login(username="admin", password="correct-horse")
        self.assertEqual(
            "admin",
            self.service.login(username="admin", password="reset-admin-password").account.username,
        )

    def test_cookie_write_requires_same_origin_and_bearer_is_explicit(self) -> None:
        grant = self._admin()
        cookie = cookie_for(grant)
        status, document, _ = request(
            self.api,
            "POST",
            "/api/tasks",
            document={},
            cookie=cookie,
        )
        self.assertEqual(403, status)
        self.assertEqual("cross_site_write_rejected", document["error"]["code"])

        status, document, _ = request(
            self.api,
            "POST",
            "/api/tasks",
            document={},
            cookie=cookie,
            origin="http://evil.example",
        )
        self.assertEqual(403, status)

        # An explicit Authorization header is authoritative; the retired
        # environment token cannot fall back to the valid browser cookie.
        with patch.dict(os.environ, {"MEDIAFLOW_API_TOKEN": "old-env-token"}, clear=False):
            status, document, _ = request(
                self.api,
                "GET",
                "/api/tasks",
                cookie=cookie,
                authorization="Bearer old-env-token",
            )
        self.assertEqual(401, status)
        self.assertEqual("unauthorized", document["error"]["code"])

    def test_explicit_and_implicit_default_port_work_for_account_writes(self) -> None:
        code, _ = self.service.issue_first_admin_code()
        status, created, _ = request(
            self.api,
            "POST",
            "/api/auth/bootstrap",
            document={"code": code, "username": "admin", "password": "correct-horse"},
            host="nas.local:80",
            origin="http://nas.local",
        )
        self.assertEqual(201, status, created)

        status, logged_in, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            document={"username": "admin", "password": "correct-horse"},
            host="NAS.LOCAL",
            origin="http://nas.local:80",
        )
        self.assertEqual(200, status, logged_in)
        cookie = (set_cookie(headers) or "").split(";", 1)[0]
        self.assertTrue(cookie)

        status, denied, _ = request(
            self.api,
            "POST",
            "/api/auth/tokens",
            document={"name": "wrong-port"},
            cookie=cookie,
            host="nas.local",
            origin="http://nas.local:8080",
        )
        self.assertEqual(403, status, denied)
        self.assertEqual("cross_site_write_rejected", denied["error"]["code"])
        self.assertEqual(
            [],
            request(self.api, "GET", "/api/auth/tokens", cookie=cookie)[1]["items"],
        )

        status, issued, _ = request(
            self.api,
            "POST",
            "/api/auth/tokens",
            document={"name": "monitor"},
            cookie=cookie,
            host="nas.local:80",
            origin="http://nas.local",
        )
        self.assertEqual(201, status, issued)

        status, changed, _ = request(
            self.api,
            "POST",
            "/api/auth/password",
            document={"currentPassword": "correct-horse", "newPassword": "changed-password"},
            cookie=cookie,
            host="nas.local",
            origin="http://nas.local:80",
        )
        self.assertEqual(200, status, changed)

    def test_unknown_username_runs_same_password_derivation_as_wrong_password(self) -> None:
        self._admin()
        costs = []
        responses = []
        for username in ("admin", "unknown"):
            with patch(
                "mediaflow.application.accounts.hashlib.pbkdf2_hmac", wraps=hashlib.pbkdf2_hmac
            ) as derive:
                status, document, headers = request(
                    self.api,
                    "POST",
                    "/api/auth/login",
                    document={"username": username, "password": "wrong-password"},
                    origin=ORIGIN,
                )
                self.assertEqual(401, status, document)
                self.assertEqual("invalid_credentials", document["error"]["code"])
                self.assertIsNone(set_cookie(headers))
                self.assertEqual(1, derive.call_count, username)
                algorithm, password, salt, iterations = derive.call_args.args
                costs.append((algorithm, password, len(salt), iterations))
                responses.append(document)
        self.assertEqual(costs[0], costs[1])
        self.assertEqual(responses[0], responses[1])

    def test_https_cookie_is_secure_and_login_failures_are_rate_limited(self) -> None:
        self._admin()
        for attempt in range(5):
            status, document, _ = request(
                self.api,
                "POST",
                "/api/auth/login",
                document={
                    "username": "admin",
                    "password": f"wrong-{attempt}",
                    "remember": False,
                },
                origin=ORIGIN,
                source="198.51.100.20",
            )
            self.assertEqual(401, status, document)
            self.assertEqual("invalid_credentials", document["error"]["code"])
        status, document, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            document={
                "username": "admin",
                "password": "wrong-again",
                "remember": False,
            },
            origin=ORIGIN,
            source="198.51.100.20",
        )
        self.assertEqual(429, status, document)
        self.assertEqual("too_many_attempts", document["error"]["code"])
        self.assertEqual("900", dict(headers)["Retry-After"])

        status, _, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            document={
                "username": "admin",
                "password": "correct-horse",
                "remember": False,
            },
            origin=ORIGIN,
            source="198.51.100.21",
        )
        self.assertEqual(200, status)
        self.assertNotIn("Secure", set_cookie(headers) or "")
        # The same form over the HTTPS deployment boundary marks the cookie
        # Secure; the server has no TLS listener of its own.
        status, _, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            document={
                "username": "admin",
                "password": "correct-horse",
                "remember": False,
            },
            origin="https://127.0.0.1:8080",
            source="127.0.0.1",
            forwarded_proto="https",
        )
        self.assertEqual(200, status)
        self.assertIn("Secure", set_cookie(headers) or "")
        # A direct public peer cannot obtain the Secure attribute by spoofing a
        # forwarded scheme; only the trusted loopback/private proxy boundary is
        # accepted, and the cookie stays usable on that deployment's HTTP edge.
        status, _, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            document={
                "username": "admin",
                "password": "correct-horse",
                "remember": False,
            },
            origin=ORIGIN,
            source="8.8.8.8",
            forwarded_proto="https",
        )
        self.assertEqual(200, status)
        self.assertNotIn("Secure", set_cookie(headers) or "")

    def test_production_waitress_preserves_forwarded_protocol_for_secure_cookie(self) -> None:
        from mediaflow import production_wsgi

        with patch("waitress.serve") as serve:
            production_wsgi.serve(object(), host="127.0.0.1", port=8080, threads=2)
        self.assertIs(False, serve.call_args.kwargs["clear_untrusted_proxy_headers"])

    def test_session_expiry_after_absolute_boundary_and_audit_has_no_secrets(self) -> None:
        grant = self._admin()
        self.assertIsNotNone(self.service.authenticate(grant.token))
        self.clock_now[0] += timedelta(days=31)
        self.assertIsNone(self.service.authenticate(grant.token))
        status, document, headers = request(self.api, "GET", "/api/tasks", cookie=cookie_for(grant))
        self.assertEqual(401, status)
        self.assertIn("Max-Age=0", set_cookie(headers) or "")

        rows = self.repository.list_account_auth_audit(limit=100)
        self.assertTrue(rows)
        encoded = json.dumps(
            [
                {
                    "action": item.action,
                    "outcome": item.outcome,
                    "detail": item.detail,
                    "source": item.source_address,
                }
                for item in rows
            ]
        )
        self.assertNotIn("correct-horse", encoded)
        self.assertNotIn(grant.token, encoded)
        self.assertNotIn("password", encoded.casefold())

        secret_rows = self.repository._connection.execute(
            "SELECT token_hash, password_hash FROM account_sessions "
            "JOIN accounts ON accounts.account_id = account_sessions.account_id"
        ).fetchall()
        for row in secret_rows:
            self.assertNotEqual(grant.token, row["token_hash"])
            self.assertNotEqual("correct-horse", row["password_hash"])

    def test_first_admin_code_issue_is_audited_and_not_plaintext(self) -> None:
        code, _ = self.service.issue_first_admin_code()
        rows = self.repository._connection.execute(
            "SELECT code_hash FROM account_one_time_codes"
        ).fetchall()
        self.assertEqual(1, len(rows))
        self.assertNotEqual(code, rows[0]["code_hash"])
        audit = self.repository.list_account_auth_audit()
        self.assertIn("first_admin_code_issued", [item.action for item in audit])
        self.assertNotIn(code, json.dumps([item.detail for item in audit]))

    def test_account_service_permission_check_reads_current_database_role(self) -> None:
        admin = self._admin()
        self.assertTrue(
            self.service.has_permission(admin.account.account_id, "manage_configuration")
        )
        self.repository._connection.execute(
            "UPDATE accounts SET roles_json = ? WHERE account_id = ?",
            (json.dumps(["viewer"]), admin.account.account_id),
        )
        self.repository._connection.commit()
        self.assertFalse(
            self.service.has_permission(admin.account.account_id, "manage_configuration")
        )
        self.assertTrue(self.service.has_permission(admin.account.account_id, "read"))
        self.repository._connection.execute(
            "UPDATE accounts SET enabled = 0 WHERE account_id = ?",
            (admin.account.account_id,),
        )
        self.repository._connection.commit()
        self.assertFalse(self.service.has_permission(admin.account.account_id, "read"))

    def test_session_identity_endpoint_returns_account_and_requires_cookie(self) -> None:
        grant = self._admin()
        status, document, _ = request(
            self.api, "GET", "/api/auth/session", cookie=cookie_for(grant)
        )
        self.assertEqual(200, status, document)
        self.assertEqual("admin", document["account"]["username"])
        self.assertNotIn("token", json.dumps(document).lower())
        status, document, _ = request(self.api, "GET", "/api/auth/session")
        self.assertEqual(401, status)
        self.assertEqual("unauthorized", document["error"]["code"])

    def test_api_tokens_issue_defaults_list_and_one_time_plaintext(self) -> None:
        grant = self._admin()
        cookie = cookie_for(grant)
        status, issued, _ = request(
            self.api,
            "POST",
            "/api/auth/tokens",
            document={"name": "monitor"},
            cookie=cookie,
            origin=ORIGIN,
        )
        self.assertEqual(201, status, issued)
        self.assertEqual("monitor", issued["name"])
        self.assertEqual("read_only", issued["scope"])
        self.assertEqual(["read"], issued["permissions"])
        self.assertEqual("active", issued["status"])
        self.assertTrue(issued["plaintextShownOnce"])
        self.assertTrue(issued["token"].startswith("mf_"))
        self.assertGreaterEqual(len(issued["token"]), 40)
        created = datetime.fromisoformat(issued["createdAt"])
        expires = datetime.fromisoformat(issued["expiresAt"])
        self.assertEqual(timedelta(days=90), expires - created)
        self.assertNotIn("tokenHash", issued)
        self.assertNotIn("token_hash", issued)

        status, listing, _ = request(self.api, "GET", "/api/auth/tokens", cookie=cookie)
        self.assertEqual(200, status, listing)
        self.assertEqual(1, len(listing["items"]))
        item = listing["items"][0]
        self.assertEqual(issued["tokenId"], item["tokenId"])
        self.assertEqual("active", item["status"])
        self.assertNotIn("token", item)
        self.assertNotIn(issued["token"], json.dumps(listing))

        # The issued token can use its READ business permission but can never
        # administer credentials itself.
        self.assertEqual(
            request(self.api, "GET", "/api/tasks", authorization=f"Bearer {issued['token']}")[0],
            200,
        )
        status, denied, _ = request(
            self.api,
            "GET",
            "/api/auth/tokens",
            authorization=f"Bearer {issued['token']}",
        )
        self.assertEqual(403, status, denied)

        # Token administration reuses the same-origin write boundary.
        status, rejected, _ = request(
            self.api,
            "POST",
            "/api/auth/tokens",
            document={"name": "cross-site"},
            cookie=cookie,
            origin="http://attacker.invalid",
        )
        self.assertEqual(403, status, rejected)
        self.assertEqual("cross_site_write_rejected", rejected["error"]["code"])

        status, no_cookie, _ = request(self.api, "GET", "/api/auth/tokens")
        self.assertEqual(401, status, no_cookie)

        rows = self.repository.list_account_auth_audit(limit=100)
        issued_rows = [row for row in rows if row.action == "api_token_issued"]
        self.assertEqual(1, len(issued_rows))
        self.assertEqual(grant.account.account_id, issued_rows[0].account_id)
        self.assertIn(issued["tokenId"], issued_rows[0].detail or "")
        self.assertNotIn(issued["token"], json.dumps([row.detail for row in rows]))
        token_rows = self.repository._connection.execute(
            "SELECT token_hash FROM api_tokens"
        ).fetchall()
        self.assertEqual(1, len(token_rows))
        self.assertNotEqual(issued["token"], token_rows[0]["token_hash"])
        self.assertNotIn(issued["token"], self.database.read_bytes().decode("latin-1"))

    def test_read_only_token_task_read_is_audited_under_its_stable_identity(self) -> None:
        grant = self._admin()
        cookie = cookie_for(grant)
        status, issued, _ = request(
            self.api,
            "POST",
            "/api/auth/tokens",
            document={"name": "monitor"},
            cookie=cookie,
            origin=ORIGIN,
        )
        self.assertEqual(201, status, issued)

        # The fresh script identity calls only the documented read entry once.
        self.assertEqual(
            request(self.api, "GET", "/api/tasks", authorization=f"Bearer {issued['token']}")[0],
            200,
        )

        status, audit, _ = request(self.api, "GET", "/api/security-audit", cookie=cookie)
        self.assertEqual(200, status, audit)
        token_rows = [item for item in audit["items"] if item["principal_id"] == issued["tokenId"]]
        self.assertTrue(token_rows, "the successful token read left no audit evidence")
        for item in token_rows:
            self.assertEqual("GET", item["method"])
            self.assertEqual("/api/tasks", item["route"])
            self.assertEqual("request", item["action"])
        self.assertEqual(
            {("started", 0), ("allowed", 200)},
            {(item["outcome"], item["http_status"]) for item in token_rows},
        )
        self.assertEqual(
            {issued["tokenId"]},
            {
                item["principal_id"]
                for item in audit["items"]
                if item["method"] == "GET" and item["route"] == "/api/tasks"
            },
        )
        self.assertNotIn(issued["token"], json.dumps(audit))

        # The operational token list still reports the same use.
        status, listing, _ = request(self.api, "GET", "/api/auth/tokens", cookie=cookie)
        self.assertEqual(200, status, listing)
        self.assertIsNotNone(listing["items"][0]["lastUsedAt"])

    def test_api_tokens_permissions_expiry_revocation_and_authorization_precedence(self) -> None:
        grant = self._admin()
        cookie = cookie_for(grant)
        read_token = request(
            self.api,
            "POST",
            "/api/auth/tokens",
            document={"name": "monitor", "scope": "read_only", "expiresInDays": 30},
            cookie=cookie,
            origin=ORIGIN,
        )[1]
        status, admin_token, _ = request(
            self.api,
            "POST",
            "/api/auth/tokens",
            document={"name": "organize", "scope": "admin", "expiresInDays": 30},
            cookie=cookie,
            origin=ORIGIN,
        )
        self.assertEqual(201, status, admin_token)
        self.assertEqual("admin", admin_token["scope"])
        self.assertEqual(
            ROLE_PERMISSIONS[ApiRole.ADMIN],
            set(admin_token["permissions"]),
        )

        for token in (read_token, admin_token):
            bearer = f"Bearer {token['token']}"
            self.assertEqual(request(self.api, "GET", "/api/tasks", authorization=bearer)[0], 200)
            for method, path, body in (
                ("GET", "/api/auth/tokens", None),
                ("POST", "/api/auth/tokens", {"name": "forbidden"}),
                ("POST", f"/api/auth/tokens/{token['tokenId']}/revoke", {}),
            ):
                with self.subTest(method=method, path=path, scope=token["scope"]):
                    self.assertEqual(
                        request(
                            self.api,
                            method,
                            path,
                            document=body,
                            cookie=cookie,
                            origin=ORIGIN,
                            authorization=bearer,
                        )[0],
                        403,
                    )
            self.assertEqual(
                request(self.api, "GET", "/api/auth/session", authorization=bearer)[0], 401
            )
            self.assertEqual(
                request(
                    self.api,
                    "POST",
                    "/api/auth/password",
                    document={"currentPassword": "correct-horse", "newPassword": "second-horse"},
                    origin=ORIGIN,
                    authorization=bearer,
                )[0],
                401,
            )

        for invalid in (
            {"scope": "read_and_analysis"},
            {"scope": "unknown"},
            {"scope": 1},
            {"permissions": ["read"]},
            {"expiresInDays": 0},
            {"name": "  "},
        ):
            with self.subTest(invalid=invalid):
                status, refused, _ = request(
                    self.api,
                    "POST",
                    "/api/auth/tokens",
                    document={"name": "invalid", **invalid},
                    cookie=cookie,
                    origin=ORIGIN,
                )
                self.assertEqual(400, status, refused)
        listing = request(self.api, "GET", "/api/auth/tokens", cookie=cookie)[1]
        self.assertEqual({"read_only", "admin"}, {item["scope"] for item in listing["items"]})
        self.assertEqual(2, len(listing["items"]))

        with patch.object(
            self.api._api_tokens, "_clock", return_value=datetime.now(UTC) - timedelta(days=2)
        ):
            status, expired, _ = request(
                self.api,
                "POST",
                "/api/auth/tokens",
                document={"name": "expired-admin", "scope": "admin", "expiresInDays": 1},
                cookie=cookie,
                origin=ORIGIN,
            )
        self.assertEqual(201, status, expired)
        self.assertEqual(
            request(
                self.api,
                "GET",
                "/api/tasks",
                authorization=f"Bearer {expired['token']}",
                cookie=cookie,
            )[0],
            401,
        )

        status, revoked, _ = request(
            self.api,
            "POST",
            f"/api/auth/tokens/{read_token['tokenId']}/revoke",
            document={},
            cookie=cookie,
            origin=ORIGIN,
        )
        self.assertEqual(200, status, revoked)
        self.assertEqual("revoked", revoked["status"])
        self.assertIsNotNone(revoked["revokedAt"])
        self.assertEqual(
            request(
                self.api,
                "GET",
                "/api/tasks",
                authorization=f"Bearer {read_token['token']}",
            )[0],
            401,
        )
        self.assertEqual(
            request(
                self.api,
                "GET",
                "/api/tasks",
                authorization=f"Bearer {admin_token['token']}",
            )[0],
            200,
        )
        status, listing, _ = request(self.api, "GET", "/api/auth/tokens", cookie=cookie)
        statuses = {item["name"]: item["status"] for item in listing["items"]}
        self.assertEqual("revoked", statuses["monitor"])
        self.assertEqual("active", statuses["organize"])
        self.assertEqual("expired", statuses["expired-admin"])

        # An explicit invalid Authorization header is authoritative even when a
        # valid browser cookie is also present.
        for header in (f"Bearer {read_token['token']}", "Bearer mf_invalid", ""):
            status, denied, _ = request(
                self.api,
                "GET",
                "/api/tasks",
                cookie=cookie,
                authorization=header,
            )
            self.assertEqual(401, status, denied)
        self.assertEqual(
            request(self.api, "GET", "/api/tasks", cookie=cookie)[0],
            200,
        )

        # Audit distinguishes the administrator and each stable token identity.
        audit = self.repository.list_security_audit(limit=500)
        token_principals = {item.principal_id for item in audit}
        self.assertIn(grant.account.account_id, token_principals)
        self.assertIn(read_token["tokenId"], token_principals)
        self.assertIn(admin_token["tokenId"], token_principals)
        encoded = json.dumps(
            [
                {
                    "principal": item.principal_id,
                    "route": item.route,
                    "action": item.action,
                    "outcome": item.outcome,
                }
                for item in audit
            ]
        )
        self.assertNotIn(read_token["token"], encoded)
        self.assertNotIn(admin_token["token"], encoded)

    def test_api_tokens_survive_same_version_reopen_and_revocation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                accounts = AccountService(repository)
                code, _ = accounts.issue_first_admin_code()
                grant = accounts.bootstrap(
                    code=code,
                    username="admin",
                    password="correct-horse",
                    remember=False,
                )
                tokens = ApiTokenService(repository)
                token = tokens.issue(
                    account_id=grant.account.account_id,
                    name="monitor",
                    scope="read_only",
                )
                token_id = token.record.token_id
            with SQLiteTaskRepository(database) as reopened:
                self.assertEqual(SCHEMA_VERSION, reopened.schema_version)
                service = AccountService(reopened)
                api = MediaFlowApi(reopened, account_service=service)
                self.assertEqual(
                    request(
                        api,
                        "GET",
                        "/api/tasks",
                        authorization=f"Bearer {token.token}",
                    )[0],
                    200,
                )
                self.assertEqual(
                    [item.token_id for item in reopened.list_api_tokens(grant.account.account_id)],
                    [token_id],
                )
                ApiTokenService(reopened).revoke(token_id, account_id=grant.account.account_id)
            with SQLiteTaskRepository(database) as reopened:
                api = MediaFlowApi(reopened, account_service=AccountService(reopened))
                self.assertEqual(
                    request(
                        api,
                        "GET",
                        "/api/tasks",
                        authorization=f"Bearer {token.token}",
                    )[0],
                    401,
                )
                record = reopened.get_api_token(token_id)
                self.assertIsNotNone(record)
                self.assertIsNotNone(record.revoked_at)

    def test_schema_is_current_and_account_tables_are_separate_from_business_rows(self) -> None:
        self.assertEqual(SCHEMA_VERSION, self.repository.schema_version)
        tables = {
            row[0]
            for row in self.repository._connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        self.assertTrue(
            {
                "accounts",
                "account_sessions",
                "account_one_time_codes",
                "account_auth_audit",
                "api_tokens",
            }
            <= tables
        )
        self.assertEqual((), self.repository.list_tasks())


if __name__ == "__main__":
    unittest.main()
