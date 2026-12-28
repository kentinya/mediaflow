from __future__ import annotations

import json
import os
import tempfile
import threading
import unittest
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

from waitress import create_server

from mediaflow.application.accounts import AccountService
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.authentication_routes import same_origin_request
from mediaflow.interfaces.service_api import MediaFlowApi
from mediaflow.production_wsgi import serve


class ProductionProxyAuthTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repository = SQLiteTaskRepository(Path(directory.name, "runtime.sqlite3"))
        self.addCleanup(self.repository.close)
        accounts = AccountService(self.repository)
        code, _ = accounts.issue_first_admin_code()
        accounts.bootstrap(code=code, username="admin", password="correct-horse")

    def _listen(self, trusted_proxy: str) -> int:
        app = MediaFlowApi(self.repository, account_service=AccountService(self.repository))
        listeners = []

        def start(application, **options) -> None:
            options.update(port=0, asyncore_loop_timeout=0.1)
            listeners.append(create_server(application, **options))

        with (
            patch.dict(os.environ, {"MEDIAFLOW_API_TRUSTED_PROXY": trusted_proxy}),
            patch("waitress.serve", side_effect=start),
        ):
            serve(app, host="127.0.0.1", port=8080, threads=2)
        server = listeners[0]
        thread = threading.Thread(target=server.run, daemon=True)
        self.addCleanup(thread.join, 5)
        self.addCleanup(server.close)
        self.addCleanup(server.task_dispatcher.shutdown)
        thread.start()
        return int(server.effective_port)

    def _login(
        self,
        port: int,
        forwarded_for: str,
        *,
        password: str = "wrong-password",
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict, str | None]:
        with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as connection:
            connection.request(
                "POST",
                "/api/auth/login",
                json.dumps({"username": "admin", "password": password}),
                headers={
                    "Content-Type": "application/json",
                    "X-Forwarded-For": forwarded_for,
                    "X-Forwarded-Proto": "https",
                    **(headers or {}),
                },
            )
            response = connection.getresponse()
            return response.status, json.loads(response.read()), response.getheader("Set-Cookie")

    def test_trusted_proxy_preserves_independent_client_limits_and_secure_cookie(self) -> None:
        port = self._listen("127.0.0.1")
        limited_client = "198.51.100.20"
        for _ in range(5):
            status, body, _ = self._login(port, limited_client)
            self.assertEqual(401, status)
            self.assertEqual("invalid_credentials", body["error"]["code"])

        status, body, cookie = self._login(port, limited_client, password="correct-horse")
        self.assertEqual(429, status)
        self.assertEqual("too_many_attempts", body["error"]["code"])
        self.assertIsNone(cookie)

        other_client = "2001:db8::24"
        status, body, cookie = self._login(port, other_client, password="correct-horse")
        self.assertEqual(200, status, body)
        self.assertIn("; Secure", cookie or "")
        self.assertIn(
            other_client,
            [row.source_address for row in self.repository.list_account_auth_audit()],
        )

    def test_browser_writes_follow_the_public_authority_not_the_listener_port(self) -> None:
        for proxy, proto, host, origin in (
            ("", "http", "nas.local:8080", "http://nas.local:8080"),
            ("", "https", "nas.local:8443", "https://nas.local:8443"),
            ("127.0.0.1", "http", "nas.local:80", "http://nas.local"),
            ("127.0.0.1", "https", "nas.local", "https://nas.local:443"),
        ):
            with self.subTest(proxy=proxy, host=host):
                listening_port = self._listen(proxy)
                status, body, cookie = self._login(
                    listening_port,
                    "8.8.8.8",
                    password="correct-horse",
                    headers={"Host": host, "Origin": origin, "X-Forwarded-Proto": proto},
                )
                self.assertEqual(200, status, body)
                self.assertIsNotNone(cookie)
                self.assertEqual(proto == "https", "; Secure" in (cookie or ""))

    def test_proxy_headers_do_not_replace_the_public_host_or_untrusted_scheme(self) -> None:
        port = self._listen("127.0.0.2")
        for origin, expected in (
            ("http://nas.local", 200),
            ("https://nas.local", 403),
            ("http://other.local", 403),
            ("http://nas.local:8080", 403),
        ):
            with self.subTest(origin=origin):
                status, body, cookie = self._login(
                    port,
                    "198.51.100.20",
                    password="correct-horse",
                    headers={
                        "Host": "nas.local:80",
                        "Origin": origin,
                        "X-Forwarded-Host": "other.local",
                    },
                )
                self.assertEqual(expected, status, body)
                if expected == 403:
                    self.assertEqual("cross_site_write_rejected", body["error"]["code"])
                    self.assertIsNone(cookie)

    def test_untrusted_forwarded_addresses_do_not_change_direct_client_limit(self) -> None:
        for trusted_proxy in ("", "127.0.0.2"):
            with self.subTest(trusted_proxy=trusted_proxy):
                port = self._listen(trusted_proxy)
                for _ in range(5):
                    self.assertEqual(401, self._login(port, "198.51.100.20")[0])
                status, body, cookie = self._login(port, "2001:db8::24", password="correct-horse")
                self.assertEqual(429, status)
                self.assertEqual("too_many_attempts", body["error"]["code"])
                self.assertIsNone(cookie)

    def test_invalid_proxy_configuration_never_starts_the_listener(self) -> None:
        for value in ("*", "127.0.0.0/8", "127.0.0.1,127.0.0.2", "localhost"):
            with (
                self.subTest(value=value),
                patch.dict(os.environ, {"MEDIAFLOW_API_TRUSTED_PROXY": value}),
                patch("waitress.serve") as waiter,
            ):
                with self.assertRaisesRegex(ValueError, "MEDIAFLOW_API_TRUSTED_PROXY"):
                    serve(object(), host="127.0.0.1", port=8080)
                waiter.assert_not_called()


class SameOriginRequestTests(unittest.TestCase):
    def test_ipv6_and_referer_use_the_same_origin_rules(self) -> None:
        environ = {
            "HTTP_HOST": "[2001:DB8::1]:443",
            "HTTP_REFERER": "https://[2001:db8:0:0::1]/configuration?panel=tokens",
            "wsgi.url_scheme": "https",
        }
        self.assertTrue(same_origin_request(environ))
        # A supplied Origin must agree even if the Referer is otherwise valid.
        self.assertFalse(same_origin_request({**environ, "HTTP_ORIGIN": "null"}))

    def test_missing_or_malformed_authority_is_rejected(self) -> None:
        for host, origin in (
            (None, "http://nas.local"),
            ("nas.local", "http://nas.local:"),
            ("nas.local", "http://nas.local:99999"),
            ("nas.local:", "http://nas.local"),
            ("nas.local/configuration", "http://nas.local"),
            ("nas.local", "http://nas.local/configuration"),
            ("nas.local", "http://user@nas.local"),
            ("nas.local", "http://nas.\tlocal"),
            ("[::1]extra", "http://[::1]"),
        ):
            with self.subTest(host=host, origin=origin):
                self.assertFalse(
                    same_origin_request(
                        {
                            "HTTP_HOST": host,
                            "HTTP_ORIGIN": origin,
                            "HTTP_X_FORWARDED_HOST": "nas.local",
                            "SERVER_NAME": "nas.local",
                            "wsgi.url_scheme": "http",
                        }
                    )
                )
