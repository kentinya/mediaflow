from __future__ import annotations

import sqlite3
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    RunDisplayContext,
    TaskItemStatus,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository


class RetiredFileOperationTests(unittest.TestCase):
    def test_reopen_removes_old_work_and_keeps_organizing_work(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            database = root / "runtime.sqlite3"
            media = root / "example.mkv"
            media.write_bytes(b"existing media")
            now = datetime.now(UTC)
            commands = (
                "files_direct_command",
                "files_delete",
                "files_transfer",
                "media_files_direct_command",
                "media_files_delete",
                "media_files_transfer",
                "files_direct_command:prior-identity",
                "organize",
            )
            with SQLiteTaskRepository(database) as repository:
                for command in commands:
                    task = PersistentTask(
                        command, command, PersistentTaskStatus.PENDING, True, now, now
                    )
                    item = PersistentTaskItem(
                        command,
                        command,
                        "storage",
                        "source",
                        media.name,
                        media.name,
                        TaskItemStatus.PENDING,
                        "pending",
                        0,
                        now,
                        now,
                    )
                    display = RunDisplayContext(source_scope=media.name)
                    repository.create_task(task, display=display)
                    repository.upsert_item(item)
                    repository.append_result(
                        PersistentResultRecord(
                            result_id=command,
                            task_id=command,
                            item_id=command,
                            source_storage_id="storage",
                            source_path=media.name,
                            destination_storage_id=None,
                            destination_path=None,
                            recognition_type=None,
                            provider=None,
                            provider_id=None,
                            metadata_policy_id=None,
                            naming_policy_id=None,
                            classification_policy_id=None,
                            organize_policy_id=None,
                            operation=None,
                            status="FAILED",
                            created_at=now,
                        )
                    )
            with sqlite3.connect(database) as connection:
                self.assertIsNone(
                    connection.execute(
                        "SELECT name FROM sqlite_master WHERE name='files_transfers'"
                    ).fetchone()
                )
                connection.execute(
                    "CREATE TABLE files_transfers ("
                    "transfer_id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE "
                    "REFERENCES tasks(task_id), status TEXT NOT NULL)"
                )
                connection.executemany(
                    "INSERT INTO files_transfers VALUES (?, ?, 'admitted')",
                    [
                        (command, command)
                        for command in commands
                        if command.endswith(("transfer", "delete"))
                    ],
                )
                connection.executemany(
                    "INSERT INTO file_locks (storage_id, path, task_id, acquired_at) "
                    "VALUES ('storage', ?, ?, ?)",
                    [(command, command, now.isoformat()) for command in commands],
                )

            with sqlite3.connect(database) as connection:
                connection.executemany(
                    "INSERT INTO operational_logs "
                    "(log_id, occurred_at, level, component, event, task_id) "
                    "VALUES (?, ?, 20, 'worker', 'settled', ?)",
                    [(command, now.isoformat(), command) for command in commands],
                )

            for _ in range(2):
                with SQLiteTaskRepository(database) as repository:
                    self.assertEqual(
                        [task.task_id for task in repository.list_tasks()], ["organize"]
                    )
                with sqlite3.connect(database) as connection:
                    for table in (
                        "task_items",
                        "task_results",
                        "operations_run_display",
                        "file_locks",
                        "operational_logs",
                    ):
                        self.assertEqual(
                            connection.execute(f"SELECT task_id FROM {table}").fetchall(),
                            [("organize",)],
                        )
                    self.assertIsNone(
                        connection.execute(
                            "SELECT name FROM sqlite_master WHERE name='files_transfers'"
                        ).fetchone()
                    )
                    self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
                self.assertEqual(media.read_bytes(), b"existing media")
