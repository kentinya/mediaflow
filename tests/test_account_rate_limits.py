from __future__ import annotations

import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.accounts import AccountService
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_web_account_auth import ORIGIN, cookie_for, request, set_cookie


class AccountRateLimitTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        repository = SQLiteTaskRepository(Path(directory.name, "runtime.sqlite3"))
        self.addCleanup(repository.close)
        self.now = datetime(2026, 1, 1, tzinfo=UTC)
        self.accounts = AccountService(repository, clock=lambda: self.now)
        code, _ = self.accounts.issue_first_admin_code()
        self.grant = self.accounts.bootstrap(
            code=code, username="admin", password="correct-password"
        )
        self.api = MediaFlowApi(repository, account_service=self.accounts)
        maximum = patch("mediaflow.application.accounts._RATE_SOURCE_LIMIT", 2)
        maximum.start()
        self.addCleanup(maximum.stop)

    def login(
        self,
        source: str,
        password: str = "wrong-password",
        *,
        username: str = "admin",
    ) -> int:
        status, document, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            document={"username": username, "password": password},
            origin=ORIGIN,
            source=source,
        )
        self.assertEqual(status == 200, set_cookie(headers) is not None)
        if status in {401, 429}:
            self.assertEqual(
                "too_many_attempts" if status == 429 else "invalid_credentials",
                document["error"]["code"],
            )
        return status

    def test_unknown_names_share_bounded_source_budget_separate_from_admin(self) -> None:
        first, second, third = "192.0.2.1", "192.0.2.2", "192.0.2.3"
        for index in range(5):
            self.assertEqual(401, self.login(first, username=f"unknown-{index}"))
        self.assertEqual(429, self.login(first, username="another-name"))
        self.assertEqual(401, self.login(second, username="another-name"))
        self.assertEqual(429, self.login(third, username="another-name"))

        self.assertEqual(200, self.login(first, "correct-password"))
        self.assertEqual(200, self.login(third, "correct-password"))
        self.assertEqual(429, self.login(first, username="another-name"))
        self.assertEqual(429, self.login(third, username="another-name"))

    def test_admin_aliases_share_a_budget_without_expiring_an_existing_session(self) -> None:
        first, second = "192.0.2.1", "192.0.2.2"
        for username in ("Admin", "ADMIN", "admin", " Admin ", "aDmIn"):
            self.assertEqual(401, self.login(first, username=username))
        self.assertEqual(429, self.login(first, "correct-password"))
        self.assertEqual(200, self.login(second, "correct-password"))
        self.assertEqual(429, self.login(first, "correct-password"))

        status, _, _ = request(
            self.api, "GET", "/api/auth/session", cookie=cookie_for(self.grant), source=first
        )
        self.assertEqual(200, status)

    def test_success_clears_previous_failures_for_that_account_and_source(self) -> None:
        source = "192.0.2.1"
        for _ in range(4):
            self.assertEqual(401, self.login(source))
        self.assertEqual(200, self.login(source, "correct-password"))
        for _ in range(5):
            self.assertEqual(401, self.login(source))
        self.assertEqual(429, self.login(source, "correct-password"))

    def test_saturation_preserves_existing_throttles_and_reclaims_expired_sources(self) -> None:
        first, second, third = "192.0.2.1", "192.0.2.2", "192.0.2.3"
        for _ in range(5):
            self.assertEqual(401, self.login(first))
        self.now += timedelta(minutes=1)
        self.assertEqual(401, self.login(second))
        for index in range(3, 10):
            self.assertEqual(429, self.login(f"192.0.2.{index}"))
        self.assertEqual(2, len(self.accounts._failures["login"]))
        self.assertEqual(429, self.login(first, "correct-password"))
        self.assertEqual(200, self.login(second, "correct-password"))
        self.assertEqual(401, self.login(third))
        self.assertEqual(429, self.login(first))

        self.now += timedelta(minutes=14, seconds=1)
        self.assertEqual(200, self.login("192.0.2.4", "correct-password"))
        self.assertEqual(
            {(self.grant.account.account_id, third)}, self.accounts._failures["login"].keys()
        )
