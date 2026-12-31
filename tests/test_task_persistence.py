from __future__ import annotations

import copy
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.task_runtime import PersistentTaskCoordinator, TaskLockError
from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTaskItem,
    PersistentTaskStatus,
    TaskItemStatus,
)
from mediaflow.infrastructure.runtime_configuration import load_runtime_configuration
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION, SQLiteTaskRepository


class PersistentTaskTests(unittest.TestCase):
    def test_connections_check_foreign_keys_before_writing_and_on_reopen(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                self.assertEqual(
                    1, repository._connection.execute("PRAGMA foreign_keys").fetchone()[0]
                )
                coordinator = PersistentTaskCoordinator(repository, repository)
                task = coordinator.create("organize", execute_authorized=False)
                item = coordinator.record_discovered(
                    task.task_id, "source", "library", "movie.mkv", "movie.mkv"
                )
                with self.assertRaisesRegex(sqlite3.IntegrityError, "FOREIGN KEY"):
                    repository.upsert_item(replace(item, item_id="orphan", task_id="missing"))
                with self.assertRaisesRegex(sqlite3.IntegrityError, "FOREIGN KEY"):
                    with repository._connection:
                        repository._connection.execute(
                            "DELETE FROM tasks WHERE task_id=?", (task.task_id,)
                        )
                self.assertEqual((item,), repository.list_items(task.task_id))
                self.assertIsNotNone(repository.get_task(task.task_id))
                repository.upsert_item(replace(item, stage="verified"))

            for read_only in (False, True):
                with (
                    self.subTest(read_only=read_only),
                    SQLiteTaskRepository(database, read_only=read_only) as repository,
                ):
                    self.assertEqual(
                        1, repository._connection.execute("PRAGMA foreign_keys").fetchone()[0]
                    )
                    self.assertEqual(
                        5000, repository._connection.execute("PRAGMA busy_timeout").fetchone()[0]
                    )
                    self.assertEqual("verified", repository.list_items(task.task_id)[0].stage)
                    self.assertEqual(
                        [], repository._connection.execute("PRAGMA foreign_key_check").fetchall()
                    )

    def test_reopen_preserves_legacy_rows_and_persistent_journal_mode(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                self.assertEqual(
                    "delete", repository._connection.execute("PRAGMA journal_mode").fetchone()[0]
                )
                coordinator = PersistentTaskCoordinator(repository, repository)
                task = coordinator.create("organize", execute_authorized=False)
                item = coordinator.record_discovered(
                    task.task_id, "source", "library", "movie.mkv", "movie.mkv"
                )
            with closing(sqlite3.connect(database)) as old, old:
                self.assertEqual("wal", old.execute("PRAGMA journal_mode = WAL").fetchone()[0])
                old.execute("PRAGMA foreign_keys = OFF")
                old.execute("DELETE FROM tasks WHERE task_id=?", (task.task_id,))

            with SQLiteTaskRepository(database) as repository:
                self.assertEqual(
                    "wal", repository._connection.execute("PRAGMA journal_mode").fetchone()[0]
                )
                self.assertEqual(item, repository.get_item(item.item_id))
                self.assertIsNone(repository.get_task(task.task_id))
                self.assertEqual(
                    ["task_items"],
                    [row[0] for row in repository._connection.execute("PRAGMA foreign_key_check")],
                )

    def test_schema_task_item_and_unicode_result_survive_reopen(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                coordinator = PersistentTaskCoordinator(repository, repository)
                task = coordinator.create("organize", execute_authorized=False)
                item = coordinator.record_discovered(
                    task.task_id, "源存储", "电影", "电影/千与千寻.mkv", "千与千寻.mkv"
                )
                repository.append_result(
                    PersistentResultRecord(
                        "result-1",
                        task.task_id,
                        item.item_id,
                        "源存储",
                        item.source_path,
                        "目标存储",
                        "动漫/千与千寻.mkv",
                        "C",
                        "tmdb",
                        "129",
                        "C",
                        "A",
                        "A",
                        "A",
                        "MOVE",
                        "dry_run",
                        datetime.now(UTC),
                        "千与千寻",
                    )
                )
                self.assertEqual(repository.schema_version, SCHEMA_VERSION)
                index_name = "task_results_latest_item"
                self.assertEqual(
                    [("task_id", 0), ("item_id", 0), ("created_at", 1), ("result_id", 1)],
                    [
                        (row["name"], row["desc"])
                        for row in repository._connection.execute(
                            f"PRAGMA index_xinfo({index_name})"
                        )
                        if row["key"]
                    ],
                )
                saved_results = repository.list_results(task.task_id)

            # Simulate the supported pre-index layout without changing any rows.
            with closing(sqlite3.connect(database)) as previous, previous:
                previous.execute(f"DROP INDEX {index_name}")
            original = database.read_bytes()
            with (
                patch(
                    "mediaflow.infrastructure.sqlite_runtime_schema._migrate_account_session_modes",
                    side_effect=sqlite3.OperationalError("injected initialization failure"),
                ),
                self.assertRaisesRegex(sqlite3.OperationalError, "injected initialization failure"),
            ):
                SQLiteTaskRepository(database)
            self.assertEqual(original, database.read_bytes())

            with SQLiteTaskRepository(database) as reopened:
                self.assertEqual(reopened.get_task(task.task_id), task)
                self.assertEqual(reopened.list_items(task.task_id)[0].source_path, item.source_path)
                self.assertEqual(saved_results, reopened.list_results(task.task_id))
                self.assertIn(
                    index_name,
                    [
                        row["name"]
                        for row in reopened._connection.execute("PRAGMA index_list(task_results)")
                    ],
                )
                self.assertEqual(
                    [], reopened._connection.execute("PRAGMA foreign_key_check").fetchall()
                )
                result = reopened.list_results(task.task_id)[0]
                self.assertEqual(result.title, "千与千寻")
                self.assertEqual(result.recognition_type, "C")

    def test_reopen_rejects_missing_pipeline_evidence_without_modifying_database(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            with SQLiteTaskRepository(database):
                pass
            with closing(sqlite3.connect(database)) as connection:
                connection.execute("DROP TABLE pipeline_evidence")
            before = database.read_bytes()

            with self.assertRaisesRegex(ValueError, "missing current V2 tables: pipeline_evidence"):
                with SQLiteTaskRepository(database):
                    pass

            self.assertEqual(database.read_bytes(), before)

    def test_lock_is_storage_aware_and_explicitly_reclaimable(self) -> None:
        now = datetime.now(UTC)
        with (
            tempfile.TemporaryDirectory() as directory,
            SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository,
        ):
            self.assertTrue(repository.acquire("a", "folder//movie.mkv", "task-a", now))
            self.assertFalse(repository.acquire("a", "folder/movie.mkv", "task-b", now))
            self.assertTrue(repository.acquire("b", "folder/movie.mkv", "task-b", now))
            self.assertTrue(repository.acquire("a", "other/movie.mkv", "task-b", now))
            self.assertEqual(repository.reclaim_task_locks("task-a"), 1)
            self.assertTrue(repository.acquire("a", "folder/movie.mkv", "task-b", now))
            repository.release("a", "folder/movie.mkv", "task-b")
            self.assertTrue(repository.acquire("a", "folder/movie.mkv", "task-c", now))
            with self.assertRaises(ValueError):
                repository.acquire("a", "../movie.mkv", "task", now)

    def test_lock_conflict_is_persisted_without_storage_access(self) -> None:
        with (
            tempfile.TemporaryDirectory() as directory,
            SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository,
        ):
            coordinator = PersistentTaskCoordinator(repository, repository)
            first = coordinator.create("organize", execute_authorized=True)
            second = coordinator.create("organize", execute_authorized=True)
            coordinator.begin_item(first.task_id, "s", "r", "movie.mkv", "movie.mkv")
            with self.assertRaises(TaskLockError):
                coordinator.begin_item(second.task_id, "s", "r", "movie.mkv", "movie.mkv")
            item = repository.list_items(second.task_id)[0]
            self.assertEqual(item.status, TaskItemStatus.FAILED)
            self.assertEqual(item.stage, "lock")

    def test_retry_selection_and_execute_authority(self) -> None:
        with (
            tempfile.TemporaryDirectory() as directory,
            SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository,
        ):
            coordinator = PersistentTaskCoordinator(repository, repository)
            task = coordinator.create("organize", execute_authorized=False)
            now = datetime.now(UTC)
            base = PersistentTaskItem(
                "failed",
                task.task_id,
                "s",
                "r",
                "failed.mkv",
                "failed.mkv",
                TaskItemStatus.FAILED,
                "failed",
                1,
                now,
                now,
            )
            repository.upsert_item(base)
            repository.upsert_item(
                replace(
                    base,
                    item_id="partial",
                    source_path="partial.mkv",
                    status=TaskItemStatus.PARTIAL,
                )
            )
            repository.upsert_item(
                replace(
                    base,
                    item_id="success",
                    source_path="success.mkv",
                    status=TaskItemStatus.SUCCESS,
                )
            )
            repository.upsert_item(
                replace(
                    base,
                    item_id="crash-after-success",
                    source_path="completed-before-crash.mkv",
                    status=TaskItemStatus.PROCESSING,
                )
            )
            repository.append_result(
                PersistentResultRecord(
                    "completed-result",
                    task.task_id,
                    "crash-after-success",
                    "s",
                    "completed-before-crash.mkv",
                    "target",
                    "Movies/completed.mkv",
                    "A",
                    "tmdb",
                    "1",
                    "A",
                    "A",
                    "A",
                    "A",
                    "MOVE",
                    "success",
                    now,
                )
            )
            self.assertEqual(
                {
                    item.item_id
                    for item in coordinator.retryable_items(task.task_id, failed_only=True)
                },
                {"failed", "partial"},
            )
            with self.assertRaisesRegex(ValueError, "not execute-authorized"):
                coordinator.reopen(task.task_id, execute=True)

    def test_persistence_config_validation_creates_no_database(self) -> None:
        document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "nested", "runtime.sqlite3")
            document["persistence"] = {"databasePath": str(database)}
            # The current loading entry validates the runtime document without
            # touching the configured database path.
            load_runtime_configuration(copy.deepcopy(document))
            self.assertFalse(database.exists())

    def test_active_task_is_discoverable_after_reopen(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                task = PersistentTaskCoordinator(repository, repository).create(
                    "organize", execute_authorized=True
                )
                stale = replace(task, updated_at=datetime.now(UTC) - timedelta(hours=1))
                repository.update_task(stale)
            with SQLiteTaskRepository(database) as reopened:
                loaded = reopened.get_task(task.task_id)
                self.assertIsNotNone(loaded)
                assert loaded is not None
                self.assertEqual(loaded.status, PersistentTaskStatus.RUNNING)

    def test_cancel_persists_items_releases_locks_and_stops_new_items(self) -> None:
        with (
            tempfile.TemporaryDirectory() as directory,
            SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository,
        ):
            coordinator = PersistentTaskCoordinator(repository, repository)
            task = coordinator.create("organize", execute_authorized=True)
            item = coordinator.begin_item(task.task_id, "s", "r", "movie.mkv", "movie.mkv")
            cancelled = coordinator.cancel(task.task_id)
            self.assertEqual(cancelled.status, PersistentTaskStatus.CANCELLED)
            self.assertEqual(
                repository.get_item(item.item_id).status,
                TaskItemStatus.CANCELLED,
            )
            self.assertTrue(repository.acquire("s", "movie.mkv", "another-task", datetime.now(UTC)))
            with self.assertRaisesRegex(RuntimeError, "not running"):
                coordinator.begin_item(task.task_id, "s", "r", "later.mkv", "later.mkv")

    def test_retired_scan_command_has_no_runtime_surface(self) -> None:
        # The general CLI that used to accept `scan` is retired; no scan
        # command, dispatch or module exists anywhere in the runtime.
        for module in ("mediaflow.cli", "mediaflow.final_cli"):
            with self.subTest(module=module):
                with self.assertRaises(ModuleNotFoundError):
                    __import__(module)


class DiscoveryAdmissionIdentityTests(unittest.TestCase):
    """The durable identity that separates every admission kind (B45.5 P1-2).

    The storage writer and both open-work finders must agree on one identity, so
    an ordinary Files preparation and one definition-bound Run once can never
    alias each other.  These cases exercise the real SQLite writer and finder,
    including a reopen across connections.
    """

    @staticmethod
    def _discovery(
        discovery_id: str,
        *,
        status=None,
        auto_prepare: bool = False,
        budget: int = 100,
        definition: tuple[str, str] | None = None,
    ):
        from mediaflow.domain.media_discovery import (
            DefinitionRunOnceOrigin,
            DiscoveryBudgets,
            DiscoveryCounters,
            DiscoveryEntryKind,
            DiscoveryIncompleteReason,
            DiscoveryProgress,
            DiscoveryScopeEntry,
            DiscoveryStatus,
            MediaDiscovery,
        )

        now = datetime(2026, 10, 19, tzinfo=UTC)
        origin = None
        if definition is not None:
            origin = DefinitionRunOnceOrigin(
                definition[0],
                "Nightly",
                definition[1],
                "snap",
                1,
                "digest",
                "library",
                "Sub",
                4,
                4,
            )
        return MediaDiscovery(
            discovery_id,
            "operator",
            "library",
            "storage",
            "snap",
            "digest",
            status or DiscoveryStatus.QUEUED,
            1,
            replace(DiscoveryBudgets(), max_primary_sources=budget),
            DiscoveryProgress(
                "queued",
                (DiscoveryScopeEntry("Sub", DiscoveryEntryKind.DIRECTORY),),
                DiscoveryCounters(),
                DiscoveryIncompleteReason.NONE,
                (),
                (),
            ),
            now,
            now,
            auto_prepare=auto_prepare,
            definition_origin=origin,
        )

    def test_prechange_adoption_rolls_back_task_scheduling_and_items_together(self) -> None:
        """One failed structural link leaves no Task, item or discovery link."""

        from mediaflow.domain.task_persistence import PersistentTask
        from mediaflow.domain.task_scheduling import (
            TaskMachineStage,
            TaskQueueState,
            TaskSchedulingState,
            TaskTrigger,
        )

        now = datetime(2026, 10, 19, tzinfo=UTC)
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "legacy-adoption.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                original = self._discovery("legacy-analysis", status=None)
                repository.create_media_discovery(original)
                task_id = "adopted-task"
                task = PersistentTask(
                    task_id,
                    "manual_organize",
                    PersistentTaskStatus.PENDING,
                    True,
                    now,
                    now,
                    None,
                    None,
                    0,
                    0,
                    0,
                    None,
                    None,
                    100,
                    "snap",
                    "digest",
                )
                scheduling = TaskSchedulingState(
                    task_id,
                    TaskQueueState.QUEUED,
                    TaskTrigger.MANUAL,
                    "operator",
                    None,
                    now,
                    now,
                    machine_stage=TaskMachineStage.ANALYSIS,
                )
                duplicate = PersistentTaskItem(
                    "duplicate-item",
                    task_id,
                    "storage",
                    "library",
                    "Sub/One.2001.mkv",
                    "storage:Sub/One.2001.mkv",
                    TaskItemStatus.WAITING_CONFIRM,
                    "waiting_confirm",
                    0,
                    now,
                    now,
                )
                with self.assertRaises(Exception) as caught:
                    repository.adopt_files_organize_work(
                        replace(
                            original,
                            organize_task_id=task_id,
                            status=original.status,
                        ),
                        task,
                        expected_version=original.version,
                        scheduling=scheduling,
                        capacity=10,
                        items=(duplicate, duplicate),
                    )
                self.assertEqual("DiscoveryConflict", type(caught.exception).__name__)
                self.assertIsNone(repository.get_task(task_id))
                self.assertIsNone(repository.get_task_scheduling(task_id))
                self.assertEqual((), repository.list_items(task_id))
                stored = repository.get_media_discovery(original.discovery_id)
                self.assertIsNone(stored.organize_task_id)
                self.assertEqual(original.version, stored.version)

    def test_ordinary_and_definition_admissions_never_alias(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "identity.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                ordinary = self._discovery("discovery-ordinary", auto_prepare=True)
                repository.create_media_discovery(ordinary)
                # Two definitions over the same scope are two intents.
                for discovery_id, fingerprint in (
                    ("discovery-definition-a", "a" * 64),
                    ("discovery-definition-b", "b" * 64),
                ):
                    repository.create_media_discovery(
                        self._discovery(
                            discovery_id,
                            auto_prepare=True,
                            definition=("nightly", fingerprint),
                        )
                    )

                found = repository.find_open_media_discovery(
                    actor="operator",
                    resource_library_id="library",
                    storage_id="storage",
                    snapshot_id="snap",
                    snapshot_digest="digest",
                    scope_signature='[["Sub","directory"]]',
                    auto_prepare=True,
                )
                assert found is not None and found.discovery_id == "discovery-ordinary"
                assert (
                    repository.find_open_media_discovery(
                        actor="operator",
                        resource_library_id="library",
                        storage_id="storage",
                        snapshot_id="snap",
                        snapshot_digest="digest",
                        scope_signature='[["Sub","directory"]]',
                        auto_prepare=True,
                        definition_id="nightly",
                        definition_fingerprint="a" * 64,
                    ).discovery_id
                    == "discovery-definition-a"
                )
                assert (
                    repository.find_open_media_discovery(
                        actor="operator",
                        resource_library_id="library",
                        storage_id="storage",
                        snapshot_id="snap",
                        snapshot_digest="digest",
                        scope_signature='[["Sub","directory"]]',
                        auto_prepare=True,
                        definition_id="nightly",
                        definition_fingerprint="b" * 64,
                    ).discovery_id
                    == "discovery-definition-b"
                )
            # The identity is durable: a second connection reads the same
            # partitions without recomputing anything from the current Active.
            with SQLiteTaskRepository(database) as reopened:
                found = reopened.find_open_media_discovery(
                    actor="operator",
                    resource_library_id="library",
                    storage_id="storage",
                    snapshot_id="snap",
                    snapshot_digest="digest",
                    scope_signature='[["Sub","directory"]]',
                    auto_prepare=True,
                    definition_id="nightly",
                    definition_fingerprint="a" * 64,
                )
                assert found is not None
                assert found.discovery_id == "discovery-definition-a"

    def test_an_ordinary_admission_keeps_its_previous_durable_identity(self) -> None:
        """An already open ordinary admission still reconciles byte-identically.

        The origin keys are only added for a definition-bound admission, so a
        discovery written before this correction keeps the same stored
        signature and the same reconciliation outcome.  Nothing is cleared,
        backfilled or rewritten.
        """

        from mediaflow.domain.media_discovery import (
            DiscoveryBudgets,
            DiscoveryCounters,
            DiscoveryEntryKind,
            DiscoveryIncompleteReason,
            DiscoveryProgress,
            DiscoveryScopeEntry,
            DiscoveryStatus,
            MediaDiscovery,
            discovery_admission_identity,
        )

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "compat.sqlite3")
            now = datetime(2026, 10, 19, tzinfo=UTC)
            # The exact identity the previous implementation persisted.
            legacy_signature = json.dumps(
                {
                    "actor": "operator",
                    "resourceLibraryId": "library",
                    "storageId": "storage",
                    "scope": '[["Sub","directory"]]',
                    "snapshotId": "snap",
                    "snapshotDigest": "digest",
                    "autoPrepare": True,
                },
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
            assert (
                discovery_admission_identity(
                    actor="operator",
                    resource_library_id="library",
                    storage_id="storage",
                    snapshot_id="snap",
                    snapshot_digest="digest",
                    scope_signature='[["Sub","directory"]]',
                    auto_prepare=True,
                )
                == legacy_signature
            )
            discovery = MediaDiscovery(
                "discovery-legacy",
                "operator",
                "library",
                "storage",
                "snap",
                "digest",
                DiscoveryStatus.QUEUED,
                1,
                DiscoveryBudgets(),
                DiscoveryProgress(
                    "queued",
                    (DiscoveryScopeEntry("Sub", DiscoveryEntryKind.DIRECTORY),),
                    DiscoveryCounters(),
                    DiscoveryIncompleteReason.NONE,
                    (),
                    (),
                ),
                now,
                now,
                auto_prepare=True,
            )
            with SQLiteTaskRepository(database) as repository:
                # Seed the row exactly as the prior implementation stored it,
                # which is also what this build would store for the same input.
                stored = discovery
                repository.create_media_discovery(stored)
                self.assertEqual(
                    repository._connection.execute(
                        "SELECT admission_signature FROM media_discoveries WHERE discovery_id=?",
                        ("discovery-legacy",),
                    ).fetchone()["admission_signature"],
                    legacy_signature,
                )
                found = repository.find_open_media_discovery(
                    actor="operator",
                    resource_library_id="library",
                    storage_id="storage",
                    snapshot_id="snap",
                    snapshot_digest="digest",
                    scope_signature='[["Sub","directory"]]',
                    auto_prepare=True,
                )
                assert found is not None
                assert found.discovery_id == "discovery-legacy"


class SourceOwnershipEvidenceTests(unittest.TestCase):
    """One physical source keeps one owner, judged only by comparable evidence.

    B46.3-04 required the comparison itself to separate the *physical source and
    its comparable content version* from the library/principal/pin/plan context.
    These are the two ownership paths that exist in the repository — a TaskItem and
    a Files discovery admission — asserted over one durable database.
    """

    @staticmethod
    def _entry(path: str, size: int, modified: datetime):
        from mediaflow.domain.storage import StorageEntry, StorageEntryType

        return StorageEntry(path.rsplit("/", 1)[-1], path, StorageEntryType.FILE, size, modified)

    def _version(self, path: str, size: int, modified: datetime):
        from mediaflow.domain.source_evidence import source_version_evidence

        return source_version_evidence(self._entry(path, size, modified))

    def test_two_library_bindings_of_one_entry_share_one_content_version(self) -> None:
        """The binding enters the digest but never the comparable version."""

        from mediaflow.domain.source_evidence import (
            source_fingerprint,
            stored_source_version_evidence,
        )

        modified = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)
        entry = self._entry("Movies/One.2001.mkv", 64, modified)
        whole = source_fingerprint("source", "whole", entry)
        nested = source_fingerprint("source", "nested", entry)
        # The reviewed-occurrence digests really differ by binding...
        self.assertNotEqual(whole.value, nested.value)
        # ...while the comparable content version agrees, and it round-trips
        # through the durable evidence document of *either* binding.
        self.assertEqual(source_version_evidence_from(whole), source_version_evidence_from(nested))
        self.assertEqual(
            source_version_evidence_from(whole), stored_source_version_evidence(whole.evidence)
        )

    def test_a_task_item_owner_holds_across_bindings_and_releases_on_replacement(
        self,
    ) -> None:
        from mediaflow.domain.source_evidence import (
            source_version_is_known_different,
            stored_source_version_evidence,
        )

        modified = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "ownership.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                coordinator = PersistentTaskCoordinator(repository, repository)
                task = coordinator.create("manual_organize", execute_authorized=True)
                entry = self._entry("Movies/One.2001.mkv", 64, modified)
                from mediaflow.domain.source_evidence import source_fingerprint

                fingerprint = source_fingerprint("source", "nested", entry)
                item = coordinator.begin_item(
                    task.task_id,
                    "source",
                    "nested",
                    "One.2001.mkv",
                    "One.2001.mkv",
                    source_occurrence_id="occ-1",
                    source_fingerprint=fingerprint.value,
                    source_fingerprint_state="verified",
                )
                repository.upsert_item(
                    replace(
                        item,
                        source_storage_path="Movies/One.2001.mkv",
                        status=TaskItemStatus.PENDING,
                        stage="waiting_metadata",
                    )
                )

                # The same physical source under another binding is the same owner:
                # the two fingerprints are incomparable, not different content.
                owned = repository.find_owned_source_work(
                    storage_id="source",
                    source_path="Movies/One.2001.mkv",
                    storage_path="Movies/One.2001.mkv",
                    resource_library_id="whole",
                    source_version=self._version("Movies/One.2001.mkv", 64, modified),
                )
                self.assertIsNotNone(owned, "an unchanged source under another binding")
                self.assertEqual(task.task_id, owned["taskId"])
                # The same binding's digest is directly comparable, so an unchanged
                # source is owned there too.
                self.assertIsNotNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="One.2001.mkv",
                        storage_path="Movies/One.2001.mkv",
                        resource_library_id="nested",
                        source_fingerprint=fingerprint.value,
                        source_version=self._version("Movies/One.2001.mkv", 64, modified),
                    )
                )
                # A really replaced file is different content.  Inside the binding
                # that observed it the stored digest is directly comparable, so the
                # claim is released for the new version instead of blocking it.
                replaced = self._version("Movies/One.2001.mkv", 512, modified)
                self.assertTrue(
                    source_version_is_known_different(
                        replaced,
                        stored_source_version_evidence(fingerprint.evidence),
                    )
                )
                from mediaflow.domain.source_evidence import source_fingerprint

                self.assertIsNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="One.2001.mkv",
                        storage_path="Movies/One.2001.mkv",
                        resource_library_id="nested",
                        source_fingerprint=source_fingerprint(
                            "source",
                            "nested",
                            self._entry("Movies/One.2001.mkv", 512, modified),
                        ).value,
                        source_version=replaced,
                    )
                )
                # No comparable version is ever "different": instead of releasing a
                # live claim on incomparable evidence, the claim is kept.
                self.assertFalse(source_version_is_known_different(None, None))
                self.assertFalse(source_version_is_known_different(replaced, None))
                self.assertIsNotNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="Movies/One.2001.mkv",
                        storage_path="Movies/One.2001.mkv",
                        resource_library_id="whole",
                        source_version=replaced,
                    )
                )
                # A settled item no longer owns the source.
                repository.upsert_item(
                    replace(
                        item,
                        source_storage_path="Movies/One.2001.mkv",
                        status=TaskItemStatus.SUCCESS,
                        stage="success",
                    )
                )
                self.assertIsNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="Movies/One.2001.mkv",
                        storage_path="Movies/One.2001.mkv",
                        resource_library_id="whole",
                        source_version=self._version("Movies/One.2001.mkv", 64, modified),
                    )
                )

    def test_the_ownership_decision_and_the_item_admission_are_one_transaction(
        self,
    ) -> None:
        """B46.3-05: the deciding check is the one that also writes the item.

        A read-only check made before the admission can pass and then lose the
        source to a concurrent owner between the check and the item write.  The
        production boundary therefore asks and writes inside one
        ``BEGIN IMMEDIATE``: a second connection that committed the source in
        between makes the write refuse instead of committing a competing item,
        and the item table stays untouched for the loser.
        """

        from mediaflow.domain.source_evidence import source_fingerprint

        modified = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "ownership.sqlite3")
            with (
                SQLiteTaskRepository(database) as first,
                SQLiteTaskRepository(database) as second,
            ):
                entry = self._entry("Movies/One.2001.mkv", 64, modified)
                version = self._version("Movies/One.2001.mkv", 64, modified)
                owner_task = PersistentTaskCoordinator(first, first).create(
                    "manual_organize", execute_authorized=True
                )
                owner_item = PersistentTaskCoordinator(first, first).begin_item(
                    owner_task.task_id,
                    "source",
                    "library",
                    "Movies/One.2001.mkv",
                    "Movies/One.2001.mkv",
                    source_fingerprint=source_fingerprint("source", "library", entry).value,
                    source_fingerprint_state="verified",
                    source_storage_path="Movies/One.2001.mkv",
                )
                first.upsert_item(
                    replace(
                        owner_item,
                        status=TaskItemStatus.PENDING,
                        stage="waiting_metadata",
                    )
                )

                contender = PersistentTaskCoordinator(second, second).create(
                    "organize", execute_authorized=True
                )
                candidate = replace(
                    owner_item,
                    item_id="contender-item",
                    task_id=contender.task_id,
                    attempts=1,
                )
                # The item is never written for a source another unfinished work
                # owns, and the exact owner is reported instead.
                refused = second.claim_task_item_with_ownership(candidate, source_version=version)
                self.assertIsNotNone(refused)
                self.assertEqual(owner_task.task_id, refused["taskId"])
                self.assertIsNone(second.get_item("contender-item"))
                self.assertEqual(
                    ("pending", "waiting_metadata"),
                    (
                        second.get_item(owner_item.item_id).status.value,
                        second.get_item(owner_item.item_id).stage,
                    ),
                )

                # The owner's own row is never its own competitor, so a retry of
                # the same Task still admits (at no point does the boundary make a
                # legal owner refuse its own remaining work).
                self.assertIsNone(
                    second.claim_task_item_with_ownership(owner_item, source_version=version)
                )
                self.assertEqual(owner_task.task_id, second.get_item(owner_item.item_id).task_id)

    def test_a_pre_change_admission_row_is_still_read_as_an_owner(self) -> None:
        """B46.3-05: narrowing the read must never skip a legacy identity.

        A durable Files admission written before the canonical Storage-relative
        scope existed records its identity only in its progress document.  The
        corrected ownership read decides the source *inside* the SQL predicate, so
        that legacy shape is the one place where a too-narrow predicate would
        silently answer "free".  The row here is a real admitted discovery written
        through the production repository with an empty recorded scope, exactly
        what a pre-change row round-trips as, and it must still be found — both as
        the source owner and through the atomic per-source admission boundary.
        """

        from mediaflow.domain.media_discovery import (
            DiscoveryBudgets,
            DiscoveryCounters,
            DiscoveryEntryKind,
            DiscoveryIncompleteReason,
            DiscoveryProgress,
            DiscoveryScopeEntry,
            DiscoveryStatus,
            MediaDiscovery,
        )

        now = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "legacy-owner.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                legacy = MediaDiscovery(
                    "legacy-admission",
                    "operator",
                    "library",
                    "source",
                    "snap",
                    "d" * 64,
                    DiscoveryStatus.QUEUED,
                    1,
                    DiscoveryBudgets(),
                    DiscoveryProgress(
                        "queued",
                        (DiscoveryScopeEntry("Movies/One.2001.mkv", DiscoveryEntryKind.FILE),),
                        DiscoveryCounters(),
                        DiscoveryIncompleteReason.NONE,
                        message="queued",
                        manual_selection=True,
                    ),
                    now,
                    now,
                    # Deliberately the pre-change evidence shape: no recorded
                    # canonical scope at all.
                    storage_scope=(),
                )
                repository.create_media_discovery(legacy)
                owner = repository.find_owned_source_work(
                    storage_id="source",
                    source_path="Movies/One.2001.mkv",
                    storage_path="Movies/One.2001.mkv",
                    resource_library_id="library",
                )
                self.assertIsNotNone(owner, "the legacy admission lost its source")
                self.assertEqual("legacy-admission", owner["discoveryId"])
                self.assertEqual("discovery", owner["kind"])
                # A genuinely different source is still free.
                self.assertIsNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="Movies/Two.2002.mkv",
                        storage_path="Movies/Two.2002.mkv",
                        resource_library_id="library",
                    )
                )
                # Its own re-read never refuses itself.
                self.assertIsNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="Movies/One.2001.mkv",
                        storage_path="Movies/One.2001.mkv",
                        resource_library_id="library",
                        exclude_discovery_id="legacy-admission",
                    )
                )

    def test_a_legacy_task_item_without_evidence_keeps_its_claim(self) -> None:
        """A pre-change row proves no version, so it never reads as replaced."""
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "legacy.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                coordinator = PersistentTaskCoordinator(repository, repository)
                task = coordinator.create("manual_organize", execute_authorized=True)
                item = coordinator.begin_item(
                    task.task_id, "source", "library", "Movies/One.2001.mkv", "One.2001.mkv"
                )
                repository.upsert_item(
                    replace(item, status=TaskItemStatus.PENDING, stage="waiting_metadata")
                )
                # An observed version with nothing comparable on the stored side is
                # unknown, not "different".
                self.assertIsNotNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="Movies/One.2001.mkv",
                        resource_library_id="library",
                        source_version=self._version(
                            "Movies/One.2001.mkv", 512, datetime(2026, 10, 21, tzinfo=UTC)
                        ),
                    )
                )

    def test_a_recorded_canonical_path_is_never_re_read_as_its_relative_name(self) -> None:
        """B46.3-06: a proven different path is a different file, not the same one.

        Two admissions of one Storage under two library roots record their own
        canonical Storage paths.  A lookup for the second must not reach the first
        through the library-relative name -- but a record that recorded *no*
        canonical path for that entry is still the conservative legacy owner inside
        its own binding.  Both facts are asserted on rows written through the
        production repository, so the distinction cannot drift back into an
        unconditional fallback.
        """

        from mediaflow.domain.media_discovery import (
            DiscoveryBudgets,
            DiscoveryCounters,
            DiscoveryEntryKind,
            DiscoveryIncompleteReason,
            DiscoveryProgress,
            DiscoveryScopeEntry,
            DiscoveryStatus,
            MediaDiscovery,
        )

        now = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)

        def admission(discovery_id: str, library: str, storage_scope) -> MediaDiscovery:
            return MediaDiscovery(
                discovery_id,
                "operator",
                library,
                "source",
                "snap",
                "d" * 64,
                DiscoveryStatus.QUEUED,
                1,
                DiscoveryBudgets(),
                DiscoveryProgress(
                    "queued",
                    (DiscoveryScopeEntry("One.2001.mkv", DiscoveryEntryKind.FILE),),
                    DiscoveryCounters(),
                    DiscoveryIncompleteReason.NONE,
                    message="queued",
                    manual_selection=True,
                ),
                now,
                now,
                storage_scope=storage_scope,
            )

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "distinct-sources.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                repository.create_media_discovery(
                    admission("admission-a", "one", (("One.2001.mkv", "A/One.2001.mkv"),))
                )
                repository.create_media_discovery(
                    admission("admission-b", "two", (("One.2001.mkv", "B/One.2001.mkv"),))
                )
                # Each canonical path resolves to its own owner, and neither one
                # answers for the other.
                first = repository.find_owned_source_work(
                    storage_id="source",
                    source_path="One.2001.mkv",
                    storage_path="A/One.2001.mkv",
                    resource_library_id="one",
                )
                self.assertIsNotNone(first)
                self.assertEqual("admission-a", first["discoveryId"])
                second = repository.find_owned_source_work(
                    storage_id="source",
                    source_path="One.2001.mkv",
                    storage_path="B/One.2001.mkv",
                    resource_library_id="two",
                )
                self.assertIsNotNone(second)
                self.assertEqual("admission-b", second["discoveryId"])
                # The same physical source through a third binding of the same
                # Storage is still one owner, not a third admission.
                alias = repository.find_owned_source_work(
                    storage_id="source",
                    source_path="A/One.2001.mkv",
                    storage_path="A/One.2001.mkv",
                    resource_library_id="whole",
                )
                self.assertIsNotNone(alias)
                self.assertEqual("admission-a", alias["discoveryId"])
                # A different canonical path in the *same* binding is free, even
                # though it carries the identical library-relative name: the
                # recorded canonical identity decides, not the name.
                self.assertIsNone(
                    repository.find_owned_source_work(
                        storage_id="source",
                        source_path="One.2001.mkv",
                        storage_path="C/One.2001.mkv",
                        resource_library_id="one",
                    )
                )
                # A caller that cannot supply a canonical path at all stays on the
                # conservative identity instead of being answered "free": the
                # record's own library-relative path still names unfinished work.
                conservative = repository.find_owned_source_work(
                    storage_id="source",
                    source_path="One.2001.mkv",
                    resource_library_id="one",
                )
                self.assertIsNotNone(conservative)
                # ...and that conservative answer never leaves the record's own
                # binding: the same relative name in the other binding names the
                # other root's own work, never this one's.
                other = repository.find_owned_source_work(
                    storage_id="source",
                    source_path="One.2001.mkv",
                    resource_library_id="two",
                )
                self.assertIsNotNone(other)
                self.assertEqual("admission-b", other["discoveryId"])


