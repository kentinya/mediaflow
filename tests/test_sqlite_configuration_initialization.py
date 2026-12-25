from __future__ import annotations

import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.configuration_snapshot import (
    ManagedConfigurationService,
    build_first_setup_starter_document,
)
from mediaflow.domain.configuration_management import STORAGE_BROWSER_CURSOR_KEY_NAME
from mediaflow.infrastructure.runtime_configuration import load_minimal_management_bootstrap
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.runtime_support import resolve_configuration


class SQLiteConfigurationInitializationTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.database = self.root / "runtime.sqlite3"

    def test_runtime_reads_committed_active_during_publication(self) -> None:
        bootstrap = {"version": 1, "persistence": {"databasePath": str(self.database)}}
        config = self.root / "mediaflow.json"
        config.write_text(json.dumps(bootstrap), encoding="utf-8")
        document = build_first_setup_starter_document(load_minimal_management_bootstrap(bootstrap))
        with SQLiteTaskRepository(self.database):
            pass

        with SQLiteConfigurationRepository(self.database) as publisher:
            service = ManagedConfigurationService(
                publisher, bootstrap_database_path=str(self.database), bootstrap_document=bootstrap
            )
            first = service.publish_document(document, actor="tester")
            successor = json.loads(json.dumps(first.document))
            successor["automation"]["schedulerPollSeconds"] = 2.5
            insert_audit = publisher._insert_audit

            def read_before_commit(audit):
                # The successor and superseded status have been written on the
                # publisher's connection, but other connections still see first.
                active = resolve_configuration(str(config))
                self.assertEqual(first.revision_id, active.configuration_snapshot_id)
                self.assertEqual(first.digest, active.configuration_snapshot_digest)
                insert_audit(audit)

            with patch.object(publisher, "_insert_audit", side_effect=read_before_commit) as audit:
                second = service.publish_document(successor, actor="tester")
                audit.assert_called_once()

        active = resolve_configuration(str(config))
        self.assertEqual(second.revision_id, active.configuration_snapshot_id)
        self.assertEqual(2.5, active.scheduler_poll_seconds)
        pinned = resolve_configuration(
            str(config), snapshot_id=first.revision_id, snapshot_digest=first.digest
        )
        self.assertEqual(first.revision_id, pinned.configuration_snapshot_id)
        self.assertEqual(first.digest, pinned.configuration_snapshot_digest)

    def test_concurrent_creation_and_missing_key_repair_preserve_one_key(self) -> None:
        def race_openers():
            start = threading.Barrier(2)

            def open_store():
                start.wait(timeout=5)
                with SQLiteConfigurationRepository(self.database) as repository:
                    return repository.internal_key(STORAGE_BROWSER_CURSOR_KEY_NAME)

            with ThreadPoolExecutor(max_workers=2) as pool:
                first = pool.submit(open_store)
                second = pool.submit(open_store)
                key = first.result(timeout=10)
                self.assertEqual(second.result(timeout=10), key)
            self.assertEqual(32, len(key))
            return key

        original = race_openers()
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute(
                "DELETE FROM managed_internal_keys WHERE key_name=?",
                (STORAGE_BROWSER_CURSOR_KEY_NAME,),
            )
        replacement = race_openers()
        self.assertNotEqual(original, replacement)
        with SQLiteConfigurationRepository(self.database) as reopened:
            self.assertEqual(replacement, reopened.internal_key(STORAGE_BROWSER_CURSOR_KEY_NAME))

    def test_failed_creation_rolls_back_schema_and_can_be_retried(self) -> None:
        with (
            patch.object(
                SQLiteConfigurationRepository,
                "_insert_internal_key_locked",
                side_effect=sqlite3.OperationalError("injected initialization failure"),
            ),
            self.assertRaisesRegex(sqlite3.OperationalError, "injected initialization failure"),
        ):
            SQLiteConfigurationRepository(self.database)

        with closing(sqlite3.connect(self.database)) as connection:
            self.assertEqual([], connection.execute("SELECT name FROM sqlite_master").fetchall())
        with SQLiteConfigurationRepository(self.database) as repository:
            self.assertIsNotNone(repository.internal_key(STORAGE_BROWSER_CURSOR_KEY_NAME))

    def test_incomplete_current_store_is_refused_without_modification(self) -> None:
        cases = (
            (
                "DROP INDEX managed_configuration_revision_sequence",
                "missing the current published-revision index",
            ),
            (
                "ALTER TABLE managed_internal_keys RENAME COLUMN created_at TO legacy_created_at",
                "missing current managed_internal_keys columns: created_at",
            ),
        )
        for index, (schema_change, message) in enumerate(cases):
            with self.subTest(schema_change=schema_change):
                database = self.root / f"partial-{index}.sqlite3"
                with SQLiteConfigurationRepository(database):
                    pass
                with closing(sqlite3.connect(database)) as connection, connection:
                    connection.execute(schema_change)
                original = database.read_bytes()
                with self.assertRaisesRegex(ValueError, message):
                    SQLiteConfigurationRepository(database)
                self.assertEqual(original, database.read_bytes())
