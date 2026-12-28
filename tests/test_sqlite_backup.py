from __future__ import annotations

import hashlib
import io
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from mediaflow.domain.logging import LogLevel, OperationalLogRecord
from mediaflow.domain.security import SecurityAuditRecord
from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    TaskItemStatus,
)
from mediaflow.host_operations import main as host_main
from mediaflow.infrastructure.sqlite_backup import SQLiteBackupService
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION, SQLiteTaskRepository
from tests.managed_config_fixture import seed_configuration_schema_11_store


def run_host(config: Path, *arguments: str):
    output, error = io.StringIO(), io.StringIO()
    with patch.dict(os.environ, {"MEDIAFLOW_DATA_DIR": str(config.parent)}, clear=False):
        code = host_main(["--config", str(config), *arguments], stdout=output, stderr=error)
    return code, output.getvalue(), error.getvalue()


NOW = datetime(2026, 8, 22, 12, tzinfo=UTC)


class SQLiteBackupTests(unittest.TestCase):
    def test_online_backup_is_complete_verified_and_never_overwrites(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, target = root / "runtime.sqlite3", root / "backup.sqlite3"
            with SQLiteTaskRepository(source) as repository:
                repository._connection.execute("PRAGMA journal_mode=WAL")
                repository.create_task(
                    PersistentTask(
                        "task-1", "organize", PersistentTaskStatus.COMPLETED, False, NOW, NOW
                    )
                )
                repository.upsert_item(
                    PersistentTaskItem(
                        "item-1",
                        "task-1",
                        "source",
                        "library",
                        "movie.mkv",
                        "movie.mkv",
                        TaskItemStatus.SUCCESS,
                        "completed",
                        1,
                        NOW,
                        NOW,
                    )
                )
                repository.append_operational_log(
                    OperationalLogRecord("log-1", NOW, LogLevel.INFO, "workflow", "scan.completed")
                )
                repository.append_result(
                    PersistentResultRecord(
                        "result-1",
                        "task-1",
                        "item-1",
                        "source",
                        "movie.mkv",
                        "destination",
                        "Movies/movie.mkv",
                        "A",
                        "tmdb",
                        "1",
                        "A",
                        "A",
                        "A",
                        "A",
                        "COPY",
                        "success",
                        NOW,
                    )
                )
                repository.append_security_audit(
                    SecurityAuditRecord(
                        "audit-1",
                        NOW,
                        "operator",
                        "GET",
                        "/api/jobs",
                        "list",
                        "allowed",
                        200,
                        "request-1",
                    )
                )
                result = SQLiteBackupService(source).backup(target)
                repository.create_task(
                    PersistentTask(
                        "task-after", "organize", PersistentTaskStatus.COMPLETED, False, NOW, NOW
                    )
                )
            self.assertEqual(result.schema_version, SCHEMA_VERSION)
            self.assertEqual(result.size_bytes, target.stat().st_size)
            self.assertEqual(result.sha256, hashlib.sha256(target.read_bytes()).hexdigest())
            with SQLiteTaskRepository(target) as backup:
                self.assertIsNotNone(backup.get_task("task-1"))
                self.assertIsNone(backup.get_task("task-after"))
                self.assertEqual(backup.list_operational_logs(limit=10)[0].log_id, "log-1")
                self.assertEqual(backup.list_results("task-1")[0].result_id, "result-1")
                self.assertEqual(backup.list_security_audit(limit=10)[0].audit_id, "audit-1")
            original = target.read_bytes()
            with self.assertRaisesRegex(ValueError, "already exists"):
                SQLiteBackupService(source).backup(target)
            self.assertEqual(target.read_bytes(), original)
            with self.assertRaisesRegex(ValueError, "differ"):
                SQLiteBackupService(source).backup(source)

    def test_verify_is_read_only_and_rejects_invalid_databases(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, target = root / "runtime.sqlite3", root / "backup.sqlite3"
            with SQLiteTaskRepository(source):
                pass
            SQLiteBackupService(source).backup(target)
            before = (target.stat().st_mtime_ns, hashlib.sha256(target.read_bytes()).hexdigest())
            result = SQLiteBackupService(source).verify(target)
            after = (target.stat().st_mtime_ns, hashlib.sha256(target.read_bytes()).hexdigest())
            self.assertEqual(before, after)
            self.assertEqual(result.schema_version, SCHEMA_VERSION)
            self.assertFalse(Path(str(target) + "-wal").exists())
            for name, content in (("empty", b""), ("bad", b"not sqlite")):
                candidate = root / name
                candidate.write_bytes(content)
                with self.subTest(name=name), self.assertRaises(ValueError):
                    SQLiteBackupService(source).verify(candidate)
            missing_schema = root / "other.sqlite3"
            sqlite3.connect(missing_schema).close()
            with self.assertRaisesRegex(ValueError, "schema marker"):
                SQLiteBackupService(source).verify(missing_schema)
            newer = root / "newer.sqlite3"
            with closing(sqlite3.connect(newer)) as connection:
                connection.execute("CREATE TABLE schema_version (component TEXT, version INTEGER)")
                connection.execute(
                    "INSERT INTO schema_version VALUES ('runtime', ?)", (SCHEMA_VERSION + 1,)
                )
                connection.commit()
            result = SQLiteBackupService(source).verify(newer)
            self.assertFalse(result.usable)
            self.assertIn("newer", result.applicability_reason)

    def test_current_configuration_only_store_is_verifiable_and_backupable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "configuration.sqlite3"
            target = root / "configuration-backup.sqlite3"
            with SQLiteConfigurationRepository(source):
                pass
            result = SQLiteBackupService(source).backup(target)
            self.assertTrue(result.usable)
            self.assertEqual(result.schema_kind, "configuration")
            verified = SQLiteBackupService(source).verify(target)
            self.assertTrue(verified.usable)
            self.assertEqual(verified.schema_kind, "configuration")

    def test_previous_schema_store_backup_is_refused_before_any_destination(self) -> None:
        """A configuration schema 11 store is not usable by this version.

        The schema 11 switch is retired, so such a store is no longer the
        supported pre-switch snapshot: host backup refuses it before writing
        any destination file, and ``verify`` reports the exact version refusal
        while leaving the source store unchanged.
        """

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            database = root / "mediaflow.sqlite3"
            document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
            document["persistence"] = {"databasePath": str(database)}
            seed_configuration_schema_11_store(document)
            config = root / "config.json"
            config.write_text(
                json.dumps({"version": 1, "persistence": document["persistence"]}),
                encoding="utf-8",
            )
            backup = root / "unused.sqlite3"

            code, output, error = run_host(config, "backup", "--output", str(backup))
            self.assertEqual(code, 2, output)
            self.assertIn("not usable by this MediaFlow version", error)
            self.assertIn("configuration schema was created by a previous MediaFlow version", error)
            self.assertIn("found 11, expected 12", error)
            self.assertFalse(backup.exists())
            self.assertEqual(list(root.glob(".mediaflow-backup-*")), [])

            verified = SQLiteBackupService(database).verify(database)
            self.assertFalse(verified.usable)
            self.assertIn(
                "configuration schema was created by a previous MediaFlow version",
                verified.applicability_reason,
            )
            code, output, error = run_host(config, "verify", str(database))
            self.assertEqual(code, 0, error)
            self.assertIn("Usable by this version: NO", output)
            self.assertIn("found 11, expected 12", output)
            self.assertIn("Reason: the configured database is not usable", output)
            self.assertIn("keep this intact file for the version that created it", output)
            self.assertIn("Restore accepts only a same-version backup", output)

    def test_target_validation_and_cli(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "runtime.sqlite3"
            with self.assertRaisesRegex(ValueError, "does not exist"):
                SQLiteBackupService(root / "missing.sqlite3").backup(root / "unused.sqlite3")
            with self.assertRaisesRegex(ValueError, "invalid"):
                SQLiteBackupService("bad\0source")
            with SQLiteTaskRepository(source):
                pass
            service = SQLiteBackupService(source)
            with self.assertRaisesRegex(ValueError, "parent"):
                service.backup(root / "missing" / "backup.sqlite3")
            directory_target = root / "directory"
            directory_target.mkdir()
            with self.assertRaises(ValueError):
                service.backup(directory_target)
            symlink = root / "link.sqlite3"
            symlink.symlink_to(source)
            with self.assertRaises(ValueError):
                service.backup(symlink)

            failed_target = root / "publish-failed.sqlite3"
            with patch(
                "mediaflow.infrastructure.sqlite_backup.os.link", side_effect=PermissionError
            ):
                with self.assertRaises(PermissionError):
                    service.backup(failed_target)
            self.assertFalse(failed_target.exists())
            self.assertEqual(list(root.glob(".mediaflow-backup-*")), [])

            document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
            document["persistence"] = {"databasePath": str(source)}
            config = root / "config.json"
            config.write_text(json.dumps(document), encoding="utf-8")
            backup = root / "cli-backup.sqlite3"
            code, output, error = run_host(config, "backup", "--output", str(backup))
            self.assertEqual(code, 0, error)
            self.assertIn("DATABASE BACKUP", output)
            self.assertIn("Usable by this version: YES", output)
            code, output, error = run_host(config, "verify", str(backup))
            self.assertEqual(code, 0, error)
            self.assertIn("DATABASE VERIFY", output)
            self.assertIn("Integrity: OK", output)
            self.assertIn("Usable by this version: YES", output)
            self.assertEqual(os.stat(source).st_size > 0, True)


if __name__ == "__main__":
    unittest.main()