def source_version_evidence_from(fingerprint):
    from mediaflow.domain.source_evidence import stored_source_version_evidence

    return stored_source_version_evidence(fingerprint.evidence)


class ManualRecoveryPreparationPersistenceTests(unittest.TestCase):
    def test_preparation_round_trips_and_supersedes_without_authority(self) -> None:
        """A prepared summary persists, supersedes and never invents authority."""

        from mediaflow.domain.manual_recovery import (
            ManualRecoveryPreparation,
            ManualRecoveryPreparationStatus,
        )

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "preparations.sqlite3")
            now = datetime(2026, 10, 17, tzinfo=UTC)
            with SQLiteTaskRepository(database) as repository:
                repository.create_manual_intent_with_audit(
                    _manual_intent("intent-1"),
                    _manual_items("intent-1"),
                    _manual_audit("intent-1"),
                )
                task_id, item_id = self._source_task_and_item(repository)
                self._create_preview(repository, "preview-1")
                preparation = ManualRecoveryPreparation(
                    "prep-1",
                    task_id,
                    item_id,
                    "analysis-task-1",
                    "intent-1",
                    "preview-1",
                    1,
                    "b" * 64,
                    "c" * 64,
                    "snap-1",
                    "digest-1",
                    "operator",
                    ManualRecoveryPreparationStatus.PREPARED,
                    now,
                    now,
                )
                repository.create_manual_recovery_preparation(preparation)
                stored = repository.get_manual_recovery_preparation("prep-1")
                assert stored is not None
                assert stored.authorization_id is None
                assert stored.execution_id is None
                assert stored.intent_version == 1
                assert stored.status is ManualRecoveryPreparationStatus.PREPARED
                assert repository.get_current_manual_recovery_preparation(task_id, item_id)
                assert repository.list_manual_recovery_preparations(task_id, item_id)

                # A prepared summary must not claim execution authority.
                with self.assertRaises(ValueError):
                    repository.create_manual_recovery_preparation(
                        replace(preparation, preparation_id="prep-bad", authorization_id="a")
                    )

                superseded = repository.supersede_manual_recovery_preparation("prep-1", now=now)
                assert superseded.status is ManualRecoveryPreparationStatus.SUPERSEDED
                assert repository.get_current_manual_recovery_preparation(task_id, item_id) is None

            # Reopening preserves the exact record; the historical row is intact.
            with SQLiteTaskRepository(database) as reopened:
                stored = reopened.get_manual_recovery_preparation("prep-1")
                assert stored is not None
                assert stored.status is ManualRecoveryPreparationStatus.SUPERSEDED
                assert stored.authorization_id is None

    def test_new_library_installs_no_retired_old_chain_columns(self) -> None:
        """Task55.3 B55.3-02: a fresh library has no retired old-chain summary column.

        ``analysis_continuation_id``/``analysis_result_id`` only served the
        retired old recovery chain.  A fresh library installs the current
        summary shape without them, and the current insert still round-trips
        an exact summary with its analysis Task identity.
        """

        from mediaflow.domain.manual_recovery import (
            ManualRecoveryPreparation,
            ManualRecoveryPreparationStatus,
        )

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "fresh.sqlite3")
            now = datetime(2026, 10, 17, tzinfo=UTC)
            with SQLiteTaskRepository(database) as repository:
                repository.create_manual_intent_with_audit(
                    _manual_intent("intent-1"),
                    _manual_items("intent-1"),
                    _manual_audit("intent-1"),
                )
                task_id, item_id = self._source_task_and_item(repository)
                self._create_preview(repository, "preview-1")
                repository.create_manual_recovery_preparation(
                    ManualRecoveryPreparation(
                        "prep-1",
                        task_id,
                        item_id,
                        "analysis-task-1",
                        "intent-1",
                        "preview-1",
                        1,
                        "b" * 64,
                        "c" * 64,
                        "snap-1",
                        "digest-1",
                        "operator",
                        ManualRecoveryPreparationStatus.PREPARED,
                        now,
                        now,
                    )
                )
            with sqlite3.connect(database) as connection:
                columns = [
                    row[1]
                    for row in connection.execute(
                        "PRAGMA table_info(manual_recovery_preparations)"
                    ).fetchall()
                ]
                self.assertNotIn("analysis_continuation_id", columns)
                self.assertNotIn("analysis_result_id", columns)
                self.assertIn("analysis_task_id", columns)
            with SQLiteTaskRepository(database) as reopened:
                stored = reopened.get_manual_recovery_preparation("prep-1")
                assert stored is not None
                self.assertEqual("analysis-task-1", stored.analysis_task_id)
                self.assertEqual("preview-1", stored.preview_id)
                self.assertEqual("b" * 64, stored.checkpoint_version)

    _MANUAL_RECOVERY_PREPARATIONS_BASE_COLUMNS = """
        preparation_id TEXT PRIMARY KEY, source_task_id TEXT NOT NULL,
        source_item_id TEXT NOT NULL,
        analysis_continuation_id TEXT NOT NULL,
        analysis_task_id TEXT NOT NULL,
        analysis_result_id TEXT NOT NULL,
        intent_id TEXT NOT NULL, preview_id TEXT NOT NULL UNIQUE,
        intent_version INTEGER NOT NULL,
        checkpoint_version TEXT NOT NULL,
        input_fingerprint TEXT NOT NULL,
        configuration_snapshot_id TEXT NOT NULL,
        configuration_snapshot_digest TEXT NOT NULL,
        actor TEXT NOT NULL, status TEXT NOT NULL, current INTEGER NOT NULL,
        authorization_id TEXT UNIQUE, execution_id TEXT,
        selected_item_ids_json TEXT NOT NULL DEFAULT '[]',
        allow_overwrite INTEGER NOT NULL DEFAULT 0,
        allow_source_cleanup INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(source_task_id) REFERENCES tasks(task_id),
        FOREIGN KEY(source_item_id) REFERENCES task_items(item_id),
        FOREIGN KEY(analysis_continuation_id)
            REFERENCES recovery_continuations(continuation_id),
        FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id),
        FOREIGN KEY(preview_id) REFERENCES manual_previews(preview_id),
        FOREIGN KEY(authorization_id)
            REFERENCES manual_execution_authorizations(authorization_id),
        FOREIGN KEY(execution_id) REFERENCES manual_executions(execution_id)
    """

    _RECOVERY_CONTINUATIONS_BASE_COLUMNS = """
        continuation_id TEXT PRIMARY KEY, request_id TEXT NOT NULL,
        source_task_id TEXT NOT NULL, source_item_id TEXT NOT NULL,
        checkpoint_version TEXT NOT NULL,
        configuration_snapshot_id TEXT NOT NULL,
        configuration_snapshot_digest TEXT NOT NULL,
        boundary TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, actor TEXT NOT NULL,
        new_task_id TEXT, new_result_id TEXT,
        started_at TEXT, completed_at TEXT, error TEXT, recovery TEXT,
        authority_statement TEXT NOT NULL
    """

    def _seed_base_shaped_summary_library(self, database: Path) -> dict[str, object]:
        """Install the retired Base-shaped summary table with real rows.

        The Base created ``manual_recovery_preparations`` with the two retired
        old-chain columns as ``NOT NULL`` without a default.  Current-flow
        summaries were stored with empty strings there; an executed old chain
        additionally left its continuation/result references in one row.  The
        inert ``recovery_continuations`` table of such a database keeps its
        row as retired history.  The runtime marker stays current: a previous
        MediaFlow runtime database is refused at the applicability boundary,
        while this repair path applies to a current store that still carries
        the retired table shape.
        """

        from mediaflow.domain.manual_recovery import (
            ManualRecoveryPreparation,
            ManualRecoveryPreparationStatus,
        )

        now = datetime(2026, 10, 17, tzinfo=UTC)
        with SQLiteTaskRepository(database) as repository:
            repository.create_manual_intent_with_audit(
                _manual_intent("intent-1"),
                _manual_items("intent-1"),
                _manual_audit("intent-1"),
            )
            task_id, item_id = self._source_task_and_item(repository)
            for preparation_id, preview_id in (("prep-1", "preview-1"), ("prep-2", "preview-2")):
                self._create_preview(repository, preview_id)
                repository.create_manual_recovery_preparation(
                    ManualRecoveryPreparation(
                        preparation_id,
                        task_id,
                        item_id,
                        "analysis-task-1",
                        "intent-1",
                        preview_id,
                        1,
                        "b" * 64,
                        "c" * 64,
                        "snap-1",
                        "digest-1",
                        "operator",
                        ManualRecoveryPreparationStatus.PREPARED,
                        now,
                        now,
                    )
                )
        with sqlite3.connect(database) as connection:
            rows = connection.execute(
                "SELECT * FROM manual_recovery_preparations ORDER BY preparation_id"
            ).fetchall()
            assert len(rows) == 2
            connection.execute("DROP TABLE manual_recovery_preparations")
            connection.execute(
                "CREATE TABLE manual_recovery_preparations ("
                + self._MANUAL_RECOVERY_PREPARATIONS_BASE_COLUMNS
                + ")"
            )
            for row in rows:
                values = list(row)
                values[3:3] = [""]  # analysis_continuation_id: current-flow empty
                values.insert(5, "")  # analysis_result_id: current-flow empty
                connection.execute(
                    "INSERT INTO manual_recovery_preparations ("
                    "preparation_id, source_task_id, source_item_id, "
                    "analysis_continuation_id, analysis_task_id, analysis_result_id, "
                    "intent_id, preview_id, intent_version, checkpoint_version, "
                    "input_fingerprint, configuration_snapshot_id, "
                    "configuration_snapshot_digest, actor, status, current, "
                    "authorization_id, execution_id, selected_item_ids_json, "
                    "allow_overwrite, allow_source_cleanup, created_at, updated_at) "
                    "VALUES (" + "?, " * 22 + "?)",
                    values,
                )
            # One legacy row carries an executed old chain's references.
            connection.execute(
                "UPDATE manual_recovery_preparations SET analysis_continuation_id='chain-c-1', "
                "analysis_result_id='chain-r-1' WHERE preparation_id='prep-2'"
            )
            connection.execute(
                "CREATE TABLE recovery_continuations ("
                + self._RECOVERY_CONTINUATIONS_BASE_COLUMNS
                + ")"
            )
            connection.execute(
                """INSERT INTO recovery_continuations (
                    continuation_id, request_id, source_task_id, source_item_id,
                    checkpoint_version, configuration_snapshot_id,
                    configuration_snapshot_digest, boundary, status,
                    created_at, updated_at, actor, authority_statement
                ) VALUES ('chain-c-1', 'request-legacy', ?, ?, ?, 'snap-1', 'digest-1',
                          'manual_recovery', 'completed', ?, ?, 'operator', 'retired')""",
                (task_id, item_id, "b" * 64, now.isoformat(), now.isoformat()),
            )
            connection.commit()
        return {"task_id": task_id, "item_id": item_id, "now": now}

    def test_legacy_summary_shape_rebuilds_without_retired_columns(self) -> None:
        """The minimal structure adjustment keeps every valid summary byte-for-byte.

        A current store that still carries the Base-shaped summary table opens
        with the candidate: the two retired old-chain columns leave the summary
        table, every summary keeps its identity, pin, checkpoint version,
        preview relation and status, a new current insert is accepted, and the
        retired ``recovery_continuations`` history of the same database is not
        deleted.
        """

        from mediaflow.domain.manual_recovery import (
            ManualRecoveryPreparation,
            ManualRecoveryPreparationStatus,
        )

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "legacy.sqlite3")
            seeded = self._seed_base_shaped_summary_library(database)
            with SQLiteTaskRepository(database) as reopened:
                self.assertEqual(SCHEMA_VERSION, reopened.schema_version)
                stored = reopened.get_manual_recovery_preparation("prep-1")
                assert stored is not None
                self.assertEqual("analysis-task-1", stored.analysis_task_id)
                self.assertEqual("intent-1", stored.intent_id)
                self.assertEqual("preview-1", stored.preview_id)
                self.assertEqual("b" * 64, stored.checkpoint_version)
                self.assertEqual("c" * 64, stored.input_fingerprint)
                self.assertEqual("operator", stored.actor)
                self.assertIs(ManualRecoveryPreparationStatus.PREPARED, stored.status)
                self.assertIsNone(stored.authorization_id)
                self.assertIsNone(stored.execution_id)
                current = reopened.get_current_manual_recovery_preparation(
                    seeded["task_id"], seeded["item_id"]
                )
                assert current is not None
                self.assertEqual("prep-2", current.preparation_id)
                # The current insert (which no longer writes retired fields)
                # works on the rebuilt table.
                self._create_preview(reopened, "preview-3")
                reopened.create_manual_recovery_preparation(
                    ManualRecoveryPreparation(
                        "prep-3",
                        seeded["task_id"],
                        seeded["item_id"],
                        "analysis-task-1",
                        "intent-1",
                        "preview-3",
                        1,
                        "d" * 64,
                        "e" * 64,
                        "snap-1",
                        "digest-1",
                        "operator",
                        ManualRecoveryPreparationStatus.PREPARED,
                        seeded["now"],
                        seeded["now"],
                    )
                )
                superseded = reopened.supersede_manual_recovery_preparation(
                    "prep-3", now=seeded["now"]
                )
                self.assertIs(ManualRecoveryPreparationStatus.SUPERSEDED, superseded.status)
            with sqlite3.connect(database) as connection:
                columns = [
                    row[1]
                    for row in connection.execute(
                        "PRAGMA table_info(manual_recovery_preparations)"
                    ).fetchall()
                ]
                self.assertNotIn("analysis_continuation_id", columns)
                self.assertNotIn("analysis_result_id", columns)
                self.assertIn("analysis_task_id", columns)
                self.assertEqual(
                    3,
                    connection.execute(
                        "SELECT COUNT(*) FROM manual_recovery_preparations"
                    ).fetchone()[0],
                )
                # The retired old-chain history of the same database stays.
                self.assertEqual(
                    1,
                    connection.execute("SELECT COUNT(*) FROM recovery_continuations").fetchone()[0],
                )

    def test_legacy_rebuild_failure_keeps_previous_shape_rows_and_marker(self) -> None:
        """A failed rebuild is atomic: the previous shape and every row survive.

        An injected failure during the rebuild aborts initialization inside the
        ``_initialize`` transaction; the database keeps the Base shape, every
        summary row including its retired references, and its schema marker,
        and a later open without the fault completes the rebuild safely.
        """

        from unittest.mock import patch

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "legacy.sqlite3")
            self._seed_base_shaped_summary_library(database)
            original_connect = sqlite3.connect
            state = {"raised": False}

            class _FailingConnection(sqlite3.Connection):
                def execute(self, sql, *args, **kwargs):
                    if (
                        not state["raised"]
                        and isinstance(sql, str)
                        and "CREATE TABLE manual_recovery_preparations_migrate58" in sql
                    ):
                        state["raised"] = True
                        raise sqlite3.OperationalError("injected rebuild failure")
                    return super().execute(sql, *args, **kwargs)

            def _patched_connect(*args, **kwargs):
                kwargs.setdefault("factory", _FailingConnection)
                return original_connect(*args, **kwargs)

            with patch.object(sqlite3, "connect", _patched_connect):
                with self.assertRaises(sqlite3.OperationalError):
                    SQLiteTaskRepository(database)
            self.assertTrue(state["raised"])

            def _facts() -> tuple[list[str], int, str]:
                with sqlite3.connect(database) as connection:
                    columns = [
                        row[1]
                        for row in connection.execute(
                            "PRAGMA table_info(manual_recovery_preparations)"
                        ).fetchall()
                    ]
                    count = connection.execute(
                        "SELECT COUNT(*) FROM manual_recovery_preparations"
                    ).fetchone()[0]
                    marker = connection.execute(
                        "SELECT version FROM schema_version WHERE component='runtime'"
                    ).fetchone()[0]
                return columns, count, str(marker)

            columns, count, marker = _facts()
            self.assertIn("analysis_continuation_id", columns)
            self.assertIn("analysis_result_id", columns)
            self.assertEqual(2, count)
            self.assertEqual(str(SCHEMA_VERSION), marker)
            with SQLiteTaskRepository(database) as reopened:
                self.assertEqual(SCHEMA_VERSION, reopened.schema_version)
                stored = reopened.get_manual_recovery_preparation("prep-1")
                assert stored is not None
                self.assertEqual("preview-1", stored.preview_id)
                assert reopened.get_manual_recovery_preparation("prep-2") is not None
            columns, count, marker = _facts()
            self.assertNotIn("analysis_continuation_id", columns)
            self.assertNotIn("analysis_result_id", columns)
            self.assertEqual(2, count)
            self.assertEqual(str(SCHEMA_VERSION), marker)

    @staticmethod
    def _create_preview(repository: SQLiteTaskRepository, preview_id: str) -> None:
        from mediaflow.domain.manual_organize_preview import (
            ManualOrganizePreview,
            ManualPreviewItem,
            ManualPreviewStatus,
        )

        intent = _manual_intent("intent-1")
        (item,) = intent.items
        preview_item = ManualPreviewItem(
            preview_item_id=f"{preview_id}-item",
            preview_id=preview_id,
            intent_id=intent.intent_id,
            item_id=item.item_id,
            position=item.position,
            intent_version=intent.version,
            item_version=item.version,
            source=item.source,
            choice=item.choice,
            configuration_snapshot_id=intent.snapshot_id,
            configuration_snapshot_digest=intent.snapshot_digest,
            source_fingerprint=item.source.fingerprint,
            input_fingerprint="c" * 64,
        )
        repository.create_manual_preview(
            ManualOrganizePreview(
                preview_id,
                intent.intent_id,
                "operator",
                intent.version,
                intent.snapshot_id,
                intent.snapshot_digest,
                ManualPreviewStatus.FAILED,
                (preview_item,),
                intent.created_at,
                intent.updated_at,
            )
        )

    def _source_task_and_item(self, repository):
        from mediaflow.application.task_runtime import PersistentTaskCoordinator
        from mediaflow.domain.task_persistence import TaskItemStatus

        coordinator = PersistentTaskCoordinator(repository, repository)
        task = coordinator.create(
            "manual_organize",
            execute_authorized=False,
            item_limit=1,
            configuration_snapshot_id="snap-1",
            configuration_snapshot_digest="digest-1",
            require_configuration_snapshot=True,
        )
        item = coordinator.begin_item(
            task.task_id, "source", "source", "Media/One.2001.mkv", "Media/One.2001.mkv"
        )
        repository.upsert_item(replace(item, status=TaskItemStatus.FAILED, stage="failed"))
        repository.release(item.storage_id, item.source_path, item.task_id)
        return task.task_id, item.item_id


