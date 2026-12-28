from __future__ import annotations

import multiprocessing
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.accounts import AccountService, verify_password
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_web_account_auth import ORIGIN, cookie_for, request, set_cookie


def _login_in_process(database, now, source, statuses, entered=None, release=None) -> None:
    def verify_after_release(password, stored_hash):
        entered.set()
        if not release.wait(20):
            raise RuntimeError("credential verification was not released")
        return verify_password(password, stored_hash)

    with SQLiteTaskRepository(database) as repository:
        api = MediaFlowApi(
            repository, account_service=AccountService(repository, clock=lambda: now)
        )
        with patch(
            "mediaflow.application.accounts.verify_password",
            verify_after_release if entered is not None else verify_password,
        ):
            status, _, _ = request(
                api,
                "POST",
                "/api/auth/login",
                document={"username": "admin", "password": "wrong-password"},
                source=source,
            )
        statuses.put(status)


class AccountRateLimitTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name, "runtime.sqlite3")
        repository = SQLiteTaskRepository(self.database)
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

    def test_success_does_not_clear_other_in_flight_attempts(self) -> None:
        source = "192.0.2.1"
        with SQLiteTaskRepository(self.database) as other:
            pending = other.reserve_authentication_attempt(
                "login",
                self.grant.account.account_id,
                source,
                now=self.now,
                expires_at=self.now + timedelta(minutes=15),
                attempt_limit=5,
                bucket_limit=2,
            )
            self.assertIsNotNone(pending)
            self.assertEqual(401, self.login(source))
            self.assertEqual(200, self.login(source, "correct-password"))
            for _ in range(4):
                self.assertEqual(401, self.login(source))
            self.assertEqual(429, self.login(source))
            other.finish_authentication_attempt(pending)
        self.assertEqual(200, self.login(source, "correct-password"))

    def test_saturation_preserves_existing_throttles_and_reclaims_expired_sources(self) -> None:
        first, second, third = "192.0.2.1", "192.0.2.2", "192.0.2.3"
        for _ in range(5):
            self.assertEqual(401, self.login(first))
        self.now += timedelta(minutes=1)
        self.assertEqual(401, self.login(second))
        for index in range(3, 10):
            self.assertEqual(429, self.login(f"192.0.2.{index}"))
        self.assertEqual(429, self.login(first, "correct-password"))
        self.assertEqual(200, self.login(second, "correct-password"))
        self.assertEqual(401, self.login(third))
        self.assertEqual(429, self.login(first))

        self.now += timedelta(minutes=14, seconds=1)
        self.assertEqual(200, self.login("192.0.2.4", "correct-password"))
        self.assertEqual(200, self.login(first, "correct-password"))
        self.assertEqual(401, self.login(third))

    def test_api_processes_share_in_flight_and_failed_attempts(self) -> None:
        source = "192.0.2.1"
        for _ in range(4):
            self.assertEqual(401, self.login(source))
        context = multiprocessing.get_context("spawn")
        statuses = context.Queue()
        self.addCleanup(statuses.close)
        entered, release = context.Event(), context.Event()

        def start_login(*gate):
            process = context.Process(
                target=_login_in_process, args=(self.database, self.now, source, statuses, *gate)
            )
            process.start()
            self.addCleanup(process.close)
            self.addCleanup(process.join, 5)
            self.addCleanup(lambda: process.terminate() if process.is_alive() else None)
            return process

        first = start_login(entered, release)
        try:
            self.assertTrue(entered.wait(10))
            second = start_login()
            self.assertEqual(429, statuses.get(timeout=10))
            second.join(10)
            self.assertEqual(0, second.exitcode)
        finally:
            release.set()
        self.assertEqual(401, statuses.get(timeout=10))
        first.join(10)
        self.assertEqual(0, first.exitcode)

        restarted = start_login()
        self.assertEqual(429, statuses.get(timeout=10))
        restarted.join(10)
        self.assertEqual(0, restarted.exitcode)
        self.now += timedelta(minutes=15, seconds=1)
        self.assertEqual(200, self.login(source, "correct-password"))

    def test_reset_limit_survives_reopen_and_invalid_input_does_not_spend_it(self) -> None:
        source = "192.0.2.1"
        code, _ = self.accounts.issue_reset_code("admin")

        def reset(api, code):
            status, _, _ = request(
                api,
                "POST",
                "/api/auth/reset",
                document={"code": code, "newPassword": "replacement-password"},
                source=source,
            )
            return status

        self.assertEqual(422, reset(self.api, ""))
        for _ in range(5):
            self.assertEqual(401, reset(self.api, "incorrect-code"))
        with SQLiteTaskRepository(self.database) as reopened:
            api = MediaFlowApi(
                reopened, account_service=AccountService(reopened, clock=lambda: self.now)
            )
            self.assertEqual(429, reset(api, code))
            self.assertEqual(200, self.login(source, "correct-password"))
            self.now += timedelta(minutes=15, seconds=1)
            code, _ = self.accounts.issue_reset_code("admin")
            self.assertEqual(200, reset(api, code))

    def test_existing_current_store_adds_attempts_without_changing_accounts(self) -> None:
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("DROP TABLE account_auth_attempts")
        with SQLiteTaskRepository(self.database) as reopened:
            api = MediaFlowApi(
                reopened, account_service=AccountService(reopened, clock=lambda: self.now)
            )
            status, _, _ = request(api, "GET", "/api/auth/session", cookie=cookie_for(self.grant))
            self.assertEqual(200, status)
            status, _, _ = request(
                api,
                "POST",
                "/api/auth/login",
                document={"username": "admin", "password": "correct-password"},
            )
            self.assertEqual(200, status)

    def test_failed_counter_settlement_rolls_back_session_and_audit(self) -> None:
        source = "192.0.2.1"
        self.assertEqual(401, self.login(source))
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute(
                """
                CREATE TRIGGER reject_rate_clear BEFORE DELETE ON account_auth_attempts
                WHEN OLD.failed = 1 BEGIN SELECT RAISE(ABORT, 'rate clear failed'); END
                """
            )
            with self.assertRaises(sqlite3.IntegrityError):
                self.accounts.login(
                    username="admin", password="correct-password", source_address=source
                )
            self.assertEqual(
                1, connection.execute("SELECT COUNT(*) FROM account_sessions").fetchone()[0]
            )
            self.assertEqual(
                0,
                connection.execute(
                    "SELECT COUNT(*) FROM account_auth_audit WHERE action = 'login'"
                ).fetchone()[0],
            )
            connection.execute("DROP TRIGGER reject_rate_clear")
        # An interrupted attempt still occupies a slot until expiry.
        for _ in range(3):
            self.assertEqual(401, self.login(source))
        self.assertEqual(429, self.login(source))
        self.now += timedelta(minutes=15, seconds=1)
        self.assertEqual(200, self.login(source, "correct-password"))
