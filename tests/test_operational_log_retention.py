"""Production log maintenance over an isolated managed SQLite runtime."""

from __future__ import annotations

import sqlite3
import threading
import time
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.operational_log_retention import prune_active_operational_logs
from mediaflow.domain.configuration_management import RuntimeSnapshotUnavailable
from mediaflow.domain.logging import LogLevel, OperationalLogRecord
from mediaflow.domain.security import SecurityAuditRecord
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from tests.test_resident_services import ResidentDeploymentFixture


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

    def _wait_for_logs(self, expected: tuple[str, ...]) -> None:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            rows = self._log_ids()
            if rows == expected:
                return
            time.sleep(0.02)
        self.assertEqual(self._log_ids(), expected)

    def _serve_with_background_maintenance(self, serve) -> None:
        # Only the blocking listener and the configured wait intervals are replaced.
        with (
            patch("mediaflow.production_wsgi.serve", side_effect=serve) as listener,
            patch("mediaflow.resident_entry._API_HEARTBEAT_SECONDS", 0.05),
            patch("mediaflow.resident_entry._OPERATIONAL_LOG_PRUNE_SECONDS", 0.2),
        ):
            code, _, err = self.service("api")
        self.assertEqual(code, 0, msg=err)
        listener.assert_called_once()

    def test_idle_production_api_applies_new_limits_and_preserves_audit(self) -> None:
        self.publish_first_draft(self.empty_baseline())
        self._seed_logs({"newest": 1, "next": 2, "overflow": 3, "expires": 8, "expired": 31})
        audit = SecurityAuditRecord(
            "audit",
            datetime.now(UTC) - timedelta(days=40),
            "admin",
            "POST",
            "/api/configuration/publish",
            "configuration",
            "allowed",
            200,
            "audit-request",
        )
        with SQLiteTaskRepository(self.database) as repository:
            repository.append_security_audit(audit)

        def serve(_app, **_listener):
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
