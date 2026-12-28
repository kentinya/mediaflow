"""Production API retention over an isolated managed SQLite runtime."""

from __future__ import annotations

import sqlite3
import threading
import time
from datetime import UTC, datetime, timedelta, timezone
from unittest.mock import patch

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.operational_log_retention import prune_active_operational_logs
from mediaflow.application.security_audit_retention import prune_expired_security_audit
from mediaflow.domain.accounts import AccountAuditRecord
from mediaflow.domain.configuration_management import RuntimeSnapshotUnavailable
from mediaflow.domain.logging import LogLevel, OperationalLogRecord
from mediaflow.domain.security import ApiRole, SecurityAuditRecord
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from tests.account_fixtures import AccountSessions
from tests.test_resident_services import ResidentDeploymentFixture
from tests.test_web_account_auth import request


def security_event(audit_id: str, occurred_at: datetime) -> SecurityAuditRecord:
    return SecurityAuditRecord(
        audit_id,
        occurred_at,
        "admin",
        "POST",
        "/api/configuration/publish",
        "configuration",
        "allowed",
        200,
        "request-" + audit_id,
    )


class OperationalLogRetentionTests(ResidentDeploymentFixture):
    def _seed_logs(self, ages: dict[str, int]) -> None:
        now = datetime.now(UTC)
        with SQLiteTaskRepository(self.database) as repository:
            for log_id, days in ages.items():
                repository.append_operational_log(
                    OperationalLogRecord(
                        log_id,
                        now - timedelta(days=days),
                        LogLevel.INFO,
                        "worker",
                        "scan.completed",
                    )
                )

    def _log_ids(self) -> tuple[str, ...]:
        with SQLiteTaskRepository(self.database, read_only=True) as repository:
            return tuple(log.log_id for log in repository.list_operational_logs(limit=10))

    def _audit_ids(self) -> tuple[str, ...]:
        with SQLiteTaskRepository(self.database, read_only=True) as repository:
            return tuple(row.audit_id for row in repository.list_security_audit(limit=10))

    def _wait_for_ids(self, read, expected: tuple[str, ...]) -> None:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if read() == expected:
                return
            time.sleep(0.02)
        self.assertEqual(read(), expected)

    def _wait_for_logs(self, expected: tuple[str, ...]) -> None:
        self._wait_for_ids(self._log_ids, expected)

    def _serve_with_background_maintenance(self, serve) -> None:
        # Only the blocking listener and the configured wait intervals are replaced.
        with (
            patch("mediaflow.production_wsgi.serve", side_effect=serve) as listener,
            patch("mediaflow.resident_entry._API_HEARTBEAT_SECONDS", 0.05),
            patch("mediaflow.resident_entry._API_RETENTION_SECONDS", 0.2),
        ):
            code, _, err = self.service("api")
        self.assertEqual(code, 0, msg=err)
        listener.assert_called_once()

    def test_idle_production_api_applies_new_limits_and_preserves_audit(self) -> None:
        self.publish_first_draft(self.empty_baseline())
        self._seed_logs({"newest": 1, "next": 2, "overflow": 3, "expires": 8, "expired": 31})
        audit = security_event("audit", datetime.now(UTC) - timedelta(days=89))
        with SQLiteTaskRepository(self.database) as repository:
            repository.append_security_audit(audit)

        def serve(app, **_listener):
            # No API traffic, new log writes, or Worker/Scheduler required.
            self._wait_for_logs(("newest", "next", "overflow", "expires"))

            self.publish_successor(
                lambda document: document["operationalLogging"].update(
                    enabled=False, retentionDays=7
                )
            )
            self._wait_for_logs(("newest", "next", "overflow"))
            self.publish_successor(
                lambda document: document["operationalLogging"].update(maximumRecords=2)
            )
            self._wait_for_logs(("newest", "next"))

            with SQLiteTaskRepository(self.database) as repository:
                accounts = AccountSessions(repository)
                accounts.add("admin", (ApiRole.ADMIN,))
                cookie = accounts.cookie("admin")
            status, body, _ = request(app, "GET", "/api/security-audit", cookie=cookie)
            self.assertEqual(status, 200, body)
            self.assertIn(audit.audit_id, {item["audit_id"] for item in body["items"]})

        self._serve_with_background_maintenance(serve)
        with SQLiteTaskRepository(self.database, read_only=True) as repository:
            self.assertIn(audit, repository.list_security_audit(limit=20))
            self.assertEqual(repository.list_tasks(), ())

    def test_failed_pass_rolls_back_and_the_resident_retries(self) -> None:
        self.publish_first_draft(self.empty_baseline())
        self.publish_successor(
            lambda document: document["operationalLogging"].update(
                retentionDays=7, maximumRecords=1
            )
        )
        self._seed_logs({"newest": 1, "overflow": 2, "expired": 30})
        with SQLiteTaskRepository(self.database) as repository:
            repository.append_security_audit(
                security_event("expired-security", datetime.now(UTC) - timedelta(days=91))
            )
            repository._connection.execute(
                """
                CREATE TRIGGER test_reject_count_prune
                BEFORE DELETE ON operational_logs
                WHEN OLD.log_id = 'overflow'
                BEGIN
                    SELECT RAISE(ABORT, 'private_diagnostic');
                END
                """
            )

        failed = threading.Event()

        def observe_failure(*args):
            try:
                prune_active_operational_logs(*args)
            except sqlite3.IntegrityError:
                failed.set()
                raise

        def serve(_app, **_listener):
            self.assertTrue(failed.wait(10), "the resident never attempted pruning")
            self.assertEqual(self._log_ids(), ("newest", "overflow", "expired"))
            self.assertEqual(self._audit_ids(), ())
            with SQLiteTaskRepository(self.database) as repository:
                repository._connection.execute("DROP TRIGGER test_reject_count_prune")
            self._wait_for_logs(("newest",))

        with (
            self.assertLogs("mediaflow.resident_entry", level="WARNING") as warnings,
            patch(
                "mediaflow.resident_entry.prune_active_operational_logs",
                side_effect=observe_failure,
            ),
        ):
            self._serve_with_background_maintenance(serve)
        self.assertIn("Operational log retention could not run", "\n".join(warnings.output))
        self.assertNotIn("private_diagnostic", "\n".join(warnings.output))

    def test_security_audit_failure_rolls_back_and_other_retention_continues(self) -> None:
        active_id = self.publish_first_draft(self.empty_baseline())
        self._seed_logs({"expired-log": 31})
        now = datetime.now(UTC)
        recent = security_event("recent", now - timedelta(days=89))
        account_history = AccountAuditRecord(
            "account-audit", now - timedelta(days=100), None, "login", "denied", None
        )
        with SQLiteConfigurationRepository(self.database) as configuration:
            configuration_history = configuration.list_revision_audits(active_id)
        self.assertTrue(configuration_history)
        with SQLiteTaskRepository(self.database) as repository:
            for record in (
                recent,
                security_event("expired", now - timedelta(days=91)),
                security_event("blocked", now - timedelta(days=92)),
            ):
                repository.append_security_audit(record)
            repository.append_account_audit(account_history)
            repository._connection.execute(
                """
                CREATE TRIGGER reject_security_prune
                AFTER DELETE ON security_audit
                WHEN OLD.audit_id = 'blocked'
                BEGIN
                    SELECT RAISE(FAIL, 'private_security_diagnostic');
                END
                """
            )
        failed = threading.Event()

        def observe_failure(repository):
            try:
                prune_expired_security_audit(repository)
            except sqlite3.IntegrityError:
                failed.set()
                raise

        def serve(_app, **_listener):
            self.assertTrue(failed.wait(10), "the resident never attempted audit retention")
            self.assertEqual(self._audit_ids(), ("recent", "expired", "blocked"))
            self._wait_for_logs(())
            with SQLiteTaskRepository(self.database) as repository:
                repository._connection.execute("DROP TRIGGER reject_security_prune")
            self._wait_for_ids(self._audit_ids, ("recent",))

        with (
            self.assertLogs("mediaflow.resident_entry", level="WARNING") as warnings,
            patch(
                "mediaflow.resident_entry.prune_expired_security_audit",
                side_effect=observe_failure,
            ),
        ):
            self._serve_with_background_maintenance(serve)
        self.assertIn("Security audit retention could not run", "\n".join(warnings.output))
        self.assertNotIn("private_security_diagnostic", "\n".join(warnings.output))
        with (
            SQLiteTaskRepository(self.database, read_only=True) as repository,
            SQLiteConfigurationRepository(self.database) as configuration,
        ):
            self.assertEqual(repository.list_security_audit(), (recent,))
            self.assertEqual(repository.list_account_auth_audit(), (account_history,))
            self.assertEqual(configuration.list_revision_audits(active_id), configuration_history)
            self.assertEqual(repository.list_tasks(), ())

    def test_audit_prunes_one_oldest_batch_and_preserves_the_cutoff(self) -> None:
        cutoff = datetime(2026, 1, 1, tzinfo=UTC)
        older = cutoff - timedelta(microseconds=1)
        offset = timezone(timedelta(hours=-5))
        with SQLiteTaskRepository(self.database) as repository:
            for audit_id, occurred_at in (
                ("old-first", older),
                ("old-second", older),
                ("cutoff", cutoff),
                ("future", cutoff + timedelta(microseconds=1)),
                ("non-utc", cutoff.astimezone(offset)),
            ):
                repository.append_security_audit(security_event(audit_id, occurred_at))

            for invalid in (0, 1001, True):
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    repository.prune_security_audit(before=cutoff, limit=invalid)
            with self.assertRaises(ValueError):
                repository.prune_security_audit(before=cutoff.replace(tzinfo=None), limit=1)
            self.assertEqual(len(repository.list_security_audit()), 5)

            self.assertEqual(
                repository.prune_security_audit(before=cutoff.astimezone(offset), limit=1), 1
            )
            self.assertNotIn("old-first", self._audit_ids())
            self.assertIn("old-second", self._audit_ids())
            self.assertEqual(repository.prune_security_audit(before=cutoff, limit=1), 1)
            self.assertEqual(repository.prune_security_audit(before=cutoff, limit=1), 0)
            self.assertCountEqual(self._audit_ids(), ("cutoff", "future", "non-utc"))

    def test_superseded_policy_cannot_delete_logs(self) -> None:
        self.publish_first_draft(self.empty_baseline())
        with SQLiteConfigurationRepository(self.database) as configuration:
            before = configuration.get_active_revision()
        self.publish_successor(
            lambda document: document["operationalLogging"].update(maximumRecords=100)
        )
        self._seed_logs({"newest": 1, "older": 2})
        with SQLiteTaskRepository(self.database) as repository:
            removed = repository.prune_operational_logs(
                before=datetime.now(UTC),
                maximum_records=1,
                expected_active=(before.revision_id, before.digest),
            )
        self.assertEqual(removed, 0)
        self.assertEqual(self._log_ids(), ("newest", "older"))

    def test_corrupt_active_does_not_supply_retention_limits(self) -> None:
        self.publish_first_draft(self.empty_baseline())
        self._seed_logs({"expired-under-defaults": 31})
        with (
            SQLiteConfigurationRepository(self.database) as configuration,
            SQLiteTaskRepository(self.database) as repository,
        ):
            with repository._connection:
                repository._connection.execute(
                    "UPDATE managed_configuration_revisions SET digest=? WHERE status='active'",
                    ("corrupt",),
                )
            service = ManagedConfigurationService(
                configuration, bootstrap_database_path=self.database
            )
            with self.assertRaises(RuntimeSnapshotUnavailable):
                prune_active_operational_logs(service, repository)
        self.assertEqual(self._log_ids(), ("expired-under-defaults",))