def _manual_intent(intent_id: str):
    from mediaflow.domain.manual_organize import (
        ManualConfigurationSnapshot,
        ManualIntentStatus,
        ManualOrganizeIntent,
    )

    now = datetime(2026, 10, 4, tzinfo=UTC)
    return ManualOrganizeIntent(
        intent_id,
        "operator",
        "snap-base",
        "digest-base",
        ManualIntentStatus.OPEN,
        1,
        now,
        now,
        _manual_items(intent_id),
        ManualConfigurationSnapshot("snap-base", "digest-base", (), (), (), (), ()),
        "continue to an exact zero-mutation Preview",
        None,
        (),
    )


def _manual_items(intent_id: str):
    from mediaflow.domain.manual_organize import (
        ManualChoice,
        ManualIntentItem,
        ManualIntentItemStatus,
        ManualSourceIdentity,
    )

    now = datetime(2026, 10, 4, tzinfo=UTC)
    source = ManualSourceIdentity(
        source_id="occ-base",
        storage_id="storage-base",
        resource_library_id="library-base",
        path="Movies/One.2001.mkv",
        filename="One.2001.mkv",
        extension="mkv",
        size=512,
        modified_at=now,
        observed_at=now,
        stable_since=None,
        occurrence_id="occ-base",
        fingerprint="a" * 64,
        fingerprint_algorithm="storage-entry-sha256",
        fingerprint_evidence={"source": "storage_entry"},
        occurrence_state="verified",
    )
    return (
        ManualIntentItem(
            "item-base",
            intent_id,
            0,
            source,
            ManualChoice("A", None, "A", "A", "A"),
            ManualIntentItemStatus.READY,
            None,
            1,
            now,
            now,
        ),
    )


