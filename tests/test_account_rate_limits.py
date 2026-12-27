from __future__ import annotations

import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.accounts import AccountService
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_web_account_auth import ORIGIN, request, set_cookie


class AccountRateLimitTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        repository = SQLiteTaskRepository(Path(directory.name, "runtime.sqlite3"))
        self.addCleanup(repository.close)
        self.now = datetime(2026, 1, 1, tzinfo=UTC)
        self.accounts = AccountService(repository, clock=lambda: self.now)
        code, _ = self.accounts.issue_first_admin_code()
        self.accounts.bootstrap(code=code, username="admin", password="correct-password")
        self.api = MediaFlowApi(repository, account_service=self.accounts)
        maximum = patch("mediaflow.application.accounts._RATE_SOURCE_LIMIT", 2)
        maximum.start()
        self.addCleanup(maximum.stop)

    def login(self, source: str, password: str = "wrong-password") -> int:
        status, _, headers = request(
            self.api,
            "POST",
            "/api/auth/login",
            document={"username": "admin", "password": password},
            origin=ORIGIN,
            source=source,
        )
        self.assertEqual(status == 200, set_cookie(headers) is not None)
        return status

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
        self.assertEqual({third}, self.accounts._failures["login"].keys())