def _manual_audit(intent_id: str):
    from mediaflow.domain.manual_organize import ManualIntentAudit

    now = datetime(2026, 10, 4, tzinfo=UTC)
    return ManualIntentAudit(
        "audit-base", intent_id, None, "operator", "created_from_storage_source", {}, {}, now
    )


class FreshRuntimeStructureTests(unittest.TestCase):
    def test_fresh_database_has_the_complete_current_structure(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "fresh.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                self.assertEqual(SCHEMA_VERSION, repository.schema_version)
                discovery_columns = {
                    row["name"]
                    for row in repository._connection.execute(
                        "PRAGMA table_info(media_discoveries)"
                    ).fetchall()
                }
                self.assertNotIn("recovery_source_task_id", discovery_columns)
                self.assertNotIn("recovery_excluded_paths_json", discovery_columns)
                preview_columns = {
                    row["name"]
                    for row in repository._connection.execute(
                        "PRAGMA table_info(manual_previews)"
                    ).fetchall()
                }
                self.assertNotIn("recovery_source_task_id", preview_columns)
                item_columns = {
                    row["name"]
                    for row in repository._connection.execute(
                        "PRAGMA table_info(task_items)"
                    ).fetchall()
                }
                self.assertTrue(
                    {"source_occurrence_id", "source_fingerprint", "source_fingerprint_state"}
                    <= item_columns
                )
                indexes = {
                    row["name"]
                    for row in repository._connection.execute(
                        "SELECT name FROM sqlite_master WHERE type='index'"
                    ).fetchall()
                }
                self.assertIn("task_items_source_occurrence", indexes)
                self.assertIn("task_scheduling_admission_request", indexes)


if __name__ == "__main__":
    unittest.main()


if __name__ == "__main__":
    unittest.main()
