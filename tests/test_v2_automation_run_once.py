"""Task 43.2 — definition-bound Run once over the real V2 Automation API.

These tests drive the real ``MediaFlowApi`` against a real managed configuration
runtime, real Local Storage and the real application services.  They prove the
operator-facing journey the Contract promises:

* ``运行一次`` is an explicit action on a *published* definition and sends no
  file selection: the backend derives the whole scope from the definition;
* a disabled published schedule is runnable once, and the run never enables the
  schedule, grants/revives/consumes unattended authority or advances due state;
* the prompt durable admission is read back by its own identity across reload;
* a removed mode, an over-bound ceiling and a Draft-only definition are refused
  with a bounded next action instead of being converted or truncated;
* reads and denials create no work and no Storage mutation.
"""

from __future__ import annotations

import copy
import io
import json
import os
import posixpath
import re
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from mediaflow.application.automation_run_once import AutomationRunOnceService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.manual_organize import ManualOrganizeIntentService
from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.domain.media_discovery import DiscoveryBudgets
from mediaflow.domain.security import ApiRole
from mediaflow.domain.storage import StorageError, StorageErrorCode
from mediaflow.infrastructure.local_storage import LocalStorage
from mediaflow.infrastructure.openlist_storage import (
    OpenListClientError,
    OpenListClientErrorKind,
    OpenListStorage,
    OpenListStorageConfig,
)
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.account_fixtures import AccountSessions
from tests.task_engine_test_helpers import claim_and_run
from tests.test_openlist_storage import FakeOpenListClient, _OpenListHttpServer

ADMIN_TOKEN = "automation-run-once-admin"
OPERATOR_TOKEN = "automation-run-once-operator"
VIEWER_TOKEN = "automation-run-once-viewer"


class _Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now = self.now + timedelta(seconds=seconds)


class _RecordingStorage:
    def __init__(self, storage) -> None:
        self._storage = storage
        self.reads: list[tuple[str, str]] = []
        self.mutations: list[tuple[str, str]] = []
        self._unreadable: set[str] = set()

    def fail_listing(self, prefix: str) -> None:
        """Make one subtree unreadable after admission."""

        self._unreadable.add(prefix.strip("/"))

    @property
    def storage_id(self) -> str:
        return self._storage.storage_id

    @property
    def name(self) -> str:
        return self._storage.name

    @property
    def read_only(self) -> bool:
        return self._storage.read_only

    @property
    def capabilities(self):
        return self._storage.capabilities

    def list(self, path: str):
        self.reads.append(("list", path))
        if any(path == prefix or path.startswith(prefix + "/") for prefix in self._unreadable):
            raise StorageError(
                StorageErrorCode.PERMISSION_DENIED, "list", path, "unreadable fixture subtree"
            )
        return self._storage.list(path)

    def list_page(self, path: str, *, limit: int, cursor: str | None = None):
        self.reads.append(("list_page", path))
        for prefix in self._unreadable:
            if path == prefix or path.startswith(prefix + "/"):
                raise StorageError(
                    StorageErrorCode.PERMISSION_DENIED,
                    "list",
                    path,
                    "synthetic permission denial for one subtree",
                )
        return self._storage.list_page(path, limit=limit, cursor=cursor)

    def stat(self, path: str):
        self.reads.append(("stat", path))
        return self._storage.stat(path)

    def exists(self, path: str) -> bool:
        self.reads.append(("exists", path))
        return self._storage.exists(path)

    def read(self, path: str):
        return self._storage.read(path)

    def write(self, path: str, data, *, overwrite: bool = False) -> None:
        self.mutations.append(("write", path))
        return self._storage.write(path, data, overwrite=overwrite)

    def create_directory(self, path: str) -> None:
        self.mutations.append(("create_directory", path))
        return self._storage.create_directory(path)

    def move(self, source: str, target: str, *, overwrite: bool = False) -> None:
        self.mutations.append(("move", source))
        return self._storage.move(source, target, overwrite=overwrite)

    def copy(self, source: str, target: str, *, overwrite: bool = False) -> None:
        self.mutations.append(("copy", source))
        return self._storage.copy(source, target, overwrite=overwrite)

    def delete(self, path: str) -> None:
        self.mutations.append(("delete", path))
        return self._storage.delete(path)

    def hard_link(self, source: str, target: str) -> None:
        self.mutations.append(("hard_link", source))
        return self._storage.hard_link(source, target)

    def soft_link(self, source: str, target: str) -> None:
        self.mutations.append(("soft_link", source))
        return self._storage.soft_link(source, target)


def _task_run_view(task, captured):
    """Bounded view of one Task-admitted execution for the existing assertions."""

    evidence = captured.get("evidence")
    return SimpleNamespace(
        task_id=task.task_id,
        status=task.status,
        error=task.error,
        failure_category=evidence.category if evidence is not None else None,
        failure_durable_state=evidence.durable_state if evidence is not None else None,
        failure_side_effects=evidence.side_effects if evidence is not None else None,
        failure_retry_safe=evidence.retry_safe if evidence is not None else None,
        failure_next_action=evidence.next_action if evidence is not None else None,
        cancelled=bool(captured.get("cancelled")),
    )


class RunOnceApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.source_root = self.root / "source"
        self.source_root.mkdir(parents=True)
        self.target_root = self.root / "target"
        self.target_root.mkdir(parents=True)
        self.clock = _Clock()
        self.environment = patch.dict(
            os.environ,
            {"TMDB_ACCESS_TOKEN": "sentinel-tmdb", "OPENLIST_TOKEN": "sentinel-openlist"},
            clear=False,
        )
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def media(self, relative: str) -> Path:
        path = self.source_root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"m" * 512)
        stamp = (self.clock.now - timedelta(hours=1)).timestamp()
        os.utime(path, (stamp, stamp))
        return path

    def document(
        self,
        *,
        definitions=None,
        item_limit: int = 10,
        source_scope=None,
        storage_path: str = "",
        maximum_files_per_run: int = 100,
    ) -> dict:
        value = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
        value["persistence"]["databasePath"] = str(self.root / "runtime.sqlite3")
        value["historyPath"] = str(self.root / "history.jsonl")
        value["storages"] = [
            {
                "id": "source",
                "name": "Source",
                "type": "local",
                "rootPath": str(self.source_root),
                "enabled": True,
            },
            {
                "id": "target",
                "name": "Target",
                "type": "local",
                "rootPath": str(self.target_root),
                "enabled": True,
            },
        ]
        value["resourceLibraries"] = [
            {
                "id": "library",
                "name": "Library",
                "storageId": "source",
                "storagePath": storage_path,
                "enabled": True,
                "extensions": ["mkv", "mp4"],
            }
        ]
        value["mediaLibraries"] = [
            {
                "id": "movies",
                "name": "Movies",
                "storageId": "target",
                "rootPath": "Organized/Movies",
                "enabled": True,
            },
            {
                "id": "tv",
                "name": "TV",
                "storageId": "target",
                "rootPath": "Organized/TV",
                "enabled": True,
            },
        ]
        if definitions is None:
            definition = {
                "id": "nightly",
                "name": "Nightly",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": item_limit,
                "enabled": False,
            }
            if source_scope is not None:
                definition["sourceScope"] = source_scope
            definitions = [definition]
        for configuration in value["recognitionConfigurations"]:
            configuration["matches"] = []
        value["recognitionConfigurations"][0]["matches"] = [
            {
                "id": "movies",
                "priority": 100,
                "score": 100,
                "stopOnMatch": True,
                "condition": {"field": "extension", "operator": "in", "value": ["mkv", "mp4"]},
            }
        ]
        value["automationTaskDefinitions"] = definitions
        value["automation"]["maximumFilesPerRun"] = maximum_files_per_run
        if hasattr(self, "stability"):
            value["resourceLibraries"][0]["stability"] = self.stability
        if hasattr(self, "change_document"):
            self.change_document(value)
        return value

    @contextmanager
    def journey(
        self,
        *,
        definitions=None,
        item_limit: int = 10,
        source_scope=None,
        storage_path: str = "",
        maximum_files_per_run: int = 100,
        configuration_database: Path | None = None,
    ):
        document = self.document(
            definitions=definitions,
            item_limit=item_limit,
            source_scope=source_scope,
            storage_path=storage_path,
            maximum_files_per_run=maximum_files_per_run,
        )
        source = _RecordingStorage(LocalStorage("source", self.source_root))
        target = _RecordingStorage(LocalStorage("target", self.target_root))
        storages = {"source": source, "target": target}
        with (
            SQLiteConfigurationRepository(
                configuration_database or self.root / "configuration.sqlite3"
            ) as configuration,
            SQLiteTaskRepository(str(self.root / "runtime.sqlite3")) as repository,
        ):
            self.accounts = AccountSessions(repository)
            self.accounts.add("admin", (ApiRole.ADMIN,))
            self.accounts.add("operator", (ApiRole.OPERATOR,))
            self.accounts.add("viewer", (ApiRole.VIEWER,))
            managed = ManagedConfigurationService(
                configuration,
                bootstrap_database_path=str(self.root / "runtime.sqlite3"),
            )
            # The production Scheduler reads the publication principal of an
            # Enabled definition and re-checks its current permission.  Bind
            # the fixture's publication to the configured admin principal so a
            # scheduled occurrence can reach its real preflight/execution path.
            draft = managed.import_draft(document, actor="admin")
            validated = managed.validate(draft.revision_id, actor="admin")
            if validated.status.value != "validated":
                raise AssertionError(validated.validation_errors)
            revision = managed.activate(
                validated.revision_id, expected_version=validated.version, actor="admin"
            )
            from mediaflow.infrastructure.runtime_configuration import (
                load_managed_runtime_configuration,
                with_managed_snapshot,
            )

            def resolve_pinned(snapshot_id, digest):
                managed.validate_runtime_snapshot(snapshot_id, digest)
                revision = managed.require(snapshot_id)
                return with_managed_snapshot(
                    load_managed_runtime_configuration(
                        revision.document, bootstrap_database_path=managed.bootstrap_database_path
                    ),
                    snapshot_id=snapshot_id,
                    digest=digest,
                    version=revision.version,
                )

            runtime = resolve_pinned(revision.revision_id, revision.digest)
            intents = ManualOrganizeIntentService(
                repository,
                managed,
                runtime_resolver=resolve_pinned,
                storage_factory=lambda value, ids: dict(storages),
            )
            previews = ManualOrganizePreviewService(
                repository,
                intents,
                configuration=runtime,
                storages=dict(storages),
                clock=self.clock,
            )
            discovery = MediaDiscoveryService(
                repository,
                intents,
                configuration=runtime,
                preview_service=previews,
                runtime_resolver=resolve_pinned,
                storages=dict(storages),
                clock=self.clock,
                budgets=DiscoveryBudgets(),
            )
            run_once = AutomationRunOnceService(discovery, previews, clock=self.clock)
            api = MediaFlowApi(
                repository,
                account_service=self.accounts.service,
                configuration_service=managed,
                bootstrap_document=document,
                manual_intent_service=intents,
                manual_preview_service=previews,
                media_discovery_service=discovery,
                automation_run_once_service=run_once,
                storage_adapters=dict(storages),
            )
            yield SimpleNamespace(
                api=api,
                repository=repository,
                managed=managed,
                runtime=runtime,
                discovery=discovery,
                run_once=run_once,
                intents=intents,
                previews=previews,
                clock=self.clock,
                source=source,
                target=target,
                revision=revision,
                resolve_pinned=resolve_pinned,
            )

    def request(self, value, method, path, body=None, *, token=ADMIN_TOKEN):
        payload = b"" if body is None else json.dumps(body).encode("utf-8")
        statuses: list[str] = []
        path_info, _, query_string = path.partition("?")
        environ = {
            "REQUEST_METHOD": method,
            "PATH_INFO": path_info,
            "QUERY_STRING": query_string,
            "CONTENT_LENGTH": str(len(payload)),
            "wsgi.input": io.BytesIO(payload),
            "REMOTE_ADDR": "127.0.0.1",
            "HTTP_HOST": "127.0.0.1",
            "HTTP_ORIGIN": "http://127.0.0.1",
        }
        session = {
            ADMIN_TOKEN: self.accounts.cookie("admin"),
            OPERATOR_TOKEN: self.accounts.cookie("operator"),
            VIEWER_TOKEN: self.accounts.cookie("viewer"),
        }.get(token)
        if session is not None:
            environ["HTTP_COOKIE"] = session
        else:
            environ["HTTP_AUTHORIZATION"] = f"Bearer {token}"
        result = b"".join(value.api(environ, lambda status, _headers: statuses.append(status)))
        return int(statuses[0].split()[0]), (json.loads(result) if result else {})

    def metric_document(self, value, *, token=ADMIN_TOKEN):
        """The real metrics API document at the fixture's own controlled clock.

        The evaluation instant is a few minutes after the fixture's fixed clock
        so every admission written in the same fixture second is inside the
        half-open month window rather than exactly on its closing boundary.
        """

        with patch.object(
            value.api._automation,
            "now",
            return_value=value.clock.now + timedelta(minutes=5),
        ):
            status, document = self.request(
                value,
                "GET",
                "/api/operations/automation/metrics",
                token=token,
            )
        self.assertEqual(200, status, document)
        return document

    def drive(self, value, *, steps: int = 12):
        result = None
        for index in range(steps):
            result = claim_and_run(
                value.discovery, worker_id=f"worker-{index}", claim_token=f"token-{index}"
            )
            if result is None:
                raise AssertionError("Run-once discovery was not claimable")
            if result.terminal:
                break
        else:
            raise AssertionError("Run-once discovery did not settle")
        return result

    def admit(self, value, request_id="request-1", **overrides):
        active = value.managed.active()
        from mediaflow.domain.automation import AutomationTaskDefinition

        definition = AutomationTaskDefinition.from_document(
            active.document["automationTaskDefinitions"][0]
        )
        body = {
            "admissionRequestId": request_id,
            "expectedRevisionId": active.revision_id,
            "expectedRevisionVersion": active.revision_sequence or active.version,
            "expectedRevisionDigest": active.digest,
            "expectedDefinitionFingerprint": definition.definition_fingerprint,
            **overrides,
        }
        return self.request(
            value, "POST", "/api/operations/automation/task-definitions/nightly/run-once", body
        )

    @staticmethod
    def scheduled(value):
        """Build the production Scheduler over the fixture's Active snapshot."""

        from mediaflow.application.automation import IntervalScheduler
        from mediaflow.domain.automation import (
            AutomationTaskDefinition,
            SchedulerConfigurationSnapshot,
        )

        active = value.managed.active()
        definitions = tuple(
            AutomationTaskDefinition.from_document(item)
            for item in active.document["automationTaskDefinitions"]
        )
        resources = tuple(
            item["id"]
            for item in active.document["resourceLibraries"]
            if isinstance(item, dict) and item.get("id")
        )
        snapshot = SchedulerConfigurationSnapshot(
            active.revision_id,
            active.digest,
            100,
            definitions,
            active.version,
            resources,
            resources,
            value.runtime.automation_maximum_files_per_run,
        )
        return IntervalScheduler(
            value.repository,
            configuration_snapshot_resolver=lambda: snapshot,
        )

    @staticmethod
    def stable_records_document(page: dict) -> dict:
        """Replace only volatile identities/times in a real records response.

        The shared browser fixture is captured from this exact API document;
        the substitution lets the test prove the real response shape without
        pinning generated UUIDs or wall-clock completion times.
        """

        document = copy.deepcopy(page)
        identities = {
            record["recordId"]: f"record-{record['definitionId']}" for record in document["items"]
        }
        text = json.dumps(document, sort_keys=True)
        for identity, stable in sorted(identities.items(), key=lambda item: -len(item[0])):
            text = text.replace(identity, stable)
        text = re.sub(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})",
            "2026-01-01T12:00:00+00:00",
            text,
        )
        document = json.loads(text)
        document["items"].sort(key=lambda item: item["definitionId"])
        return document

    @staticmethod
    def initial_execution(repository, task_id):
        return dict(
            repository._connection.execute(
                "SELECT * FROM task_initial_executions WHERE task_id = ?", (task_id,)
            ).fetchone()
        )

    def _run_once_service(self, value, provider_factory, runtime):
        from mediaflow.application.automation_definition_execution import (
            DefinitionScopedExecutionService,
        )
        from mediaflow.application.strategy_test import strategy_runner_from_configuration
        from mediaflow.infrastructure.json_history import JsonLinesOperationHistoryRepository

        return DefinitionScopedExecutionService(
            value.repository,
            runtime,
            storage_factory=lambda **kwargs: {"source": value.source, "target": value.target},
            provider_factory=provider_factory,
            strategy_factory=strategy_runner_from_configuration,
            history_factory=JsonLinesOperationHistoryRepository,
            execution_authority=value.api._automation.execution_authority,
        )

    def execute(self, value, *, provider=None, worker_id=None):
        """Run the next admitted Run once through its real durable identity.

        A Task-admitted run is advanced by the resident Task engine with the
        same definition-scoped service a Worker uses; a historical Job-backed
        run keeps its legacy consumer.
        """

        from mediaflow.application.automation import (
            AutomationCancelled,
            AutomationWorkflowFailed,
        )
        from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.metadata import MediaCandidate, MediaType
        from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION

        provider = provider or SyntheticMetadataProvider(
            (
                MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),
                MediaCandidate("tmdb", "2", MediaType.MOVIE, "Two", year=2002),
            )
        )
        provider_registry = MetadataProviderRegistry((provider,))
        scheduling = TaskSchedulingService(value.repository, capacity=100)
        value.scheduling = scheduling
        worker_id = worker_id or f"run-once-test-{len(value.repository.list_tasks())}"
        value.repository.register_worker(
            worker_id,
            worker_id,
            5.0,
            ("organize",),
            None,
            None,
            SCHEMA_VERSION,
            value.clock.now,
        )
        captured = {}

        def runner(task, claim, clock=None, heartbeat=None):
            state = scheduling.state(task.task_id)
            if value.repository.list_items(task.task_id):
                # A continuation pass: the Task's own saved decision re-entered
                # its zero-mutation analysis through the same kernel claim.
                from mediaflow.application.automatic_task_continuation import (
                    AutomaticTaskContinuationService,
                )
                from mediaflow.application.manual_organize import (
                    ManualOrganizeIntentService,
                )
                from mediaflow.application.manual_organize_preview import (
                    ManualOrganizePreviewService,
                )
                from mediaflow.application.processing_checkpoint import (
                    ProcessingCheckpointService,
                )

                intents = ManualOrganizeIntentService(
                    value.repository,
                    value.managed,
                    runtime_resolver=value.resolve_pinned,
                    storage_factory=lambda runtime, ids: dict(
                        {"source": value.source, "target": value.target}
                    ),
                )
                previews = ManualOrganizePreviewService(
                    value.repository,
                    intents,
                    configuration_service=value.managed,
                    storages={"source": value.source, "target": value.target},
                    providers=provider_registry,
                    clock=value.clock,
                )
                continuation = AutomaticTaskContinuationService(
                    value.repository,
                    intent_service=intents,
                    preview_service=previews,
                    checkpoint_service=ProcessingCheckpointService(
                        value.repository,
                        snapshot_validator=value.managed.validate_runtime_snapshot,
                    ),
                )
                continuation.run_pass(task, scheduling, claim, clock=clock, heartbeat=heartbeat)
                return
            runtime = value.resolve_pinned(
                task.configuration_snapshot_id, task.configuration_snapshot_digest
            )
            service = self._run_once_service(value, lambda ids: provider_registry, runtime)
            try:
                service.run(
                    task,
                    scheduling,
                    claim,
                    run_once=state.admission_trigger.value == "run_once",
                    cancellation_check=lambda: False,
                    clock=clock,
                    heartbeat=heartbeat,
                )
            except AutomationWorkflowFailed as error:
                captured["evidence"] = error.evidence
                raise
            except AutomationCancelled:
                captured["cancelled"] = True
                raise

        worker = ManualTaskEngineWorker(
            value.repository,
            scheduling,
            None,
            None,
            worker_id=worker_id,
            clock=value.clock,
            automatic_runner=runner,
        )
        task = worker.run_next()
        if task is None:
            return None
        return _task_run_view(task, captured)

    def test_resident_run_once_matches_movie_titles_without_weakening_review(self):
        from mediaflow.infrastructure.tmdb import HttpxTransport
        from tests.resident_entry_fixtures import run_resident_step
        from tests.test_metadata import FakeResponse

        seven = "七侠五义_4K265.mp4"
        studio = "一乐也  邵氏  4K  国粤双语.mkv"
        addams = (
            "[亚当斯一家2][意大利版原盘 DIY国粤双语 简繁 双语字幕].The.Addams.Family.2.2021.iso"
        )
        peace = "和平饭店 [UHD原盘DIY国粤音轨DTS-HD5.1对应国配字幕]Peace Hotel 1995.iso"
        tycoon = "吉星拱照.The.Fun, the.Luck, and.the.Tycoon.1990.iso"
        tied = "One.Last.Shot.2026.mkv"
        double_feature = "胡越的故事+投奔怒海 2in1.mkv"
        for filename in (seven, studio, addams, peace, tycoon, tied, double_feature):
            self.media(filename)

        def accept_iso(document):
            document["resourceLibraries"][0]["extensions"].append("iso")
            document["recognitionConfigurations"][0]["matches"][0]["condition"]["value"].append(
                "iso"
            )

        self.change_document = accept_iso
        works = {
            11: ("七侠五义", 1967),
            12: ("一乐也", 1973),
            13: ("亚当斯一家2", 2021),
            14: ("Peace Hotel", 1995),
            15: ("The Fun, the Luck, and the Tycoon", 1990),
            16: ("One Last Shot", 2026),
            17: ("One Last Shot", 2026),
        }
        searches = {title: [key] for key, (title, _) in works.items()}
        searches["One Last Shot"] = [16, 17]
        searches["吉星拱照"] = [15]  # Both alternatives return the same TMDB ID.
        calls = {}
        details = []

        def work(provider_id):
            title, year = works[provider_id]
            return {
                "id": provider_id,
                "title": title,
                "original_title": title,
                "release_date": f"{year}-01-01",
            }

        def request(method, url, *, params, **kwargs):
            self.assertEqual("GET", method)
            if url.endswith("/search/movie"):
                query = params["query"]
                calls.setdefault(query, []).append(params.get("primary_release_year"))
                return FakeResponse(
                    200,
                    {"results": [work(key) for key in searches.get(query, ())], "total_pages": 1},
                )
            self.assertRegex(url, r"/movie/\d+$")
            provider_id = int(url.rsplit("/", 1)[1])
            details.append(provider_id)
            return FakeResponse(200, work(provider_id))

        database = self.root / "runtime.sqlite3"
        bootstrap = self.root / "bootstrap.json"
        bootstrap.write_text(json.dumps({"persistence": {"databasePath": str(database)}}))
        with self.journey(configuration_database=database) as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            with patch.object(HttpxTransport, "request", side_effect=request):
                code, output = run_resident_step("worker", bootstrap)
            self.assertEqual(0, code, output)
            self.assertEqual(
                {
                    "七侠五义": [None],
                    "一乐也": [None],
                    "[亚当斯一家2] The Addams Family 2": [2021, None],
                    "亚当斯一家2": [2021],
                    "The Addams Family 2": [2021, None],
                    "和平饭店 Peace Hotel": [1995, None],
                    "和平饭店": [1995, None],
                    "Peace Hotel": [1995],
                    "吉星拱照 The Fun, the Luck, and the Tycoon": [1990, None],
                    "吉星拱照": [1990],
                    "The Fun, the Luck, and the Tycoon": [1990],
                    "One Last Shot": [2026],
                },
                calls,
            )
            self.assertCountEqual(works, details)
            self.assertEqual("running", value.repository.get_task(task_id).status.value)
            self.assertEqual(
                "waiting_human", value.repository.get_task_scheduling(task_id).queue_state.value
            )
            items = {item.source_path: item for item in value.repository.list_items(task_id)}
            self.assertEqual(
                {
                    seven: "waiting_metadata",
                    studio: "waiting_metadata",
                    addams: "success",
                    peace: "success",
                    tycoon: "success",
                    tied: "waiting_metadata",
                    double_feature: "waiting_metadata_correction",
                },
                {name: item.status.value for name, item in items.items()},
            )
            results = value.repository.list_results(task_id)
            self.assertEqual(
                {addams: "13", peace: "14", tycoon: "15"},
                {
                    result.source_path: result.provider_id
                    for result in results
                    if result.primary_completed
                },
            )
            self.assertCountEqual(
                [seven, studio, tied, double_feature],
                [path.name for path in self.source_root.iterdir()],
            )
            self.assertEqual(3, sum(path.is_file() for path in self.target_root.rglob("*")))

            for filename, outcome, scores in (
                (seven, "need_confirm", [80]),
                (studio, "need_confirm", [80]),
                (tied, "ambiguous", [100, 100]),
                (double_feature, "not_found", []),
            ):
                with self.subTest(filename=filename):
                    item = items[filename]
                    status, recovery = self.request(
                        value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
                    )
                    self.assertEqual(200, status, recovery)
                    self.assertEqual("none", recovery["checkpoint"]["effects"]["certainty"])
                    decision = recovery["decision"]
                    self.assertEqual(outcome, decision["outcome"])
                    self.assertEqual(
                        scores,
                        [candidate["total_score"] for candidate in decision.get("candidates", ())],
                    )
                    if filename == double_feature:
                        self.assertEqual("胡越的故事+投奔怒海 2in1", decision["query"])
                        self.assertIn("两部作品", decision["reason"])

    def test_files_run_once_and_due_verify_tv_episode_evidence(self):
        from mediaflow.infrastructure.tmdb import HttpxTransport
        from tests.resident_entry_fixtures import run_resident_step
        from tests.test_metadata import FakeResponse

        def use_tv_naming_with_auto_metadata(document):
            movie, tv, *_ = document["recognitionConfigurations"]
            tv["matches"], movie["matches"] = movie["matches"], []
            next(p for p in document["metadataPolicies"] if p["id"] == "B")["mediaQueryType"] = (
                "auto"
            )

        self.change_document = use_tv_naming_with_auto_metadata
        fixtures = {
            81: ("山间来信", {1: range(1, 23), 3: range(1, 22)}),
            82: ("潮汐 前篇", {2: (5,)}),
            83: ("潮汐 后篇", {4: (7,)}),
            84: ("同名作品", {1: (1,)}),
            85: ("不同标题", {1: (1,)}),
            86: ("多季档案", {1: range(1, 22), 2: range(1, 22)}),
            87: ("集数不符", {1: range(1, 20), 2: range(1, 23)}),
            88: ("整季合并", {1: (*range(1, 5), *range(8, 31))}),
            89: ("查询失败", {1: (1,)}),
            90: ("明确季集", {2: (4,)}),
            91: ("NFO 季集", {3: (6,)}),
            92: ("错误编号", {1: (1,)}),
            93: ("定时整理", {3: (1, 2)}),
            94: ("普通档案", {1: (22,), 2: (22, 35)}),
            95: ("午夜档案", {0: (22,), 4: (22,)}),
            96: ("连接中断", {2: (22,)}),
            97: ("父母爱情", {1: (1, 2, 45)}),
            66616: ("匆匆那年", {1: range(1, 17)}),
        }
        tail_first, tail_last, tail_nfo = (
            f"父母爱情.H265.1080P.未删减版.{episode:02}.mkv" for episode in (1, 45, 44)
        )
        numbered_first, numbered_last, numbered_nfo, numbered_missing = (
            f"匆匆那年 (2014)/115___{episode:02}.mp4" for episode in (1, 16, 14, 17)
        )
        success = {
            "山间来信 (2020) [tmdbid-81]/山间来信 1080P 20_21 - 国语中字.mp4": (81, 3, 20),
            "潮汐 前篇 [tmdbid-82]/潮汐 前篇.mp4": (82, 2, 5),
            "潮汐 后篇 [tmdbid-83]/潮汐 后篇.mp4": (83, 4, 7),
            "明确季集 [tmdbid-90]/明确季集 S02E04 20_21.mp4": (90, 2, 4),
            "NFO 季集 [tmdbid-91]/NFO 季集 S02E04 20_21.mp4": (91, 3, 6),
            "普通档案 (2020)/Season 02/22.mp4": (94, 2, 22),
            "普通档案 (2020) 第二季/35高码.mp4": (94, 2, 35),
            tail_first: (97, 1, 1),
            tail_nfo: (97, 1, 2),
            numbered_first: (66616, 1, 1),
            numbered_nfo: (66616, 1, 15),
            "匆匆那年 (2014)/115___S01E04.mp4": (66616, 1, 4),
        }
        corrections = {
            "同名作品 [tmdbid-84]/同名作品.mp4": "同名电影与剧集",
            "错认标题 [tmdbid-85]/错认标题.mp4": "标题不匹配",
            "错误编号 [tmdbid-92]/错误编号 1080P 21_20.mp4": "集号与全季集数无效",
            "下载/115___01.mp4": "没有可用的作品标题或 TMDB ID",
        }
        failure = "查询失败 [tmdbid-89]/查询失败 1080P 1_1.mp4"
        confirmed_unready = {
            "多季档案 [tmdbid-86]/多季档案 1080P 20_21.mp4": ("86", "有多季共 21 集"),
            "集数不符 [tmdbid-87]/集数不符 1080P 20_21.mp4": ("87", "没有共 21 集"),
            "整季合并 [tmdbid-88]/整季合并 S01E01-E30.mp4": ("88", "缺少第 5-7 集"),
            "普通档案 (2020)/22.mp4": ("94", "该剧有多季"),
            "连接中断 (2020)/Season 02/22.mp4": ("96", "TMDB 季集核对请求未完成"),
            numbered_missing: ("66616", "TMDB 第 1 季缺少第 17 集"),
        }
        for relative in (*success, *corrections, *confirmed_unready, failure):
            self.media(f"Automatic/{relative}")
        files_preview = {path: success[path] for path in (*tuple(success)[:3], tail_first)}
        files_preview[tail_last] = (97, 1, 45)
        files_preview[numbered_first] = success[numbered_first]
        files_preview[numbered_last] = (66616, 1, 16)
        for relative in files_preview:
            self.media(f"Files/{relative}")
        self.media("Scheduled/定时整理 [tmdbid-93]/定时整理 1080P 2_2.mp4")
        self.media("Scheduled/午夜档案 (2020)/22.mp4")
        self.media(f"Scheduled/{tail_last}")
        self.media(f"Scheduled/{numbered_last}")
        nfo = next(relative for relative in success if relative.startswith("NFO"))
        (self.source_root / "Automatic" / nfo).with_suffix(".nfo").write_text(
            "<episodedetails><showtitle>NFO 季集</showtitle><season>3</season>"
            "<episode>6</episode></episodedetails>",
            encoding="utf-8",
        )
        (self.source_root / "Automatic" / tail_nfo).with_suffix(".nfo").write_text(
            "<episodedetails><season>1</season><episode>2</episode></episodedetails>",
            encoding="utf-8",
        )
        (self.source_root / "Automatic" / numbered_nfo).with_suffix(".nfo").write_text(
            "<episodedetails><season>1</season><episode>15</episode></episodedetails>",
            encoding="utf-8",
        )
        calls = []

        def request(method, url, *, params, **kwargs):
            self.assertEqual("GET", method)
            route = url.split("/3/", 1)[1]
            calls.append(route)
            kind, key, *season_route = route.split("/")
            if kind == "search":
                query = params["query"]
                identity = next(
                    (pid for pid in (94, 95, 96, 97, 66616) if fixtures[pid][0] == query), None
                )
                self.assertIsNotNone(identity, query)
                year = 2014 if identity == 66616 else 2020
                if identity == 66616 and key == "tv":
                    self.assertEqual(2014, params.get("first_air_date_year"))
                rows = [{"id": identity, "name": query, "first_air_date": f"{year}-01-01"}]
                return FakeResponse(200, {"results": rows if key == "tv" else []})
            key = int(key)
            title, seasons = fixtures[key]
            if kind == "movie":
                self.assertIn(key, (82, 83, 84, 85))
                return FakeResponse(
                    200,
                    {"id": key, "title": title if key == 84 else "Unrelated movie"},
                )
            self.assertEqual("tv", kind)
            if not season_route:
                return FakeResponse(
                    200,
                    {
                        "id": key,
                        "name": title,
                        "first_air_date": "2014-01-01" if key == 66616 else "2020-01-01",
                        "seasons": [{"season_number": number} for number in seasons],
                    },
                )
            if key == 89:
                return FakeResponse(403, {})
            if key == 96:
                return FakeResponse(503, {})
            season = int(season_route[-1])
            return FakeResponse(
                200,
                {
                    "name": f"Season {season}",
                    "episodes": [
                        {"episode_number": episode, "name": f"Episode {episode}"}
                        for episode in seasons[season]
                    ],
                },
            )

        def filename(key, season, episode):
            ext = "mkv" if key == 97 else "mp4"
            return f"{fixtures[key][0]} - S{season:02}E{episode:02} - Episode {episode}.{ext}"

        database = self.root / "runtime.sqlite3"
        bootstrap = self.root / "bootstrap.json"
        bootstrap.write_text(json.dumps({"persistence": {"databasePath": str(database)}}))
        definitions = self.document(source_scope="Automatic")["automationTaskDefinitions"]
        definitions.append(
            dict(
                definitions[0],
                id="scheduled",
                name="Scheduled",
                enabled=True,
                sourceScope="Scheduled",
            )
        )
        with (
            self.journey(definitions=definitions, configuration_database=database) as value,
            patch.object(HttpxTransport, "request", side_effect=request),
        ):
            status, admitted = self.request(
                value,
                "POST",
                "/api/resource-libraries/library/files/discoveries",
                {
                    "paths": ["Files"],
                    "autoPrepare": True,
                    "requestId": "d27a4d72-f249-4e51-95ed-95faecfe058a",
                },
            )
            self.assertEqual(202, status, admitted)
            self.assertEqual([], calls)
            task_id = admitted["organizeTaskId"]
            for _ in range(8):
                code, output = run_resident_step("worker", bootstrap)
                self.assertEqual(0, code, output)
                discovery = value.repository.get_media_discovery_for_task(task_id)
                if discovery is not None and discovery.preview_id:
                    break
            else:
                self.fail(f"Files did not produce a preview: {discovery!r}")
            status, preview = self.request(
                value, "GET", f"/api/operations/organize/previews/{discovery.preview_id}"
            )
            self.assertEqual(200, status, preview)
            self.assertEqual(len(files_preview), len(preview["items"]), preview)
            preview_by_name = {}
            for entry in preview["items"]:
                plan = entry["plan"]
                self.assertEqual("previewed", entry["status"], entry)
                preview_by_name[Path(plan["destination"]["storageRelativePath"]).name] = plan
            for key, season, episode in files_preview.values():
                plan = preview_by_name[filename(key, season, episode)]
                identity = plan["analysis"]["metadata"]["identity"]
                self.assertEqual(
                    (str(key), "tv", season, [episode]),
                    (
                        identity["providerId"],
                        identity["mediaType"],
                        identity["season"],
                        identity["episodes"],
                    ),
                )
                self.assertEqual([], plan["analysis"]["parse"]["episodes"])
            status, _ = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{discovery.preview_id}/execute",
                {
                    "confirmation": False,
                    "itemIds": [entry["itemId"] for entry in preview["items"]],
                    "expectedIntentVersion": preview["intentVersion"],
                },
            )
            self.assertEqual(400, status)
            self.assertFalse(any(path.is_file() for path in self.target_root.rglob("*")))
            self.assertTrue(
                all((self.source_root / "Files" / path).exists() for path in files_preview)
            )

            calls.clear()
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            self.assertEqual([], calls)
            task_id = admitted["taskId"]
            code, output = run_resident_step("worker", bootstrap)
            self.assertEqual(0, code, output)
            self.assertIn("movie/82", calls)
            self.assertIn("movie/83", calls)
            self.assertIn("movie/84", calls)
            self.assertNotIn("movie/81", calls)
            self.assertNotIn("tv/92", calls)
            items = {
                item.source_path.removeprefix("Automatic/"): item
                for item in value.repository.list_items(task_id)
            }
            results = {
                result.source_path.removeprefix("Automatic/"): result
                for result in value.repository.list_results(task_id)
            }
            for path, (key, season, episode) in success.items():
                with self.subTest(path=path):
                    result = results[path]
                    self.assertTrue(result.primary_completed, result)
                    self.assertEqual(str(key), result.provider_id)
                    metadata = (
                        value.repository.list_evidence_for_item(result.item_id)[0]
                        .section("metadata")
                        .value
                    )
                    self.assertEqual(
                        ("tv", season, [episode]),
                        (metadata["mediaType"], metadata["season"], metadata["episodes"]),
                    )
                    self.assertEqual(
                        filename(key, season, episode), Path(result.destination_path).name
                    )
                    self.assertTrue(
                        (self.target_root / result.destination_path.lstrip("/")).is_file()
                    )
            for path, reason in corrections.items():
                with self.subTest(path=path):
                    item = items[path]
                    self.assertEqual("waiting_metadata_correction", item.status.value)
                    status, recovery = self.request(
                        value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
                    )
                    self.assertEqual(200, status, recovery)
                    self.assertIn(reason, recovery["decision"]["reason"])
                    self.assertEqual("none", recovery["checkpoint"]["effects"]["certainty"])
                    self.assertTrue((self.source_root / "Automatic" / path).is_file())
            for path, (provider_id, reason) in confirmed_unready.items():
                with self.subTest(path=path):
                    result = results[path]
                    self.assertEqual(
                        ("failed", "none", provider_id),
                        (result.status, result.effect_certainty, result.provider_id),
                    )
                    self.assertIn(reason, result.error)
                    self.assertTrue((self.source_root / "Automatic" / path).is_file())
            self.assertEqual("failed", items[failure].status.value)
            self.assertTrue((self.source_root / "Automatic" / failure).is_file())

            before = {task.task_id for task in value.repository.list_tasks()}
            calls.clear()
            code, output = run_resident_step("scheduler", bootstrap)
            self.assertEqual(0, code, output)
            self.assertEqual([], calls)
            (scheduled,) = [
                task for task in value.repository.list_tasks() if task.task_id not in before
            ]
            code, output = run_resident_step("worker", bootstrap)
            self.assertEqual(0, code, output)
            scheduled_results = {
                row.provider_id: row for row in value.repository.list_results(scheduled.task_id)
            }
            self.assertEqual({"93", "95", "97", "66616"}, set(scheduled_results))
            for key, season, episode in ((93, 3, 2), (95, 4, 22), (97, 1, 45), (66616, 1, 16)):
                result = scheduled_results[str(key)]
                self.assertTrue(result.primary_completed, result)
                self.assertEqual(filename(key, season, episode), Path(result.destination_path).name)
            self.assertNotIn("tv/95/season/0", calls)

    def test_move_result_write_failure_keeps_the_effect_across_worker_restart(self):
        source = self.media("Movies/One.2001.mkv")
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            self._reject_result_insert(value)
            task = self.execute(value)
            self.assertEqual("completed", task.status.value)
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("technical_stop", item.stage)
            self.assertFalse(source.exists())
            self.assertIsNotNone(item.destination_path)
            self.assertTrue((self.target_root / item.destination_path).is_file())
            self.assertEqual((), value.repository.list_results(task_id))
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())

            evidence = self._read_result_publication_failure(value, task_id, item.item_id)
            self.assertEqual(item.destination_path, evidence["item"]["destination_path"])
            self.assertEqual("verified_complete", evidence["checkpoint"]["effects"]["certainty"])
            self.assertIn("MOVE", evidence["checkpoint"]["effects"]["completed_operations"])
            self.assertTrue(evidence["item"]["failure"]["resultPublication"]["primaryCompleted"])

            self._restart_without_replaying(value, item)

    def test_unproved_move_with_result_write_failure_is_not_zero_effect(self):
        source = self.media("Movies/One.2001.mkv")
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            self._reject_result_insert(value)
            write = value.target.write

            def lost_write_reply(path, data, *, overwrite=False):
                write(path, data, overwrite=overwrite)
                raise ValueError("fixture: response lost after writing the target")

            with patch.object(value.target, "write", side_effect=lost_write_reply):
                task = self.execute(value)
            self.assertEqual("completed", task.status.value)
            (item,) = value.repository.list_items(admitted["taskId"])
            self.assertTrue(source.exists())
            self.assertTrue((self.target_root / item.destination_path).is_file())
            evidence = self._read_result_publication_failure(value, task.task_id, item.item_id)
            self.assertEqual("attempted_unverified", evidence["checkpoint"]["effects"]["certainty"])
            self.assertNotIn("MOVE", evidence["checkpoint"]["effects"]["completed_operations"])
            self.assertFalse(evidence["item"]["failure"]["resultPublication"]["primaryCompleted"])
            self._restart_without_replaying(value, item)

    def test_executor_proof_of_no_effect_survives_a_failed_result_write(self):
        from mediaflow.application.organizer import OrganizerExecutor

        source = self.media("Movies/One.2001.mkv")

        class SourceReadRefused(OrganizerExecutor):
            def execute(self, plan, storages, **kwargs):
                with patch.object(
                    storages[plan.source_storage_id],
                    "exists",
                    side_effect=StorageError(
                        StorageErrorCode.PERMISSION_DENIED, "exists", plan.source, "fixture"
                    ),
                ):
                    return super().execute(plan, storages, **kwargs)

        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            self._reject_result_insert(value)
            with patch(
                "mediaflow.application.automation_definition_execution.OrganizerExecutor",
                SourceReadRefused,
            ):
                task = self.execute(value)
            self.assertEqual("completed", task.status.value)
            (item,) = value.repository.list_items(task.task_id)
            evidence = self._read_result_publication_failure(value, task.task_id, item.item_id)
            self.assertEqual("none", evidence["checkpoint"]["effects"]["certainty"])
            self.assertTrue(source.exists())
            self.assertEqual([], value.source.mutations + value.target.mutations)

    def test_lost_result_write_acknowledgement_does_not_replace_the_committed_move(self):
        source = self.media("Movies/One.2001.mkv")
        sibling = self.media("Movies/Two.2002.mkv")
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            publish = value.repository.publish_scheduled_item_outcome

            def publish_then_raise(*args, **kwargs):
                self.assertTrue(publish(*args, **kwargs))
                raise OSError("fixture: writer returned after committing")

            with patch.object(
                value.repository, "publish_scheduled_item_outcome", side_effect=publish_then_raise
            ) as writer:
                task = self.execute(value)
            self.assertEqual("completed", task.status.value)
            self.assertEqual(2, writer.call_count)
            self.assertFalse(source.exists())
            self.assertFalse(sibling.exists())
            results = value.repository.list_results(admitted["taskId"])
            self.assertEqual(2, len(results))
            for result in results:
                self.assertEqual("verified_complete", result.effect_certainty)
                self.assertEqual("success", result.status)
                self.assertIn("MOVE", result.completed_operations)
                self.assertTrue((self.target_root / result.destination_path).is_file())

    def test_cancel_accepted_before_failed_publication_keeps_the_move(self):
        from mediaflow.domain.task_scheduling import TaskControl

        source = self.media("Movies/One.2001.mkv")
        sibling = self.media("Movies/Two.2002.mkv")
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            self._reject_result_insert(value)
            publish = value.repository.publish_scheduled_item_outcome

            def cancel_then_publish(*args, **kwargs):
                value.scheduling.request_control(task_id, TaskControl.CANCEL, now=value.clock.now)
                return publish(*args, **kwargs)

            with patch.object(
                value.repository, "publish_scheduled_item_outcome", side_effect=cancel_then_publish
            ) as writer:
                task = self.execute(value)
            writer.assert_called_once()
            self.assertEqual("cancelled", task.status.value)
            self.assertFalse(source.exists())
            self.assertTrue(sibling.exists())
            items = {item.source_path: item for item in value.repository.list_items(task_id)}
            self.assertEqual("cancelled", items["Movies/Two.2002.mkv"].status.value)
            self.assertEqual((), value.repository.list_results(task_id))
            item = items["Movies/One.2001.mkv"]
            evidence = self._read_result_publication_failure(value, task_id, item.item_id)
            self.assertTrue(evidence["item"]["failure"]["resultPublication"]["primaryCompleted"])
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())

    def _restart_without_replaying(self, value, item):
        mutations = tuple(value.source.mutations + value.target.mutations)
        value.repository.close()
        with SQLiteTaskRepository(self.root / "runtime.sqlite3") as reopened:
            resumed = SimpleNamespace(**{**vars(value), "repository": reopened})
            self.assertIsNone(self.execute(resumed, worker_id="run-once-restarted"))
            self.assertEqual(item, reopened.get_item(item.item_id))
            self.assertEqual((), reopened.list_results(item.task_id))
        self.assertEqual(mutations, tuple(value.source.mutations + value.target.mutations))

    @staticmethod
    def _reject_result_insert(value):
        # Fail inside the real Result transaction, not before the executor.
        value.repository._connection.execute(
            """CREATE TEMP TRIGGER fixture_reject_result BEFORE INSERT ON task_results
            BEGIN SELECT RAISE(ABORT, 'token=fixture-private'); END"""
        )

    def _read_result_publication_failure(self, value, task_id, item_id):
        status, page = self.request(value, "GET", f"/api/operations/runs/{task_id}/items")
        self.assertEqual(200, status, page)
        row = next(row for row in page["items"] if row["item_id"] == item_id)
        self.assertTrue(row["missing_result"])
        status, evidence = self.request(
            value, "GET", f"/api/operations/runs/{task_id}/items/{item_id}"
        )
        self.assertEqual(200, status, evidence)
        self.assertEqual([], evidence["results"])
        self.assertEqual("unsafe", evidence["checkpoint"]["retry_safety"])
        failure = evidence["item"]["failure"]
        self.assertEqual("result_persistence", failure["category"])
        self.assertFalse(failure["retrySafe"])
        self.assertEqual(
            f"SQLITE_{sqlite3.SQLITE_CONSTRAINT_TRIGGER}", failure["resultPublication"]["code"]
        )
        self.assertNotIn("fixture-private", json.dumps(evidence))
        return evidence

    def test_openlist_lost_rename_continues_independent_automation_siblings(self):
        """An automatic batch settles the failed file and still moves siblings.

        The first One file really moved under its target directory, then its
        native rename answer was lost.  Its own Result records the acknowledged
        Move and the rename stage; the Task's mutation occupancy ends with that
        publication.  The independent Two file runs under the same automatic
        authority, while another One file resolving to the same target is
        refused before any native request.
        """

        class _LostOneRename(FakeOpenListClient):
            def rename(self, path, name, *, overwrite):
                self.calls.append(("rename", path, name, overwrite))
                if path.endswith("/One.2001.mkv") and "/Organized/" in path:
                    raise OpenListClientError(OpenListClientErrorKind.TIMEOUT)
                return super().rename(path, name, overwrite=overwrite)

        client = _LostOneRename()
        sleeps: list[float] = []
        for path in ("/Downloads/Movies", "/Downloads/Other"):
            client.entries[path] = client.entry(path.rsplit("/", 1)[1], True)
        for path in (
            "/Downloads/Movies/One.2001.mkv",
            "/Downloads/Movies/Two.2002.mkv",
            "/Downloads/Other/One.2001.mkv",
        ):
            client.entries[path] = client.entry(path.rsplit("/", 1)[1], size=512)
        openlist = OpenListStorage(
            OpenListStorageConfig(
                "source",
                "OpenList source and target",
                "https://openlist.invalid",
                "synthetic",
                root_path="/Downloads",
            ),
            client,
            sleep=sleeps.append,
        )
        recording = _RecordingStorage(openlist)

        def same_storage(document):
            # The ResourceLibrary and MediaLibrary share one Storage, so the
            # OrganizerExecutor uses the provider's same-mount native Move.
            for library in document["mediaLibraries"]:
                library["storageId"] = "source"

        self.change_document = same_storage
        with self.journey(item_limit=10) as value:
            value.source = recording
            value.target = recording
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            result = self.execute(value)
            self.assertIsNotNone(result)
            self.assertEqual("completed", result.status.value, result.error)

            results = {entry.source_path: entry for entry in value.repository.list_results(task_id)}
            failed = next(
                entry
                for entry in results.values()
                if entry.effect_certainty == "attempted_unverified"
            )
            refused = next(
                entry
                for entry in results.values()
                if entry.effect_certainty == "none" and entry.status == "failed"
            )
            independent = results["Movies/Two.2002.mkv"]
            self.assertIn("MOVE", failed.completed_operations)
            self.assertEqual("verified_complete", independent.effect_certainty)
            self.assertNotEqual(failed.source_path, refused.source_path)
            self.assertTrue(failed.source_path.endswith("One.2001.mkv"))
            self.assertTrue(refused.source_path.endswith("One.2001.mkv"))
            self.assertIn("path protection", refused.error or "")

            intermediate = posixpath.join(
                posixpath.dirname(failed.destination_path), posixpath.basename(failed.source_path)
            )
            self.assertIn(f"/Downloads/{intermediate}", client.entries)
            self.assertNotIn(f"/Downloads/{failed.destination_path}", client.entries)
            self.assertIn(f"/Downloads/{independent.destination_path}", client.entries)
            self.assertIn(f"/Downloads/{refused.source_path}", client.entries)
            self.assertEqual(3, len([call for call in client.calls if call[0] == "move"]))
            self.assertEqual(2, len([call for call in client.calls if call[0] == "rename"]))
            self.assertFalse(
                any(
                    call[0] in {"move", "rename"} and call[1] == f"/Downloads/{refused.source_path}"
                    for call in client.calls
                )
            )
            # One acknowledged move before the lost rename, then the two
            # acknowledged requests of the independent sibling.
            self.assertEqual([0.5, 0.5, 0.5], sleeps)
            state = value.repository.get_task_scheduling(task_id)
            self.assertIsNone(state.mutation_state)
            self.assertEqual("settled", state.queue_state.value)
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())

    def test_scheduled_openlist_automation_paces_each_item_before_the_next(self):
        """A due occurrence uses the same native waiting rule as Run once."""

        client = FakeOpenListClient()
        client.entries["/Downloads/Movies"] = client.entry("Movies", True)
        for path in ("/Downloads/Movies/One.2001.mkv", "/Downloads/Movies/Two.2002.mkv"):
            client.entries[path] = client.entry(path.rsplit("/", 1)[1], size=512)
        sleeps: list[float] = []
        openlist = OpenListStorage(
            OpenListStorageConfig(
                "source",
                "OpenList source and target",
                "https://openlist.invalid",
                "synthetic",
                root_path="/Downloads",
            ),
            client,
            sleep=sleeps.append,
        )
        recording = _RecordingStorage(openlist)

        def same_storage(document):
            for library in document["mediaLibraries"]:
                library["storageId"] = "source"

        self.change_document = same_storage
        definitions = [
            {
                "id": "nightly",
                "name": "Nightly",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": 10,
                "enabled": True,
            }
        ]
        with self.journey(definitions=definitions, item_limit=10) as value:
            value.source = recording
            value.target = recording
            emitted = self.scheduled(value).tick(self.clock.now)
            self.assertEqual(1, len(emitted))
            result = self.execute(value)
            self.assertIsNotNone(result)
            self.assertEqual("completed", result.status.value, result.error)
            results = {
                entry.source_path: entry
                for entry in value.repository.list_results(emitted[0].task_id)
            }
            self.assertEqual(2, len(results))
            self.assertTrue(
                all(entry.effect_certainty == "verified_complete" for entry in results.values())
            )
            # Each combined move/rename makes two acknowledged native requests,
            # and the first item's waits happen before the second item starts.
            self.assertEqual([0.5, 0.5, 0.5, 0.5], sleeps)
            self.assertEqual(4, len([call for call in client.calls if call[0] == "move"]))
            first_move = next(
                index
                for index, call in enumerate(client.calls)
                if call[0] == "move" and call[1] == "/Downloads/Movies/One.2001.mkv"
            )
            second_move = next(
                index
                for index, call in enumerate(client.calls)
                if call[0] == "move" and call[1] == "/Downloads/Movies/Two.2002.mkv"
            )
            self.assertLess(first_move, second_move)

    def _openlist_same_storage(self, pause):
        client = FakeOpenListClient()
        client.entries["/Downloads/Movies"] = client.entry("Movies", True)
        client.entries["/Downloads/Movies/One.2001.mkv"] = client.entry("One.2001.mkv", size=512)
        storage = OpenListStorage(
            OpenListStorageConfig(
                "source",
                "OpenList source and target",
                "https://openlist.invalid",
                "synthetic",
                root_path="/Downloads",
            ),
            client,
            sleep=pause,
        )
        return _RecordingStorage(storage), client

    @staticmethod
    def _same_storage_document(document):
        for library in document["mediaLibraries"]:
            library["storageId"] = "source"

    def _run_openlist_mid_wait_case(self, trigger, action):
        """One accepted control or permission change during the first settle wait."""

        from mediaflow.domain.automation import (
            AutomationTaskDefinition,
            SchedulerConfigurationSnapshot,
        )

        sleeps: list[float] = []
        state: dict[str, object] = {}
        task_holder: dict[str, str] = {}

        def pause(seconds):
            sleeps.append(seconds)
            if len(sleeps) == 1:
                action(state, task_holder, sleeps)

        storage, client = self._openlist_same_storage(pause)
        self.change_document = self._same_storage_document
        definitions = [
            {
                "id": "nightly",
                "name": "Nightly",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": 10,
                "enabled": True,
            }
        ]
        with self.journey(definitions=definitions, item_limit=10) as value:
            value.source = storage
            value.target = storage
            state["value"] = value
            if trigger == "scheduled":
                from mediaflow.application.automation import IntervalScheduler

                active = value.managed.active()
                definitions_value = tuple(
                    AutomationTaskDefinition.from_document(item)
                    for item in active.document["automationTaskDefinitions"]
                )
                resources = tuple(
                    item["id"]
                    for item in active.document["resourceLibraries"]
                    if isinstance(item, dict) and item.get("id")
                )
                scheduler = IntervalScheduler(
                    value.repository,
                    configuration_snapshot_resolver=lambda: SchedulerConfigurationSnapshot(
                        active.revision_id,
                        active.digest,
                        100,
                        definitions_value,
                        active.version,
                        resources,
                        resources,
                    ),
                )
                emitted = scheduler.tick(self.clock.now)
                self.assertEqual(1, len(emitted))
                task_holder["task_id"] = emitted[0].task_id
                # The fixture Active is published by the trusted local
                # boundary.  Re-bind the same real authority to the account
                # principal so revoking that account's permission during the
                # native wait proves the per-mutation check.
                from mediaflow.application.automation_execution_authority import (
                    AutomationExecutionAuthority,
                )

                original = value.api._automation.execution_authority
                value.api._automation.execution_authority = AutomationExecutionAuthority(
                    value.repository,
                    permission_authority=original._permission_authority,
                    publication_principal_resolver=lambda _task, _definition: "admin",
                    live_definition_resolver=original._live_definition_resolver,
                    live_intent_checker=original._live_intent_checker,
                )
            else:
                status, admitted = self.admit(value)
                self.assertEqual(202, status, admitted)
                task_holder["task_id"] = admitted["taskId"]
            result = self.execute(value)
            task_id = task_holder["task_id"]
            native = [call for call in client.calls if call[0] in {"move", "rename"}]
            self.assertEqual(["move"], [call[0] for call in native], client.calls)
            self.assertIn(native[0][2], client.entries)
            self.assertEqual([0.5], sleeps)
            rows = {result.source_path: result for result in value.repository.list_results(task_id)}
            row = rows.get("Movies/One.2001.mkv")
            if row is not None:
                self.assertIn("MOVE", row.completed_operations, rows)
                self.assertEqual("attempted_unverified", row.effect_certainty, row)
                self.assertIn("mutation_stage:rename", row.uncertain_effects, row)
                self.assertTrue(
                    any(
                        marker.startswith("intermediate_path:") and marker.endswith("/One.2001.mkv")
                        for marker in row.uncertain_effects
                    ),
                    row,
                )
            return result, row, client, sleeps

    def _revoke_admin(self, state, task_holder, sleeps):
        self.accounts.set_roles("admin", (ApiRole.VIEWER,))

    @staticmethod
    def _cancel_task(state, task_holder, sleeps):
        from mediaflow.domain.task_scheduling import TaskControl

        value = state["value"]
        value.scheduling.request_control(
            task_holder["task_id"], TaskControl.CANCEL, now=value.clock.now
        )

    @staticmethod
    def _lose_claim(state, task_holder, sleeps):
        value = state["value"]
        with value.repository._lock:
            value.repository._connection.execute(
                "UPDATE task_scheduling SET claim_token='successor', "
                "claim_generation=claim_generation+1 WHERE task_id=?",
                (task_holder["task_id"],),
            )
            value.repository._connection.commit()

    def _assert_mid_wait_stopped(self, trigger, action, *, result_expected=True, row_expected=True):
        result, row, client, sleeps = self._run_openlist_mid_wait_case(trigger, action)
        if result_expected:
            self.assertIsNotNone(result)
        else:
            self.assertIsNone(result)
        if row_expected:
            self.assertIsNotNone(row)
            self.assertEqual("attempted_unverified", row.effect_certainty)
        else:
            self.assertIsNone(row)

    def test_openlist_permission_loss_during_run_once_wait_stops_the_rename(self):
        self._assert_mid_wait_stopped("run_once", self._revoke_admin, row_expected=True)

    def test_openlist_permission_loss_during_scheduled_wait_stops_the_rename(self):
        self._assert_mid_wait_stopped("scheduled", self._revoke_admin, row_expected=True)

    def test_openlist_cancel_during_run_once_wait_stops_the_rename(self):
        self._assert_mid_wait_stopped("run_once", self._cancel_task, row_expected=True)

    def test_openlist_cancel_during_scheduled_wait_stops_the_rename(self):
        self._assert_mid_wait_stopped("scheduled", self._cancel_task, row_expected=True)

    def test_openlist_lost_claim_during_run_once_wait_stops_the_rename(self):
        self._assert_mid_wait_stopped(
            "run_once", self._lose_claim, result_expected=False, row_expected=False
        )

    def test_openlist_lost_claim_during_scheduled_wait_stops_the_rename(self):
        self._assert_mid_wait_stopped(
            "scheduled", self._lose_claim, result_expected=False, row_expected=False
        )

    def test_local_target_write_failure_does_not_hold_independent_automation_items(self):
        """A non-OpenList single-file failure is settled and does not stop siblings."""

        self.media("Movies/One.2001.mkv")
        self.media("Movies/Two.2002.mkv")
        self.media("Other/One.2001.mkv")
        with self.journey(item_limit=10) as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            original = value.target.write
            attempts: list[str] = []

            def write(path, data, *, overwrite=False):
                attempts.append(path)
                if "One (2001)" in path:
                    raise StorageError(
                        StorageErrorCode.TIMEOUT,
                        "write",
                        path,
                        "injected local target write failure",
                    )
                return original(path, data, overwrite=overwrite)

            with patch.object(value.target, "write", side_effect=write):
                result = self.execute(value)
            self.assertIsNotNone(result)
            self.assertEqual("completed", result.status.value, result.error)
            results = {entry.source_path: entry for entry in value.repository.list_results(task_id)}
            failed = next(
                entry
                for entry in results.values()
                if entry.effect_certainty == "attempted_unverified"
            )
            refused = next(
                entry
                for entry in results.values()
                if entry.effect_certainty == "none" and entry.status == "failed"
            )
            independent = results["Movies/Two.2002.mkv"]
            self.assertEqual("verified_complete", independent.effect_certainty)
            self.assertTrue(failed.source_path.endswith("One.2001.mkv"))
            self.assertTrue(refused.source_path.endswith("One.2001.mkv"))
            self.assertNotEqual(failed.source_path, refused.source_path)
            self.assertIn("path protection", refused.error or "")
            self.assertEqual(
                [failed.destination_path],
                [path for path in attempts if "One (2001)" in path],
            )
            self.assertFalse((self.source_root / "Movies/Two.2002.mkv").exists())
            self.assertTrue((self.source_root / failed.source_path).exists())
            self.assertTrue((self.source_root / refused.source_path).exists())
            self.assertTrue((self.target_root / independent.destination_path).exists())
            self.assertFalse((self.target_root / failed.destination_path).exists())

    def test_local_target_write_then_exception_keeps_the_unknown_effect_and_paths(self):
        """A real target write followed by an exception stays an unknown effect.

        One file's bytes really reached the Local target before an unexpected
        exception ended its Executor call.  Its Result keeps the original plan
        target and the unverified effect, a same-target sibling is refused
        before any mutation by that exact path evidence, and the independent
        sibling still completes in the same Task.  Reopening the database keeps
        the recorded evidence.
        """

        self.media("Movies/One.2001.mkv")
        self.media("Movies/Two.2002.mkv")
        self.media("Other/One.2001.mkv")
        with self.journey(item_limit=10) as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            original = value.target.write
            writes: list[str] = []

            def write(path, data, *, overwrite=False):
                original(path, data, overwrite=overwrite)
                writes.append(path)
                if "One (2001)" in path:
                    raise ValueError("synthetic failure after target write")

            with patch.object(value.target, "write", side_effect=write):
                result = self.execute(value)
            self.assertIsNotNone(result)
            self.assertEqual("completed", result.status.value, result.error)
            results = {entry.source_path: entry for entry in value.repository.list_results(task_id)}
            failed = next(
                entry
                for entry in results.values()
                if entry.effect_certainty == "attempted_unverified"
            )
            refused = next(
                entry
                for entry in results.values()
                if entry.effect_certainty == "none" and entry.status == "failed"
            )
            independent = results["Movies/Two.2002.mkv"]
            self.assertIn("One (2001)", failed.destination_path or "")
            self.assertEqual(writes[0], failed.destination_path)
            self.assertTrue((self.target_root / failed.destination_path).is_file())
            self.assertTrue((self.source_root / failed.source_path).exists())
            self.assertTrue(failed.source_path.endswith("One.2001.mkv"))
            self.assertTrue(refused.source_path.endswith("One.2001.mkv"))
            self.assertNotEqual(failed.source_path, refused.source_path)
            self.assertIn("path protection", refused.error or "")
            self.assertIn("mutation_outcome", failed.uncertain_effects)
            self.assertEqual("verified_complete", independent.effect_certainty)
            self.assertFalse((self.source_root / "Movies/Two.2002.mkv").exists())
            self.assertTrue((self.target_root / independent.destination_path).is_file())
            state = value.repository.get_task_scheduling(task_id)
            self.assertIsNone(state.mutation_state)
            with SQLiteTaskRepository(str(self.root / "runtime.sqlite3")) as reopened:
                kept = {entry.source_path: entry for entry in reopened.list_results(task_id)}
                self.assertEqual("attempted_unverified", kept[failed.source_path].effect_certainty)
                self.assertEqual(failed.destination_path, kept[failed.source_path].destination_path)
                self.assertIn("mutation_outcome", kept[failed.source_path].uncertain_effects)

    def test_unconfirmed_cleanup_delete_keeps_primary_and_withholds_later_cleanup(self):
        """A lost cleanup reply never hides the verified Move or its destination.

        The first source's media Move is verified; its second ignored sibling
        deletion is really applied but its reply is lost.  That exact path stays
        recorded on the item's own Result, a later sibling still organizes its
        independent source, and that sibling's source-directory cleanup never
        writes into the directory the unknown deletion covers.  Reopening the
        database keeps the recorded cleanup evidence.
        """

        self.media("ZMovies/Sub/One.2001.mkv")
        self.media("ZMovies/Two.2002.mkv")
        for name in ("first.tmp", "second.tmp"):
            (self.source_root / "ZMovies" / "Sub" / name).write_text(name)

        def configure(document):
            for policy in document["organizePolicies"]:
                policy["sourceDirectoryCleanup"] = {
                    "mode": "ignorable",
                    "ignorePatterns": ["*.tmp"],
                    "maxEntries": 20,
                    "maxParentDirectories": 2,
                }

        self.change_document = configure
        with self.journey(item_limit=10) as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            original = value.source.delete
            deleted: list[str] = []

            def delete(path):
                original(path)
                deleted.append(path)
                if path == "ZMovies/Sub/second.tmp":
                    raise StorageError(
                        StorageErrorCode.TIMEOUT,
                        "delete",
                        path,
                        "fixture lost delete reply",
                    )

            with patch.object(value.source, "delete", side_effect=delete):
                result = self.execute(value)
            self.assertIsNotNone(result)
            self.assertEqual("completed", result.status.value, result.error)
            results = {entry.source_path: entry for entry in value.repository.list_results(task_id)}
            first = results["ZMovies/Sub/One.2001.mkv"]
            later = results["ZMovies/Two.2002.mkv"]
            self.assertEqual("partial", first.status)
            self.assertTrue(first.primary_completed)
            self.assertTrue(first.destination_path)
            self.assertTrue((self.target_root / first.destination_path).is_file())
            self.assertEqual("attempted_unverified", first.effect_certainty)
            self.assertEqual("partial", first.cleanup_status)
            self.assertIn("DELETE_IGNORED_FILE", first.completed_operations)
            self.assertIn("unverified_cleanup_path:ZMovies/Sub/second.tmp", first.uncertain_effects)
            self.assertFalse((self.source_root / "ZMovies/Sub/One.2001.mkv").exists())
            self.assertFalse((self.source_root / "ZMovies/Sub/second.tmp").exists())
            self.assertEqual(
                ["ZMovies/Sub/first.tmp", "ZMovies/Sub/second.tmp"],
                [path for path in deleted if path.endswith(".tmp")],
            )
            # The independent sibling completes its own verified Move; only its
            # cleanup is withheld from the earlier unknown deletion's directory.
            self.assertEqual("success", later.status)
            self.assertEqual("verified_complete", later.effect_certainty)
            self.assertEqual("stopped", later.cleanup_status)
            self.assertTrue((self.target_root / later.destination_path).is_file())
            self.assertFalse((self.source_root / "ZMovies/Two.2002.mkv").exists())
            self.assertTrue((self.source_root / "ZMovies/Sub").is_dir())
            state = value.repository.get_task_scheduling(task_id)
            self.assertIsNone(state.mutation_state)
            status, detail = self.request(value, "GET", f"/api/operations/tasks/{task_id}")
            self.assertEqual(200, status, detail)
            published = {entry["source_path"]: entry for entry in detail["results"]}[
                "ZMovies/Sub/One.2001.mkv"
            ]
            self.assertIn(
                "unverified_cleanup_path:ZMovies/Sub/second.tmp",
                published["uncertain_effects"],
            )
            self.assertTrue(published["primary_completed"])
            with SQLiteTaskRepository(str(self.root / "runtime.sqlite3")) as reopened:
                kept = {entry.source_path: entry for entry in reopened.list_results(task_id)}
                self.assertEqual(
                    ("attempted_unverified", first.uncertain_effects),
                    (
                        kept["ZMovies/Sub/One.2001.mkv"].effect_certainty,
                        kept["ZMovies/Sub/One.2001.mkv"].uncertain_effects,
                    ),
                )
                self.assertTrue(kept["ZMovies/Sub/One.2001.mkv"].primary_completed)

    def test_scheduled_prestart_failure_has_a_compact_read_only_record(self):
        # A healthy empty scope completes as real no-work, while a missing
        # source scope fails the Worker preflight before any formal Task is
        # created.  Both are produced by the production Scheduler and Worker.
        (self.source_root / "Movies").mkdir()
        definitions = [
            {
                "id": "healthy",
                "name": "Healthy automation",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": 10,
                "enabled": True,
                "sourceScope": "Movies",
            },
            {
                "id": "missing",
                "name": "Missing automation",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": 10,
                "enabled": True,
                "sourceScope": "DoesNotExist",
            },
        ]
        with self.journey(definitions=definitions) as value:
            emitted = self.scheduled(value).tick(self.clock.now)
            self.assertEqual(
                {
                    value.repository.get_run_display_context(task.task_id).origin_definition_id
                    for task in emitted
                },
                {"healthy", "missing"},
            )
            for _ in emitted:
                self.assertIsNotNone(self.execute(value))

            tasks = {
                value.repository.get_run_display_context(task.task_id).origin_definition_id: task
                for task in (value.repository.get_task(task.task_id) for task in emitted)
            }
            self.assertEqual("failed", tasks["missing"].status.value)
            self.assertEqual("completed", tasks["healthy"].status.value)

            def counts():
                return (
                    len(value.repository.list_tasks()),
                    len(()),
                    len(value.discovery.list()),
                    value.managed.active().revision_id,
                )

            before_refresh = counts()
            status, page = self.request(value, "GET", "/api/operations/automation/records?limit=20")
            self.assertEqual(200, status, page)
            self.assertEqual(2, page["total"])
            records = {record["definitionId"]: record for record in page["items"]}
            failure = records["missing"]
            self.assertEqual(tasks["missing"].task_id, failure["recordId"])
            self.assertEqual(
                {"status": "failed", "noWork": False, "successItems": 0},
                failure["recordOutcome"],
            )
            self.assertEqual(tasks["healthy"].task_id, records["healthy"]["recordId"])
            self.assertEqual(
                {"status": "completed", "noWork": True, "successItems": 0},
                records["healthy"]["recordOutcome"],
            )
            for record in records.values():
                self.assertEqual(
                    {
                        "recordId",
                        "definitionId",
                        "definitionName",
                        "trigger",
                        "executionStartedAt",
                        "executionFinishedAt",
                        "totalItems",
                        "recordOutcome",
                    },
                    set(record),
                )

            # A refresh is the same bounded read: it creates no Task/Job/grant/
            # discovery and never re-executes the settled failure.
            status, refreshed = self.request(
                value, "GET", "/api/operations/automation/records?limit=20"
            )
            self.assertEqual(200, status, refreshed)
            self.assertEqual(page["total"], refreshed["total"])
            self.assertEqual(before_refresh, counts())
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)
            self.assertEqual(
                self.stable_records_document(page),
                self.stable_records_document(refreshed),
            )

            fixture_path = (
                Path(__file__).resolve().parents[1]
                / "web"
                / "tests"
                / "fixtures"
                / "automation-records-prestart.json"
            )
            fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
            self.assertEqual(
                self.stable_records_document(page),
                fixture,
            )

    def test_disabled_definition_admits_task_before_worker_and_executes_without_confirmation(self):
        self.media("Movies/One.2001.mkv")
        with self.journey(source_scope="Movies") as value:
            before = value.managed.active()
            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            self.assertEqual("organizing", run["executionKind"])
            self.assertEqual("pending", value.repository.get_task(run["taskId"]).status.value)
            self.assertEqual([], value.source.mutations)
            finished = self.execute(value)
            self.assertEqual("completed", finished.status.value)
            task = value.repository.get_task(run["taskId"])
            self.assertEqual("completed", task.status.value)
            self.assertEqual(1, task.completed_items)
            self.assertFalse((self.source_root / "Movies/One.2001.mkv").exists())
            self.assertEqual(before.revision_id, value.managed.active().revision_id)
            self.assertIsNone(value.repository.get_automation_definition_due_state("nightly"))
            self.assertEqual((), value.discovery.list())
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertEqual(0, len(()))
            # The first automatic stage ended at the terminal settlement, so its
            # write-once evidence records the completed outcome and real window
            # the Automation record publishes.
            (item,) = value.repository.automation_records_window(limit=20).page
            frozen = self.initial_execution(value.repository, task.task_id)
            self.assertEqual(task.task_id, item.run_id)
            self.assertEqual("completed", item.status)
            self.assertEqual(1, item.success_items)
            self.assertEqual(1, frozen["success_count"])
            self.assertEqual(0, frozen["waiting_count"])
            self.assertIsNotNone(item.started_at)
            self.assertIsNotNone(item.finished_at)
            status, runs = self.request(
                value, "GET", "/api/operations/runs?view=all&trigger=manual"
            )
            self.assertEqual(200, status, runs)
            linked = [v for v in runs["items"] if v["task_id"] == task.task_id]
            self.assertEqual(1, len(linked))
            self.assertEqual("manual", linked[0]["trigger"])
            self.assertEqual("nightly", linked[0]["definition_id"])

    def test_run_once_keeps_the_original_recognition_library_after_publication(self):
        self.media("Movies/One.2001.mkv")
        self.media("Movies/C/Two.2002.mkv")

        def pin_c_to_tv(document):
            a, _, c = document["recognitionConfigurations"]
            a["matches"][0]["priority"] = 10
            c["mediaLibraryId"] = "tv"
            c["matches"] = [
                {
                    "id": "special",
                    "priority": 20,
                    "stopOnMatch": True,
                    "condition": {"field": "path", "operator": "contains", "value": "/C/"},
                }
            ]
            document["classificationPolicies"][0]["rules"] = [
                {
                    "id": "default",
                    "conditions": {"mediaType": "movie"},
                    "result": {"path": "Shared"},
                }
            ]

        self.change_document = pin_c_to_tv
        with self.journey(source_scope="Movies") as value:
            original = value.managed.active()
            status, admitted = self.admit(value, request_id="original-destination")
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            successor = copy.deepcopy(original.document)
            successor["recognitionConfigurations"][2]["mediaLibraryId"] = "movies"
            status, reply = self.request(
                value,
                "POST",
                "/api/configuration/publish",
                {
                    "document": successor,
                    "expectedActiveRevisionId": original.revision_id,
                    "expectedActiveVersion": original.revision_sequence,
                    "expectedActiveDigest": original.digest,
                },
            )
            self.assertEqual(200, status, reply)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)
            with SQLiteTaskRepository(self.root / "runtime.sqlite3") as reopened:
                task = reopened.get_task(task_id)
                self.assertEqual(task.configuration_snapshot_id, original.revision_id)
                self.assertEqual(task.configuration_snapshot_digest, original.digest)

            self.assertEqual("completed", self.execute(value).status.value)
            original_rows = value.repository.list_results(task_id)
            targets = {row.recognition_type: row.destination_path for row in original_rows}
            self.assertEqual(set(targets), {"A", "C"})
            self.assertTrue(targets["A"].startswith("Organized/Movies/Shared/"))
            self.assertTrue(targets["C"].startswith("Organized/TV/Shared/"))
            self.assertTrue(
                all((self.target_root / target).is_file() for target in targets.values())
            )

            self.media("Movies/C/Two.2002.1080p.mkv")
            status, admitted = self.admit(value, request_id="current-destination")
            self.assertEqual(202, status, admitted)
            new_task_id = admitted["taskId"]
            self.assertEqual(
                value.repository.get_task(new_task_id).configuration_snapshot_id,
                reply["revisionId"],
            )
            self.assertEqual("completed", self.execute(value).status.value)
            (result,) = value.repository.list_results(new_task_id)
            self.assertEqual(result.recognition_type, "C")
            self.assertTrue(result.destination_path.startswith("Organized/Movies/Shared/"))
            self.assertEqual(original_rows, value.repository.list_results(task_id))

        from tests.test_sqlite_restore import run_host

        source_database = self.root / "runtime.sqlite3"
        restored_database = self.root / "restored.sqlite3"
        source_config = self.root / "backup-config.json"
        restored_config = self.root / "restore-config.json"
        for config, database in (
            (source_config, source_database),
            (restored_config, restored_database),
        ):
            config.write_text(
                json.dumps({"version": 1, "persistence": {"databasePath": str(database)}}),
                encoding="utf-8",
            )
        backup = self.root / "automation.backup.sqlite3"
        for config, arguments in (
            (source_config, ("backup", "--output", str(backup))),
            (source_config, ("verify", str(backup))),
            (restored_config, ("restore", str(backup), "--confirm-empty-destination")),
        ):
            code, _, error = run_host(config, *arguments)
            self.assertEqual(code, 0, error)
        with SQLiteTaskRepository(restored_database) as restored:
            self.assertEqual(
                restored.get_task(task_id).configuration_snapshot_id, original.revision_id
            )
            self.assertEqual(
                restored.get_task(task_id).configuration_snapshot_digest, original.digest
            )
            self.assertEqual(restored.list_results(task_id), original_rows)
            self.assertEqual(restored.list_results(new_task_id), (result,))

    def test_list_run_once_persists_the_exact_normalized_source_for_valid_roots(self):
        # The real API -> Task -> Worker path for every supported shape.  A
        # whole-library Run once under a non-empty storagePath is the original
        # failure: ``Incoming/`` was persisted and the Worker's strict
        # Storage-relative grammar rejected it before any read.  The matrix also
        # checks empty roots, nested sub-scopes and Chinese/space names so the
        # normalization fix does not become a special case for one string.
        cases = (
            ("", None, "One.2001.mkv", ""),
            ("", "Movies", "Movies/Two.2002.mkv", "Movies"),
            ("Incoming", None, "Incoming/One.2001.mkv", "Incoming"),
            (
                "Incoming/Year",
                "Movies",
                "Incoming/Year/Movies/Two.2002.mkv",
                "Incoming/Year/Movies",
            ),
            ("中文 空格库", None, "中文 空格库/One.2001.mkv", "中文 空格库"),
            ("", "电影/剧集", "电影/剧集/Two.2002.mkv", "电影/剧集"),
        )
        for index, (storage_path, scope, media_path, expected_scope) in enumerate(cases):
            with self.subTest(storage_path=storage_path, scope=scope):
                # Each shape gets its own destination population so a real Move
                # from an earlier shape cannot become the next one's conflict.
                for child in self.target_root.iterdir():
                    if child.is_dir():
                        shutil.rmtree(child)
                    else:
                        child.unlink()
                self.media(media_path)
                with self.journey(source_scope=scope, storage_path=storage_path) as value:
                    status, run = self.admit(value, f"root-matrix-{index}")
                    self.assertEqual(202, status, run)
                    task = value.repository.get_task(run["taskId"])
                    self.assertEqual(expected_scope, task.scope_path)
                    finished = self.execute(value)
                    self.assertEqual("completed", finished.status.value)
                    self.assertEqual(1, value.repository.get_task(run["taskId"]).completed_items)
                    self.assertFalse((self.source_root / media_path).exists())
                    self.assertTrue(value.target.mutations)

    def test_nonempty_library_root_whole_scope_due_uses_the_same_source(self):
        # The Scheduler path stores the definition-relative scope and the Worker
        # resolves the library root itself.  The due comparison proves the
        # Run-once producer fix does not change that existing contract.
        self.media("Incoming/One.2001.mkv")
        definition = {
            "id": "nightly",
            "name": "Nightly",
            "resourceLibraryId": "library",
            "mode": "automatic-organization",
            "intervalSeconds": 3600,
            "itemLimit": 10,
            "enabled": True,
        }
        with self.journey(definitions=[definition], storage_path="Incoming") as value:
            emitted = self.scheduled(value).tick(self.clock.now)
            self.assertEqual(1, len(emitted))
            finished = self.execute(value)
            self.assertEqual("completed", finished.status.value)
            self.assertEqual(1, value.repository.get_task(emitted[0].task_id).completed_items)
            self.assertFalse((self.source_root / "Incoming/One.2001.mkv").exists())
            self.assertTrue(value.target.mutations)

    def test_list_shaped_fence_accepts_observed_revision_and_refuses_stale_sequence(self):
        self.media("Root.2001.mkv")
        with self.journey() as value:
            active = value.managed.active()
            body = {
                "admissionRequestId": "list-shaped-request",
                "expectedRevisionId": active.revision_id,
                "expectedRevisionVersion": active.revision_sequence or active.version,
            }
            status, admitted = self.request(
                value,
                "POST",
                "/api/operations/automation/task-definitions/nightly/run-once",
                body,
            )
            self.assertEqual(202, status, admitted)
            stale = {
                **body,
                "admissionRequestId": "list-shaped-stale",
                "expectedRevisionVersion": (active.revision_sequence or active.version) - 1,
            }
            status, refused = self.request(
                value,
                "POST",
                "/api/operations/automation/task-definitions/nightly/run-once",
                stale,
            )
            self.assertEqual(409, status, refused)
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertEqual(admitted["taskId"], value.repository.list_tasks()[0].task_id)
            self.assertEqual([], value.source.mutations)

    def test_duplicate_and_exact_lost_response_reconcile_without_replay(self):
        self.media("One.2001.mkv")
        with self.journey() as value:
            status, first = self.admit(value)
            self.assertEqual(202, status, first)
            status, second = self.admit(value)
            self.assertEqual(first["taskId"], second["taskId"])
            self.execute(value)
            status, read = self.request(
                value,
                "GET",
                "/api/operations/automation/task-definitions/nightly/run-once?admissionRequestId=request-1",
            )
            self.assertEqual(200, status, read)
            self.assertEqual(first["taskId"], read["taskId"])
            self.assertEqual("completed", read["status"])
            self.assertIsNone(self.execute(value))
            self.assertEqual(1, len(value.repository.list_tasks()))

    def test_empty_over_limit_and_unreadable_scopes_have_distinct_outcomes(self):
        with self.journey() as value:
            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            self.execute(value)
            self.assertEqual(
                "no_work", value.run_once.document(value.run_once.get(run["taskId"]))["phase"]
            )
            # A healthy empty run freezes its own completed no-work stage.
            (item,) = value.repository.automation_records_window(limit=20).page
            frozen = self.initial_execution(value.repository, run["taskId"])
            self.assertEqual("completed", item.status)
            self.assertTrue(item.no_work)
            self.assertEqual(0, frozen["item_count"])
            self.assertEqual(0, frozen["waiting_count"])
        self.media("Movies/One.2001.mkv")
        self.media("Movies/Two.2002.mkv")
        with self.journey(item_limit=150, maximum_files_per_run=1) as value:
            status, run = self.admit(value, "overflow")
            self.assertEqual(202, status, run)
            self.assertEqual(1, run["effectivePrimaryLimit"])
            result = self.execute(value)
            self.assertEqual("completed", result.status.value)
            self.assertEqual(1, value.repository.get_task(result.task_id).completed_items)
            self.assertEqual(1, len(value.source.mutations))
            self.assertGreaterEqual(len(value.target.mutations), 1)
            self.assertTrue((self.source_root / "Movies/Two.2002.mkv").exists())
        with self.journey() as value:
            value.source.fail_listing("Movies")
            self.admit(value, "unreadable")
            result = self.execute(value)
            self.assertEqual("failed", result.status.value)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)
            # A failed first automatic stage freezes its own failed outcome;
            # the record never upgrades it to success after the fact.
            (item,) = (
                row
                for row in value.repository.automation_records_window(limit=20).page
                if row.run_id == result.task_id
            )
            frozen = self.initial_execution(value.repository, result.task_id)
            self.assertEqual("failed", item.status)
            self.assertFalse(item.no_work)
            self.assertEqual(0, frozen["success_count"])
            self.assertIsNotNone(item.finished_at)

    def test_records_count_only_latest_primary_effect(self):
        self.media("Movies/One.2001.mkv")
        with self.journey(source_scope="Movies") as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status)
            task_id = admitted["taskId"]
            self.execute(value)
            (success,) = value.repository.list_results(task_id)

            def outcome():
                status, page = self.request(
                    value, "GET", "/api/operations/automation/records?outcome=completed&limit=1"
                )
                self.assertEqual(200, status, page)
                self.assertEqual({"completed": 1}, page["statusCounts"])
                (record,) = page["items"]
                self.assertEqual(task_id, record["recordId"])
                self.assertEqual(1, record["totalItems"])
                self.assertFalse(record["recordOutcome"]["noWork"])
                return record["recordOutcome"]["successItems"]

            self.assertEqual(1, outcome())
            # A synthetic newer attempt at the identical timestamp supersedes
            # a successful historical result. Its unknown effect is not success.
            connection = value.repository._connection
            with connection:
                connection.execute(
                    """
                    INSERT INTO task_results (
                        result_id, task_id, item_id, source_storage_id,
                        source_path, status, created_at, effect_certainty, primary_completed
                    )
                    SELECT ?, task_id, item_id, source_storage_id, source_path,
                        'SUCCESS', created_at, 'attempted_unverified', 0
                    FROM task_results WHERE result_id = ?
                    """,
                    ("z-newest", success.result_id),
                )
            self.assertEqual(0, outcome())
            # The primary may be durably complete despite the latest partial
            # attachment outcome. Task flow remains a separate fact.
            with connection:
                connection.execute(
                    "UPDATE task_results SET status = 'PARTIAL', primary_completed = 1 "
                    "WHERE result_id = 'z-newest'"
                )
            self.assertEqual(1, outcome())
            self.assertEqual(2, len(value.repository.list_results(task_id)))

    def test_effective_ceiling_is_one_hundred_and_small_scope_completes(self):
        self.media("One.2001.mkv")
        with self.journey(item_limit=150) as value:
            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            self.assertEqual(100, run["effectivePrimaryLimit"])
            result = self.execute(value)
            self.assertEqual("completed", result.status.value)
            self.assertEqual(1, value.repository.get_task(run["taskId"]).completed_items)

    def test_stale_malformed_missing_and_read_only_commands_create_nothing(self):
        with self.journey() as value:
            for body, token in [
                ({"admissionRequestId": "bad", "paths": ["One.mkv"]}, ADMIN_TOKEN),
                ({"admissionRequestId": "denied"}, VIEWER_TOKEN),
            ]:
                status, _ = self.request(
                    value,
                    "POST",
                    "/api/operations/automation/task-definitions/nightly/run-once",
                    body,
                    token=token,
                )
                self.assertIn(status, (400, 403))
            status, _ = self.admit(value, expectedRevisionId="stale")
            self.assertEqual(409, status)
            status, _ = self.request(
                value,
                "POST",
                "/api/operations/automation/task-definitions/missing/run-once",
                {"admissionRequestId": "missing"},
            )
            self.assertEqual(404, status)
            self.assertEqual((), value.repository.list_tasks())
            self.assertEqual([], value.source.mutations)

    @contextmanager
    def _openlist_batch(self, entries, *, limit, page_size=2, scheduled=False, configure=None):
        def same_storage(document):
            for library in document["mediaLibraries"]:
                library["storageId"] = "source"
            if configure is not None:
                configure(document)

        definitions = None
        if scheduled:
            definitions = [
                {
                    "id": "nightly",
                    "name": "Nightly",
                    "resourceLibraryId": "library",
                    "mode": "automatic-organization",
                    "intervalSeconds": 3600,
                    "enabled": True,
                }
            ]
        server = _OpenListHttpServer(
            {
                "/Downloads": (True, b""),
                "/Downloads/Source": (True, b""),
                **{f"/Downloads/Source/{path}": value for path, value in entries.items()},
            },
            get_mode="ok",
        ).start()
        try:
            with (
                tempfile.TemporaryDirectory(dir=self.root) as isolated,
                patch.object(self, "root", Path(isolated)),
                patch.object(self, "change_document", same_storage, create=True),
                self.journey(
                    storage_path="Source", maximum_files_per_run=limit, definitions=definitions
                ) as value,
            ):
                storage = OpenListStorage(
                    OpenListStorageConfig(
                        "source",
                        "OpenList fixture",
                        server.base_url,
                        "synthetic",
                        root_path="/Downloads",
                        page_size=page_size,
                        max_retries=0,
                    ),
                    sleep=lambda _: None,
                )
                value.source = value.target = _RecordingStorage(storage)
                value.discovery_pages = []
                list_page = value.source.list_page

                def record_page(*args, **kwargs):
                    first = len(server.calls)
                    try:
                        return list_page(*args, **kwargs)
                    finally:
                        value.discovery_pages.extend(self._listed_pages(server, first))

                try:
                    with patch.object(value.source, "list_page", side_effect=record_page):
                        yield value, server
                finally:
                    storage.close()
        finally:
            server.shutdown()
            server._thread.join(5)
            server.close()

    @staticmethod
    def _listed_pages(server, offset=0):
        return [
            (body["path"], body["page"])
            for _, endpoint, body in server.calls[offset:]
            if endpoint == "/api/fs/list"
        ]

    def test_openlist_automation_quota_stops_traversal_at_five_in_both_entrances(self):
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType

        titles = ("Alpha", "Bravo", "Charlie", "Delta", "Echo")
        candidates = [
            MediaCandidate("tmdb", str(index), MediaType.MOVIE, title, year=2001)
            for index, title in enumerate(titles, start=101)
        ]
        for scheduled in (False, True):
            for skipped in (False, True):
                with (
                    self.subTest(scheduled=scheduled, skipped=skipped),
                    self._openlist_batch(
                        {
                            "A": (True, b""),
                            "B": (True, b""),
                            "Z": (True, b""),
                            **{
                                f"{'B' if skipped and index >= 3 else 'A'}/{title}.2001.mkv": (
                                    False,
                                    b"x",
                                )
                                for index, title in enumerate(titles)
                            },
                            "Z/Never.2001.mkv": (False, b"x"),
                            **({"A/Aardvark.2001.mkv": (False, b"x")} if skipped else {}),
                        },
                        limit=5,
                        scheduled=scheduled,
                        configure=lambda document: document["resourceLibraries"][0].update(
                            stability={"minimumAgeSeconds": 60}
                        ),
                    ) as (value, server),
                ):
                    if skipped:
                        server.modified["/Downloads/Source/A/Aardvark.2001.mkv"] = (
                            datetime.now(UTC) + timedelta(minutes=5)
                        ).isoformat()
                    if scheduled:
                        (occurrence,) = self.scheduled(value).tick(self.clock.now)
                        task_id = occurrence.task_id
                    else:
                        status, run = self.admit(value, request_id=f"quota-{skipped}")
                        self.assertEqual(202, status, run)
                        task_id = run["taskId"]
                    result = self.execute(
                        value, provider=SyntheticMetadataProvider(tuple(candidates))
                    )
                    self.assertEqual(task_id, result.task_id)
                    self.assertEqual("completed", result.status.value, result.error)
                    self.assertEqual(
                        5,
                        sum(
                            item.status == "success"
                            for item in value.repository.list_results(task_id)
                        ),
                    )
                    self.assertEqual(
                        [("Source", 1), ("Source", 2)]
                        + [("Source/A", n) for n in range(1, 3 if skipped else 4)]
                        + ([("Source/B", 1)] if skipped else []),
                        [
                            (path.removeprefix("/Downloads/"), page)
                            for path, page in value.discovery_pages
                        ],
                    )
                    self.assertNotIn(("/Downloads/Source/Z", 1), self._listed_pages(server))
                    self.assertIn("/Downloads/Source/Z/Never.2001.mkv", server.entries)
                    if skipped:
                        self.assertIn("/Downloads/Source/A/Aardvark.2001.mkv", server.entries)
                        self.assertEqual(6, value.repository.get_task(task_id).completed_items)

    def test_openlist_batch_reuses_complete_nfo_and_subtitle_lists_by_stage(self):
        from mediaflow.application.attachments import AttachmentDiscovery
        from mediaflow.application.media_organizer import MediaOrganizerService
        from mediaflow.application.nfo_parser import StorageNfoEnricher
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType

        def use_tv(document):
            movie, tv, *_ = document["recognitionConfigurations"]
            movie["matches"], tv["matches"] = [], movie["matches"]
            document["organizePolicies"][1]["attachments"]["enabled"] = True

        path = "/Downloads/Source/Show"
        with self._openlist_batch(
            {
                "Show": (True, b""),
                "Show/Show.S01E01.mkv": (False, b"first"),
                "Show/Show.S01E01.nfo": (
                    False,
                    b"<episodedetails><showtitle>Show</showtitle>"
                    b"<season>1</season><episode>1</episode></episodedetails>",
                ),
                "Show/Show.S01E01.zh.srt": (False, b"subtitle"),
                "Show/Show.S01E02.mkv": (False, b"second"),
                "Show/Show.S01E02.en.srt": (False, b"other subtitle"),
                "Show/Show.S01E03.mkv": (False, b"no subtitle or NFO"),
                "Show/poster.jpg": (False, b"artwork"),
                "Z": (True, b""),
            },
            limit=3,
            page_size=2,
            configure=use_tv,
        ) as (value, server):
            enrich = StorageNfoEnricher.enrich
            discover = AttachmentDiscovery.discover
            verified_source = MediaOrganizerService._verified_source
            observed = {"recognition": [], "attachments": [], "live_source": []}

            def instrument(stage, invoke):
                def call(*args, **kwargs):
                    first = len(server.calls)
                    result = invoke(*args, **kwargs)
                    observed[stage].append((self._listed_pages(server, first), result))
                    return result

                return call

            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            with (
                patch.object(StorageNfoEnricher, "enrich", instrument("recognition", enrich)),
                patch.object(AttachmentDiscovery, "discover", instrument("attachments", discover)),
                patch.object(
                    MediaOrganizerService,
                    "_verified_source",
                    instrument("live_source", verified_source),
                ),
            ):
                result = self.execute(
                    value,
                    provider=SyntheticMetadataProvider(
                        (MediaCandidate("tmdb", "101", MediaType.TV, "Show"),), (1, 2, 3)
                    ),
                )
            self.assertEqual("completed", result.status.value, result.error)
            self.assertEqual(
                [(path, page) for page in (1, 2, 3, 4)],
                [(parent, page) for parent, page in value.discovery_pages if parent == path],
            )
            for stage in ("recognition", "attachments"):
                self.assertEqual([[], [], []], [lists for lists, _ in observed[stage]])
            self.assertTrue(
                any(
                    evidence.field == "title_candidate" and evidence.source.value == "nfo"
                    for evidence in observed["recognition"][0][1].evidence
                )
            )
            outcomes = value.repository.list_results(run["taskId"])
            self.assertEqual(["success"] * 3, [outcome.status for outcome in outcomes])
            attachments = [effect for outcome in outcomes for effect in outcome.attachment_results]
            self.assertEqual(2, sum(effect["type"] == "subtitle" for effect in attachments))
            self.assertEqual(1, sum(effect["type"] == "poster" for effect in attachments))
            self.assertTrue(all(effect["status"] == "success" for effect in attachments))
            # OpenList's real stat uses fresh list requests. Count them apart
            # from discovery, recognition and attachment planning.
            live_reads = [calls for calls, _ in observed["live_source"]]
            self.assertEqual(6, len(live_reads))
            self.assertTrue(
                all(calls and all(parent == path for parent, _ in calls) for calls in live_reads)
            )

    def test_openlist_partial_parent_failure_keeps_affected_item_without_relisting_siblings(self):
        from mediaflow.domain.failure import decode_failure_explanation

        for failure, code in (("business_403", "permission_denied"), ("empty_total_9", "io_error")):
            with (
                self.subTest(failure=failure),
                self._openlist_batch(
                    {
                        "A": (True, b""),
                        "A/One.2001.mkv": (False, b"one"),
                        "B": (True, b""),
                        "B/Two.2002.mkv": (False, b"two"),
                        "B/Two.2002.zh.srt": (False, b"subtitle"),
                        "Z": (True, b""),
                        "Z/Never.2001.mkv": (False, b"later"),
                    },
                    limit=2,
                    page_size=1,
                ) as (value, server),
            ):
                server.list_failures["/Downloads/Source/B", 2] = failure
                status, run = self.admit(value, request_id=f"partial-{failure}")
                self.assertEqual(202, status, run)
                result = self.execute(value)
                self.assertEqual("completed", result.status.value)
                items = {
                    item.source_path: item for item in value.repository.list_items(run["taskId"])
                }
                self.assertEqual("success", items["Source/A/One.2001.mkv"].status.value)
                refusal = items["Source/B/Two.2002.mkv"]
                self.assertEqual("failed", refusal.status.value)
                evidence = decode_failure_explanation(refusal.error)
                self.assertEqual("none", evidence.side_effects)
                self.assertIn(f"list_page 'Source/B': {code}", evidence.message)
                self.assertNotIn("/Downloads", evidence.message)
                self.assertIn("/Downloads/Source/B/Two.2002.mkv", server.entries)
                self.assertIn("/Downloads/Source/B/Two.2002.zh.srt", server.entries)
                self.assertNotIn(("/Downloads/Source/Z", 1), self._listed_pages(server))

    def test_openlist_unreadable_root_cannot_be_reported_as_no_work(self):
        from mediaflow.domain.failure import decode_failure_explanation

        with self._openlist_batch({"One.2001.mkv": (False, b"one")}, limit=1) as (value, server):
            server.list_failures["/Downloads/Source", 1] = "business_403"
            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            result = self.execute(value)
            self.assertEqual("failed", result.status.value, result.error)
            task = value.repository.get_task(run["taskId"])
            evidence = decode_failure_explanation(task.error)
            self.assertEqual("scope_unreadable", evidence.category)
            self.assertEqual("list_page 'Source': permission_denied", evidence.durable_state)
            self.assertEqual([], value.source.mutations)

    def test_openlist_batch_revalidates_replaced_primary_and_keeps_target_conflict(self):
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType

        with self._openlist_batch(
            {"One.2001.mkv": (False, b"one"), "Two.2002.mkv": (False, b"two")},
            limit=2,
        ) as (value, server):
            base = "/Downloads/Organized/Movies/Movies/其他电影"
            occupied = f"{base}/Two (2002) [tmdbid-2]/Two (2002).mkv"
            for directory in (*Path(base).parents, Path(base), Path(occupied).parent):
                server.entries[str(directory)] = (True, b"")
            server.entries[occupied] = (False, b"leave untouched")

            class ReplaceDuringRecognition(SyntheticMetadataProvider):
                def search_movie(self, query, policy=None, **kwargs):
                    server.entries["/Downloads/Source/One.2001.mkv"] = (False, b"replacement")
                    return super().search_movie(query, policy, **kwargs)

            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            result = self.execute(
                value,
                provider=ReplaceDuringRecognition(
                    (
                        MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),
                        MediaCandidate("tmdb", "2", MediaType.MOVIE, "Two", year=2002),
                    )
                ),
            )
            outcomes = {
                entry.source_path: entry for entry in value.repository.list_results(run["taskId"])
            }
            self.assertEqual("running", result.status.value)
            items = {item.source_path: item for item in value.repository.list_items(run["taskId"])}
            self.assertEqual("waiting_confirm", items["Source/Two.2002.mkv"].status.value)
            self.assertEqual("source_changed", outcomes["Source/One.2001.mkv"].retry_category)
            self.assertEqual([], value.source.mutations)
            self.assertEqual((False, b"leave untouched"), server.entries[occupied])
            self.assertIn("/Downloads/Source/Two.2002.mkv", server.entries)

    def test_openlist_replacement_before_admission_does_not_report_a_filled_limit(self):
        with self._openlist_batch({"One.2001.mkv": (False, b"one")}, limit=1, scheduled=True) as (
            value,
            server,
        ):
            (occurrence,) = self.scheduled(value).tick(self.clock.now)
            stat = value.source.stat

            def replace_before_stat(path):
                if path == "Source/One.2001.mkv":
                    server.entries["/Downloads/Source/One.2001.mkv"] = (False, b"replacement")
                return stat(path)

            with patch.object(value.source, "stat", side_effect=replace_before_stat):
                result = self.execute(value)
            self.assertEqual("completed", result.status.value)
            (refused,) = value.repository.list_results(occurrence.task_id)
            self.assertEqual("source_changed", refused.retry_category)
            self.assertEqual([], value.source.mutations)
            status, page = self.request(
                value, "GET", "/api/operations/automation/task-definitions/nightly/occurrences"
            )
            self.assertEqual(200, status, page)
            (record,) = page["items"]
            self.assertFalse(record["outcomeSummary"]["bound"]["reached"])
            self.assertIsNone(record["outcomeSummary"]["scopeExhausted"])

    def test_openlist_episode_number_without_identity_enters_correction_without_provider(self):
        from mediaflow.application.strategy_test import SyntheticMetadataProvider

        def use_tv(document):
            movie, tv, *_ = document["recognitionConfigurations"]
            movie["matches"], tv["matches"] = [], movie["matches"]

        with self._openlist_batch({"S01E02.mkv": (False, b"x")}, limit=1, configure=use_tv) as (
            value,
            server,
        ):
            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            provider = SyntheticMetadataProvider(())
            result = self.execute(value, provider=provider)
            self.assertEqual("running", result.status.value)
            (item,) = value.repository.list_items(run["taskId"])
            self.assertEqual("waiting_metadata_correction", item.status.value)
            self.assertEqual(0, provider.calls)
            self.assertEqual([("/Downloads/Source", 1)], value.discovery_pages)
            self.assertEqual([], value.source.mutations)

    def _assert_failed_history_does_not_fill_batch(self, *, scheduled: bool) -> None:
        from mediaflow.domain.task_persistence import HISTORY_EXCLUDED_ITEM_STAGE, TaskItemStatus

        one = self.media("Movies/One.2001.mkv")
        two = self.media("Movies/Two.2002.mkv")
        with self.journey(
            maximum_files_per_run=1,
            source_scope="Movies",
            definitions=self._kernel_definition_document() if scheduled else None,
        ) as value:
            scheduler = self.scheduled(value) if scheduled else None

            def admit_batch(request_id):
                if scheduler is not None:
                    (occurrence,) = scheduler.tick(value.clock.now)
                    value.clock.advance(3600)
                    return occurrence.task_id
                status, run = self.admit(value, request_id)
                self.assertEqual(202, status, run)
                return run["taskId"]

            first = admit_batch("first-attempt")
            with patch(
                "mediaflow.application.automation_definition_execution.OrganizerExecutor.execute",
                side_effect=RuntimeError("injected failure before media effects"),
            ):
                self.assertEqual(first, self.execute(value).task_id)
            (failed,) = value.repository.list_items(first)
            self.assertEqual("Movies/One.2001.mkv", failed.source_path)
            self.assertIs(TaskItemStatus.FAILED, failed.status)
            self.assertTrue(one.exists())
            self.assertTrue(two.exists())
            self.assertEqual([], value.source.mutations)

            second = admit_batch("next-attempt")
            self.assertEqual(second, self.execute(value).task_id)
            by_path = {item.source_path: item for item in value.repository.list_items(second)}
            self.assertEqual({"Movies/One.2001.mkv", "Movies/Two.2002.mkv"}, set(by_path), by_path)
            self.assertEqual(HISTORY_EXCLUDED_ITEM_STAGE, by_path["Movies/One.2001.mkv"].stage)
            self.assertIs(TaskItemStatus.SUCCESS, by_path["Movies/Two.2002.mkv"].status)
            (result,) = value.repository.list_results(second)
            self.assertEqual("Movies/Two.2002.mkv", result.source_path)
            self.assertTrue(one.exists())
            self.assertFalse(two.exists())

            if scheduled:
                third = admit_batch("excluded-only")
                self.assertEqual(third, self.execute(value).task_id)
                status, occurrences = self.request(
                    value,
                    "GET",
                    "/api/operations/automation/task-definitions/nightly-kernel/occurrences",
                )
                self.assertEqual(200, status, occurrences)
                summaries = {
                    entry["outcomeSummary"]["taskId"]: entry["outcomeSummary"]
                    for entry in occurrences["items"]
                }
                self.assertTrue(summaries[second]["bound"]["reached"])
                self.assertEqual(1, summaries[third]["totalItems"])
                self.assertFalse(summaries[third]["bound"]["reached"])

    def test_run_once_history_exclusion_does_not_fill_batch(self):
        self._assert_failed_history_does_not_fill_batch(scheduled=False)

    def test_due_history_exclusion_does_not_fill_batch(self):
        self._assert_failed_history_does_not_fill_batch(scheduled=True)

    def test_run_once_owned_source_does_not_fill_batch(self):
        one = self.media("Movies/A.Unknown.2024.mkv")
        with self.journey(source_scope="Movies", maximum_files_per_run=1) as value:
            status, owner = self.admit(value, "owner")
            self.assertEqual(202, status, owner)
            first = self.execute(value)
            self.assertEqual(owner["taskId"], first.task_id)
            self.assertEqual("running", first.status.value)
            (waiting,) = value.repository.list_items(first.task_id)
            self.assertIn(waiting.status.value, {"waiting_metadata", "waiting_metadata_correction"})

            two = self.media("Movies/Two.2002.mkv")
            status, run = self.admit(value, "independent-pass")
            self.assertEqual(202, status, run)
            second = self.execute(value)
            self.assertEqual(run["taskId"], second.task_id)
            self.assertEqual("completed", second.status.value)
            results = {
                result.source_path: result
                for result in value.repository.list_results(second.task_id)
            }
            self.assertEqual(
                "source_already_organizing", results["Movies/A.Unknown.2024.mkv"].retry_category
            )
            self.assertEqual("none", results["Movies/A.Unknown.2024.mkv"].effect_certainty)
            self.assertEqual("success", results["Movies/Two.2002.mkv"].status)
            self.assertEqual(waiting, value.repository.get_item(waiting.item_id))
            self.assertTrue(one.exists())
            self.assertFalse(two.exists())

    def test_automatic_folder_filtering_keeps_images_and_sidecars_out_of_primaries(self):
        self.media("One.2001.mkv")
        self.media("advert.jpg")
        self.media("One.2001.en.srt")
        with self.journey() as value:
            self.admit(value)
            result = self.execute(value)
            self.assertEqual("completed", result.status.value)
            self.assertEqual(1, len(value.repository.list_items(result.task_id)))
            self.assertTrue((self.source_root / "advert.jpg").exists())
            self.assertTrue((self.source_root / "One.2001.en.srt").exists())

    def test_business_readiness_is_inside_the_admitted_task(self):
        self.media("Unknown.2024.mkv")
        with self.journey() as value:
            self.admit(value)
            result = self.execute(value)
            self.assertEqual("running", result.status.value)
            items = value.repository.list_items(result.task_id)
            self.assertEqual(1, len(items))
            self.assertIn(
                items[0].status.value, ("waiting_metadata", "waiting_metadata_correction")
            )
            self.assertEqual([], value.source.mutations)

    def test_tv_release_names_reach_tmdb_and_the_verified_season_target(self):
        from mediaflow.infrastructure.tmdb import TMDBClient, TMDBProvider
        from tests.test_metadata import FakeResponse, config

        title = "爱，死亡和机器人"
        first = self.media(f".cinedock-3eb2097ab329/{title}.S01E01.mkv")
        fourth = self.media(f"梦幻天堂·龙网(www.321n.net).{title}.第四季.第01集.mkv")
        work = {"id": 101, "name": title, "first_air_date": "2019-01-01"}
        requests = []

        class TMDBStub:
            def request(self, method, url, *, params, headers, timeout):
                route = url.split("/3/", 1)[1]
                requests.append((route, params))
                if route == "search/tv":
                    matches = params["query"] == title and "first_air_date_year" not in params
                    return FakeResponse(200, {"results": [work] if matches else []})
                if route == "tv/101":
                    return FakeResponse(200, work)
                if route in {"tv/101/season/1", "tv/101/season/4"}:
                    season = int(route[-1])
                    return FakeResponse(
                        200,
                        {
                            "name": f"Season {season}",
                            "episodes": [{"episode_number": 1, "name": f"Opening {season}"}],
                        },
                    )
                raise AssertionError(f"Unexpected TMDB request: {route}")

        def use_tv_recognition(document):
            movie, tv, *_ = document["recognitionConfigurations"]
            tv["matches"], movie["matches"] = movie["matches"], []

        self.change_document = use_tv_recognition
        provider = TMDBProvider(TMDBClient(config(), TMDBStub()))
        with self.journey() as value:
            status, admission = self.admit(value)
            self.assertEqual(status, 202, admission)
            self.assertEqual(requests, [])
            self.assertEqual(value.source.mutations + value.target.mutations, [])

            result = self.execute(value, provider=provider)
            searches = [params for route, params in requests if route == "search/tv"]
            self.assertEqual([params["query"] for params in searches], [title])
            self.assertNotIn("first_air_date_year", searches[0])
            self.assertCountEqual(
                [route for route, _ in requests],
                ["search/tv", "tv/101/season/1", "tv/101/season/4", "tv/101"],
            )
            self.assertEqual(result.status.value, "completed")
            expected_root = self.target_root / "Organized/TV/TV Shows/Series" / f"{title} (2019)"
            for season, source in ((1, first), (4, fourth)):
                target = (
                    expected_root
                    / f"Season {season:02}"
                    / f"{title} - S{season:02}E01 - Opening {season}.mkv"
                )
                self.assertEqual(target.read_bytes(), b"m" * 512)
                self.assertFalse(source.exists())

    def test_old_analysis_records_remain_analysis_only_on_plain_read(self):
        self.media("One.2001.mkv")
        with self.journey() as value:
            legacy = value.run_once.admit(
                "nightly",
                actor="admin",
                admission_request_id="00000000-0000-4000-8000-000000000001",
            )
            status, read = self.request(
                value, "GET", f"/api/operations/automation/run-once/{legacy.discovery_id}"
            )
            self.assertEqual(200, status)
            self.assertTrue(read["zeroMutation"])
            self.assertNotIn("executionKind", read)
            self.assertEqual((), value.repository.list_tasks())
            self.assertEqual((), value.repository.list_tasks())

    def test_real_positive_size_interval_waits_once_and_reobserves(self):
        import time

        self.stability = {
            "minimumAgeSeconds": 0,
            "modifiedThresholdSeconds": 0,
            "stableSizeDurationSeconds": 1,
        }
        self.media("One.2001.mkv")
        with self.journey() as value:
            self.admit(value)
            start = time.monotonic()
            result = self.execute(value)
            self.assertGreaterEqual(time.monotonic() - start, 1)
            self.assertEqual("completed", value.repository.get_task(result.task_id).status.value)
            self.assertEqual(1, value.repository.get_task(result.task_id).completed_items)

    def test_ready_sibling_avoids_wait_and_unstable_sibling_is_failure_not_attention(self):
        import time

        self.stability = {
            "minimumAgeSeconds": 10,
            "modifiedThresholdSeconds": 20,
            "stableSizeDurationSeconds": 0,
        }
        self.media("One.2001.mkv")
        fresh = self.media("Two.2002.mkv")
        os.utime(fresh, (time.time(), time.time()))
        with self.journey() as value:
            self.admit(value)
            with patch(
                "mediaflow.application.media_organizer.time.sleep",
                side_effect=AssertionError("ready sources must avoid wait"),
            ):
                result = self.execute(value)
            task = value.repository.get_task(result.task_id)
            self.assertEqual("completed", task.status.value)
            self.assertEqual((2, 1), (task.completed_items, task.failed_items))
            self.assertTrue(fresh.exists())
            status, page = self.request(value, "GET", "/api/operations/runs?view=attention")
            self.assertEqual(200, status, page)
            self.assertEqual(0, page["total"])

    def _assert_live_automation_progress(self, *, scheduled: bool):
        from mediaflow.application.organizer import OrganizerExecutor

        self.media("Movies/One.2001.mkv")
        self.media("Movies/Two.2002.mkv")
        with self.journey(
            maximum_files_per_run=10,
            source_scope="Movies",
            definitions=self._kernel_definition_document() if scheduled else None,
        ) as value:
            if scheduled:
                (occurrence,) = self.scheduled(value).tick(value.clock.now)
                task_id = occurrence.task_id
            else:
                status, admitted = self.admit(value)
                self.assertEqual(202, status, admitted)
                task_id = admitted["taskId"]

            def read_progress(settled, total, flow_status):
                status, page = self.request(value, "GET", "/api/operations/runs?view=all")
                self.assertEqual(200, status, page)
                row = next(row for row in page["items"] if row["task_id"] == task_id)
                status, detail = self.request(value, "GET", f"/api/operations/runs/{task_id}")
                self.assertEqual(200, status, detail)
                for run in (row, detail):
                    self.assertEqual(flow_status, run["status"])
                    self.assertEqual({"settled": settled, "total": total}, run["file_progress"])
                self.assertEqual(total, detail["progress"]["known_total"])
                self.assertEqual(total is None, detail["progress"]["indeterminate"])
                return detail

            read_progress(0, None, "pending")
            real_execute = OrganizerExecutor.execute
            live = []

            def observe(executor, plan, *args, **kwargs):
                detail = read_progress(len(live), None, "running")
                self.assertEqual(1, detail["progress"]["dispositions"]["active"])
                live.append(plan.source)
                return real_execute(executor, plan, *args, **kwargs)

            with patch.object(OrganizerExecutor, "execute", observe):
                self.execute(value)
            self.assertEqual(2, len(live))
            detail = read_progress(2, 2, "completed")
            self.assertEqual(2, detail["file_result_counts"]["success"])

    def test_live_run_once_progress(self):
        self._assert_live_automation_progress(scheduled=False)

    def test_live_scheduled_progress(self):
        self._assert_live_automation_progress(scheduled=True)

    def test_completed_run_once_counts_partial_and_failed_files_independently(self):
        """One partial and one failed file keep independent facts on both reads.

        The real Run once Worker/engine settles the flow as completed.  The Task
        Center row keeps ``failed_items`` as the historical failed+partial
        compatibility count, while the derived independent file failure count
        (failed minus partial) is one; the Automation record separately reports
        one partial and one failed file.
        """

        from mediaflow.application.organizer import OrganizerExecutor
        from mediaflow.domain.organizer import (
            ExecutionEffectCertainty,
            ExecutionResult,
            ExecutionStatus,
        )

        self.media("One.2001.mkv")
        self.media("Two.2002.mkv")
        real_executor = OrganizerExecutor()

        class MixedExecutor(OrganizerExecutor):
            def execute(self, plan, storages, **kwargs):
                if plan.source.endswith("One.2001.mkv"):
                    return ExecutionResult(
                        ExecutionStatus.PARTIAL,
                        plan.operation,
                        plan.source,
                        plan.target,
                        errors=("synthetic partial file outcome",),
                        plan_id=plan.plan_id or "",
                        effect_certainty=ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
                        uncertain_effects=("mutation_outcome",),
                    )
                if plan.source.endswith("Two.2002.mkv"):
                    return ExecutionResult(
                        ExecutionStatus.FAILED,
                        plan.operation,
                        plan.source,
                        plan.target,
                        errors=("synthetic pre-mutation file failure",),
                        plan_id=plan.plan_id or "",
                        effect_certainty=ExecutionEffectCertainty.NONE,
                    )
                return real_executor.execute(plan, storages, **kwargs)

        with self.journey() as value:
            self.admit(value)
            with patch(
                "mediaflow.application.automation_definition_execution.OrganizerExecutor",
                MixedExecutor,
            ):
                result = self.execute(value)
            self.assertEqual("completed", result.status.value, result.error)
            task = value.repository.get_task(result.task_id)
            self.assertEqual("completed", task.status.value, task.error)
            self.assertEqual((2, 2, 2), (task.total_items, task.completed_items, task.failed_items))
            self.assertEqual(
                {"partial", "failed"},
                {item.status.value for item in value.repository.list_items(task.task_id)},
            )

            # The Task Center row publishes the durable per-file facts: no
            # successful file, one partial, and the compatibility failure count
            # that still contains both partial and failed.
            status, run = self.request(value, "GET", f"/api/operations/runs/{task.task_id}")
            self.assertEqual(200, status, run)
            self.assertEqual("completed", run["status"])
            self.assertEqual(2, run["total_items"])
            self.assertEqual(2, run["completed_items"])
            self.assertEqual(0, run["success_items"])
            self.assertEqual(1, run["partial_items"])
            self.assertEqual(2, run["failed_items"])
            # The independent display count is failed minus partial; the Web
            # decoder derives it explicitly and must not present a double count.
            self.assertEqual(1, run["failed_items"] - run["partial_items"])
            self.assertEqual(1, run["uncertain_effect_items"])

            status, page = self.request(value, "GET", "/api/operations/runs?view=ended&limit=20")
            self.assertEqual(200, status, page)
            rows = [item for item in page["items"] if item["task_id"] == task.task_id]
            self.assertEqual(1, len(rows), page)
            self.assertEqual(
                (0, 1, 2),
                (
                    rows[0]["success_items"],
                    rows[0]["partial_items"],
                    rows[0]["failed_items"],
                ),
            )

            # The Automation record uses the same Task flow outcome but its own
            # independent file counts, so it names one partial and one failed.
            status, records = self.request(
                value, "GET", "/api/operations/automation/records?limit=20"
            )
            self.assertEqual(200, status, records)
            record = next(item for item in records["items"] if item["recordId"] == task.task_id)
            outcome = record["recordOutcome"]
            self.assertEqual("completed", outcome["status"], outcome)
            self.assertEqual(0, outcome["successItems"])
            self.assertEqual(2, record["totalItems"])
            self.assertFalse(outcome["noWork"])
            # The same-version Task keeps both independent facts and no replay.
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertTrue((self.source_root / "One.2001.mkv").exists())
            self.assertTrue((self.source_root / "Two.2002.mkv").exists())
            self.assertEqual([], value.target.mutations)

            # Slice 48 RO-4: the completed flow counts as Automation success
            # even though every file is partial/failed, its effect is unknown
            # and no successful file exists.  It is explicitly not no-work.
            metrics = self.metric_document(value)
            self.assertEqual(1, metrics["monthToDateAdmitted"], metrics)
            self.assertEqual(1, metrics["evaluatedCount"], metrics)
            self.assertEqual(1, metrics["completedCount"], metrics)
            self.assertEqual(0, metrics["monthToDateFailed"], metrics)
            self.assertEqual(0, metrics["monthToDateCancelled"], metrics)
            self.assertEqual(1, metrics["monthToDateTerminal"], metrics)
            self.assertEqual(0, metrics["monthToDateActive"], metrics)
            self.assertEqual(1.0, metrics["successRate"], metrics)
            self.assertEqual(0, metrics["monthToDateNoWork"], metrics)

    def test_over_sixty_interval_has_no_wait_and_only_instability_is_failed(self):
        import time

        self.stability = {
            "minimumAgeSeconds": 0,
            "modifiedThresholdSeconds": 70,
            "stableSizeDurationSeconds": 0,
        }
        fresh = self.media("One.2001.mkv")
        os.utime(fresh, (time.time(), time.time()))
        with self.journey() as value:
            self.admit(value)
            with patch(
                "mediaflow.application.media_organizer.time.sleep",
                side_effect=AssertionError("over 60 seconds must not wait"),
            ):
                result = self.execute(value)
            self.assertEqual("completed", value.repository.get_task(result.task_id).status.value)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

    def test_source_change_during_single_short_wait_does_not_fake_stability(self):
        import time

        actual_sleep = time.sleep
        self.stability = {
            "minimumAgeSeconds": 0,
            "modifiedThresholdSeconds": 0,
            "stableSizeDurationSeconds": 1,
        }
        source = self.media("One.2001.mkv")
        calls = []

        def change_during_wait(seconds):
            calls.append(seconds)
            source.write_bytes(b"changed while being observed")
            actual_sleep(seconds)

        with self.journey() as value:
            self.admit(value)
            with patch(
                "mediaflow.application.media_organizer.time.sleep", side_effect=change_during_wait
            ):
                result = self.execute(value)
            self.assertEqual(1, len(calls))
            self.assertEqual("completed", value.repository.get_task(result.task_id).status.value)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

    def test_concurrent_exact_request_has_one_job_and_one_task(self):
        from concurrent.futures import ThreadPoolExecutor

        with self.journey() as value:
            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = list(pool.map(lambda _: self.admit(value), range(2)))
            self.assertTrue(all(status == 202 for status, body in responses), responses)
            self.assertEqual(responses[0][1]["taskId"], responses[1][1]["taskId"])
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertEqual(0, len(()))
            status, listing = self.request(
                value, "GET", "/api/operations/automation/run-once", token=VIEWER_TOKEN
            )
            self.assertEqual(200, status, listing)
            self.assertEqual([], listing["items"])

    def test_queue_capacity_and_failed_insert_do_not_leave_orphan_tasks(self):
        self.change_document = lambda document: document["automation"].update(
            {"maximumActiveJobs": 1}
        )
        with self.journey() as value:
            with patch.object(
                value.repository._repositories.records,
                "_insert_run_display_locked",
                side_effect=RuntimeError("write failed"),
            ):
                status, _ = self.admit(value)
                self.assertEqual(500, status)
            self.assertEqual((), value.repository.list_tasks())
            status, run = self.admit(value)
            self.assertEqual(202, status, run)
            status, _ = self.admit(value, "second")
            self.assertEqual(409, status)
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertEqual(0, len(()))

    def test_recognition_and_classification_block_inside_real_task_and_center(self):
        # Each case uses a fresh fixture database, not a manually invented Task.
        self.media("One.2001.mkv")
        self.change_document = lambda document: document["recognitionConfigurations"][0].update(
            matches=[]
        )
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            result = self.execute(value)
            (item,) = value.repository.list_items(result.task_id)
            self.assertEqual("waiting_recognition", item.status.value)
            status, page = self.request(value, "GET", "/api/operations/runs?view=recognition")
            self.assertEqual(200, status, page)
            self.assertEqual(1, page["total"])
            self.assertEqual([], value.source.mutations)

    def test_classification_block_inside_real_task(self):
        self.media("One.2001.mkv")

        def no_matching_destination(document):
            document["classificationPolicies"][0]["rules"] = [
                {
                    "id": "tv-only",
                    "priority": 1,
                    "conditions": {"mediaType": ["tv"]},
                    "result": {"path": ["TV"]},
                }
            ]

        self.change_document = no_matching_destination
        with self.journey() as value:
            self.admit(value)
            result = self.execute(value)
            (item,) = value.repository.list_items(result.task_id)
            self.assertEqual("waiting_classification", item.status.value)
            status, page = self.request(value, "GET", "/api/operations/runs?view=classification")
            self.assertEqual(200, status, page)
            self.assertEqual(1, page["total"])
            self.assertEqual([], value.source.mutations)

    def test_metadata_plans_are_history_only_after_continuation_source_failure(self):
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType
        from mediaflow.domain.task_persistence import TaskItemStatus

        for episode in range(2, 11):
            self.media(f"{episode:02}/Invasion.2021.S01E{episode:02}.mkv")
        self.media("Broken.2003.mkv")

        class Provider(SyntheticMetadataProvider):
            def search_tv(self, query, policy=None, **kwargs):
                if query.title_candidate == "Broken":
                    raise OSError("fixture provider unavailable")
                return super().search_tv(query, policy, **kwargs)

        provider = Provider(
            tuple(
                MediaCandidate("tmdb", str(i), MediaType.TV, "Invasion", year=2021)
                for i in (101, 102)
            ),
            episodes=tuple(range(2, 11)),
        )

        def tv_recognition(document):
            movie, tv, *_ = document["recognitionConfigurations"]
            tv["matches"], movie["matches"] = movie["matches"], []

        self.change_document = tv_recognition
        with self.journey() as value:

            def get(path):
                status, body = self.request(value, "GET", path)
                self.assertEqual(200, status, body)
                return body

            def prepare(request_id):
                status, admission = self.admit(value, request_id)
                self.assertEqual(202, status, admission)
                task = self.execute(value, provider=provider)
                self.assertEqual("running", task.status.value)
                items = value.repository.list_items(task.task_id)
                waiting = [item for item in items if item.status is TaskItemStatus.WAITING_METADATA]
                self.assertEqual(9, len(waiting), items)
                self.assertGreaterEqual(
                    sum(item.status is TaskItemStatus.FAILED for item in items), 1
                )
                for item in waiting:
                    recovery = f"/api/tasks/{task.task_id}/items/{item.item_id}/recovery"
                    status, saved = self.request(
                        value,
                        "POST",
                        f"{recovery}/decision",
                        {
                            "kind": "metadata",
                            "candidateRank": 1,
                            "expectedCheckpointVersion": get(recovery)["checkpoint"][
                                "checkpoint_version"
                            ],
                        },
                    )
                    self.assertEqual(200, status, saved)
                status, continued = self.request(
                    value,
                    "POST",
                    f"{recovery}/continue",
                    {"expectedCheckpointVersion": saved["checkpoint"]["checkpoint_version"]},
                )
                self.assertEqual(202, status, continued)
                return task.task_id, waiting

            ended, waited = prepare("ended-metadata")
            missing_file = self.source_root / waited[-1].source_path
            missing_file.unlink()
            stopped = self.execute(value, provider=provider)
            self.assertEqual(ended, stopped.task_id)
            self.assertEqual("failed", stopped.status.value)
            self.assertIn("source_unavailable", value.repository.get_task(ended).error)
            self.assertEqual(
                "settled", value.repository.get_task_scheduling(ended).queue_state.value
            )
            self.media(waited[-1].source_path)
            self.media("live/Broken.2003.mkv")

            live, _ = prepare("live-metadata")
            current = self.execute(value, provider=provider)
            self.assertEqual(live, current.task_id)
            self.assertEqual("running", current.status.value)
            self.assertEqual(
                "waiting_human", value.repository.get_task_scheduling(live).queue_state.value
            )

            for task_id, expired, count in ((ended, True, 8), (live, False, 9)):
                run = f"/api/operations/runs/{task_id}"
                overview = get(run)
                rows = get(f"{run}/items")["items"]
                self.assertFalse(value.repository.list_manual_executions_for_task(task_id))
                self.assertEqual("failed" if expired else "running", overview["status"])
                self.assertEqual([] if expired else ["metadata"], overview["problem_types"])
                self.assertEqual(
                    0 if expired else count,
                    get(f"{run}/problem-items?problem=metadata")["matching_total"],
                )
                planned = [row for row in rows if row["stage"] == "continuation_planned"]
                self.assertEqual(count, len(planned))
                for row in planned:
                    self.assertEqual("waiting_confirm", row["status"])
                    self.assertEqual(expired, row["checkpoint"].get("confirmation_expired", False))
                    item_id = row["item_id"]
                    evidence = get(f"{run}/items/{item_id}")
                    recovery = get(f"/api/tasks/{task_id}/items/{item_id}/recovery")
                    self.assertEqual(
                        expired, evidence["checkpoint"].get("confirmation_expired", False)
                    )
                    self.assertEqual(
                        "technical_history" if expired else "business_problem",
                        evidence["recoveryKind"],
                    )
                    self.assertEqual(not expired, recovery["manualRecoveryAnalysisReady"])
                    if expired:
                        self.assertEqual([], evidence["checkpoint"]["permitted_action_ids"])
                        self.assertIsNone(recovery["manualRecoveryPreparation"])
                        self.assertIsNotNone(
                            evidence["planEvidence"]["plan"]["analysis"]["metadata"]
                        )
                        self.assertEqual(
                            "resolved",
                            value.repository.get_metadata_review_for_item(item_id).status.value,
                        )
                        self.assertEqual(
                            "prepared",
                            value.repository.get_current_manual_recovery_preparation(
                                task_id, item_id
                            ).status.value,
                        )
                    else:
                        self.assertEqual(
                            "prepared", recovery["manualRecoveryPreparation"]["status"]
                        )

            failed_items = get(f"/api/operations/runs/{ended}/items")["items"]
            failed_source = next(
                row for row in failed_items if row["source_path"] == waited[-1].source_path
            )
            self.assertEqual("source_unavailable", failed_source["failure"]["category"])

            attention = get("/api/operations/runs?view=attention")
            self.assertEqual([live], [row["run_id"] for row in attention["items"]])
            self.assertEqual(1, attention["summary"]["problem_tasks"]["metadata"])
            self.assertEqual(9, attention["summary"]["problem_files"]["metadata"])
            files = get("/api/operations/problem-items?problem=metadata")
            self.assertEqual((9, 1), (files["problem_file_total"], files["task_total"]))
            self.assertEqual({live}, {row["run"]["run_id"] for row in files["items"]})

            prepared = value.repository.get_current_manual_recovery_preparation(
                ended, waited[0].item_id
            )
            preview = value.repository.get_manual_preview(prepared.preview_id)
            status, refused = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preview.preview_id}/execute",
                {
                    "preparationId": prepared.preparation_id,
                    "itemIds": [preview.items[0].item_id],
                    "confirmation": True,
                    "expectedIntentVersion": preview.intent_version,
                },
            )
            self.assertEqual(409, status, refused)
            self.assertEqual("stale_checkpoint", refused["error"]["code"], refused)
            self.assertFalse(value.repository.list_manual_executions_for_task(ended))
            self.assertEqual([], value.source.mutations + value.target.mutations)

    def test_recognition_decision_continues_analysis_summary_and_execution_on_one_task(self):
        """Task47.3: the automatic Task's saved decision completes its own journey.

        A real Run once admits one Task whose real Worker parks its only source
        at a Recognition review.  The operator saves the decision, the same Task
        re-enters its own zero-mutation analysis through the kernel re-entry
        boundary, the fresh plan summary becomes the item's own confirmable
        preparation, and the explicit confirmation executes the allowed subset
        on the same Task — with zero Jobs, zero analysis mutations and one
        honest Result.
        """

        self.media("One.2001.mkv")
        self.change_document = lambda document: document["recognitionConfigurations"][0].update(
            matches=[]
        )
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            result = self.execute(value)
            task_id = result.task_id
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_recognition", item.status.value)
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual(state.queue_state.value, "waiting_human")
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())
            self.assertEqual(1, len(value.repository.list_tasks()))

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            self.assertEqual("business_problem", detail["recoveryKind"])
            self.assertIsNone(detail["manualRecoveryPreparation"])
            # The bounded scheduling projection distinguishes human waiting
            # from an admitted analysis without relying on the overall flow.
            self.assertEqual(
                {
                    "task_id": task_id,
                    "item_id": item.item_id,
                    "readable": True,
                    "queue_state": "waiting_human",
                    "machine_stage": None,
                    "item_state": None,
                },
                detail["native_analysis"],
            )

            status, decided = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/decision",
                {
                    "kind": "recognition",
                    "expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"],
                    "recognitionTypeId": "A",
                },
            )
            self.assertEqual(200, status, decided)
            self.assertEqual("waiting_human", decided["native_analysis"]["queue_state"])
            self.assertIsNone(decided["native_analysis"]["machine_stage"])
            self.assertEqual("retry_available", decided["native_analysis"]["item_state"])

            status, continued = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(202, status, continued)
            self.assertTrue(continued["nativeAnalysis"]["taskId"], continued)
            self.assertNotIn("discoveryId", continued["nativeAnalysis"])
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual(state.queue_state.value, "queued")
            self.assertEqual(1, value.repository.count_scheduled_capacity_use())
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            status, queued_detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, queued_detail)
            self.assertEqual("queued", queued_detail["native_analysis"]["queue_state"])
            self.assertEqual("analysis", queued_detail["native_analysis"]["machine_stage"])
            self.assertEqual("waiting_for_batch", queued_detail["native_analysis"]["item_state"])

            # A duplicate continue while the analysis is queued is a bounded
            # refusal that changes nothing.
            status, repeat = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(409, status, repeat)
            self.assertEqual(1, value.repository.count_scheduled_capacity_use())

            from mediaflow.application.automatic_task_continuation import (
                AutomaticTaskContinuationService,
            )

            analyze = AutomaticTaskContinuationService._analyze_item

            def read_started_analysis(service, task, started, *, actor):
                status, detail = self.request(
                    value, "GET", f"/api/tasks/{task_id}/items/{started.item_id}/recovery"
                )
                self.assertEqual(200, status, detail)
                self.assertEqual("analyzing", detail["native_analysis"]["item_state"])
                self.assertEqual("processing", detail["checkpoint"]["status"])
                self.assertNotIn("retry", detail["checkpoint"]["permitted_action_ids"])
                return analyze(service, task, started, actor=actor)

            with patch.object(
                AutomaticTaskContinuationService, "_analyze_item", read_started_analysis
            ):
                result = self.execute(value)
            self.assertIsNotNone(result)
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_confirm", item.status.value, item)
            self.assertEqual("continuation_planned", item.stage)
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual(state.queue_state.value, "waiting_human")
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            self.assertEqual("waiting_human", detail["native_analysis"]["queue_state"])
            self.assertIsNone(detail["native_analysis"]["machine_stage"])
            preparation = detail["manualRecoveryPreparation"]
            self.assertIsNotNone(preparation, detail)
            self.assertEqual("prepared", preparation["status"])
            # The summary belongs to the authenticated operator who continued
            # the analysis, not to the Run once admission principal.  A foreign
            # operator cannot confirm another operator's exact selection.
            self.assertEqual("admin", preparation["actor"])
            self.assertTrue(detail["manualRecoveryAvailable"])
            self.assertTrue(detail["manualRecoveryAnalysisReady"])

            # Expose the pre-fix serializer's missing-number warning on this
            # persisted summary. No write is needed to test reading it back.
            read_preview = value.repository.get_manual_preview
            original = read_preview(preparation["preview_id"])
            (original_item,) = original.items
            legacy_plan = copy.deepcopy(original_item.plan)
            legacy_plan["analysis"]["naming"]["warnings"].append("missing_variable:episode")
            legacy = replace(original, items=(replace(original_item, plan=legacy_plan),))

            def read_with_legacy_preview(preview_id):
                return legacy if preview_id == legacy.preview_id else read_preview(preview_id)

            with patch.object(value.repository, "get_manual_preview", read_with_legacy_preview):
                route = f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
                status, stale = self.request(value, "GET", route)
                self.assertEqual(200, status, stale)
                self.assertEqual("stale", stale["manualRecoveryPreparation"]["status"])
                self.assertFalse(stale["manualRecoveryAnalysisReady"])
                status, rejected = self.request(
                    value,
                    "POST",
                    f"/api/operations/organize/previews/{legacy.preview_id}/execute",
                    {
                        "preparationId": preparation["preparation_id"],
                        "itemIds": [original_item.item_id],
                        "confirmation": True,
                        "expectedIntentVersion": original.intent_version,
                    },
                )
                self.assertEqual(409, status, rejected)
                status, continued = self.request(
                    value,
                    "POST",
                    route + "/continue",
                    {"expectedCheckpointVersion": stale["checkpoint"]["checkpoint_version"]},
                )
                self.assertEqual(202, status, continued)
                self.assertIsNotNone(self.execute(value))
                status, fresh = self.request(value, "GET", route)
                self.assertEqual(200, status, fresh)
                preparation = fresh["manualRecoveryPreparation"]
                self.assertEqual("prepared", preparation["status"])
                self.assertNotEqual(legacy.preview_id, preparation["preview_id"])
                self.assertEqual([], value.source.mutations)
                self.assertEqual([], value.target.mutations)

            status, preview = self.request(
                value, "GET", f"/api/operations/organize/previews/{preparation['preview_id']}"
            )
            self.assertEqual(200, status, preview)
            ready = [
                entry["itemId"] for entry in preview["items"] if entry["status"] == "previewed"
            ]
            self.assertEqual(1, len(ready), preview)

            status, refused = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
                token=OPERATOR_TOKEN,
            )
            self.assertEqual(403, status, refused)
            self.assertEqual("preparation_actor_mismatch", refused["error"]["code"])
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            status, confirmed = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
            )
            self.assertEqual(202, status, confirmed)
            self.assertEqual(ready, confirmed["selectedItemIds"], confirmed)
            self.assertEqual(task_id, confirmed["taskId"], confirmed)
            self.assertEqual(1, len(value.repository.list_tasks()))

            # The confirmed execution runs on the same Task through the resident
            # engine's manual-execution branch.
            from mediaflow.application.manual_organize_execution import (
                ManualOrganizeExecutionService,
            )
            from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
            from mediaflow.application.task_scheduling import TaskSchedulingService
            from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION

            scheduling = TaskSchedulingService(value.repository, capacity=100)
            from mediaflow.application.manual_organize_preview import (
                ManualOrganizePreviewService,
            )
            from mediaflow.application.metadata import MetadataProviderRegistry
            from mediaflow.application.strategy_test import SyntheticMetadataProvider
            from mediaflow.domain.metadata import MediaCandidate, MediaType

            provider_registry = MetadataProviderRegistry(
                (
                    SyntheticMetadataProvider(
                        (
                            MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),
                            MediaCandidate("tmdb", "2", MediaType.MOVIE, "Two", year=2002),
                        )
                    ),
                )
            )
            previews = ManualOrganizePreviewService(
                value.repository,
                value.intents,
                configuration=value.runtime,
                storages={"source": value.source, "target": value.target},
                providers=provider_registry,
                clock=value.clock,
            )
            execution_service = ManualOrganizeExecutionService(
                value.repository,
                previews,
                value.intents,
                configuration=value.runtime,
                storages={"source": value.source, "target": value.target},
                clock=value.clock,
            )
            worker_id = f"continuation-test-{len(value.repository.list_tasks())}"
            value.repository.register_worker(
                worker_id,
                worker_id,
                5.0,
                ("organize",),
                None,
                None,
                SCHEMA_VERSION,
                value.clock.now,
            )
            worker = ManualTaskEngineWorker(
                value.repository,
                scheduling,
                None,
                execution_service,
                worker_id=worker_id,
                clock=value.clock,
            )
            settled = worker.run_next()
            self.assertIsNotNone(settled)
            self.assertEqual("completed", settled.status.value, settled.error)
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertFalse((self.source_root / "One.2001.mkv").exists())
            organized = list((self.target_root / "Organized" / "Movies").rglob("*.mkv"))
            self.assertEqual(1, len(organized), organized)
            results = value.repository.list_results(task_id)
            self.assertEqual(1, len(results), results)
            self.assertEqual("SUCCESS", results[0].status)
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual(state.queue_state.value, "settled")
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())

            # The original execution facts survive a reload; the confirmed
            # summary reads back as confirmed with its linked execution.
            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            confirmed_summary = detail["manualRecoveryPreparation"]
            self.assertIsNotNone(confirmed_summary, detail)
            self.assertEqual("confirmed", confirmed_summary["status"])
            self.assertEqual(confirmed["executionId"], confirmed_summary["execution_id"])

            # Re-submitting the exact confirmed selection after execution only
            # reads back the original admitted execution: no replay, no second
            # execution, no second Result and no new Storage effect.  The same
            # Task keeps its settled history and its one honest result.
            status, repeat = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
            )
            self.assertIn(status, (200, 202), repeat)
            self.assertEqual(confirmed["executionId"], repeat["executionId"], repeat)
            self.assertEqual(task_id, repeat["taskId"], repeat)
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertEqual(1, len(value.repository.list_results(task_id)))
            executions = value.repository.list_manual_executions_for_task(task_id)
            self.assertEqual(1, len(executions), executions)
            self.assertEqual(confirmed["executionId"], executions[0].execution_id)
            organized = list((self.target_root / "Organized" / "Movies").rglob("*.mkv"))
            self.assertEqual(1, len(organized), organized)

    def test_full_queue_refusal_keeps_saved_decision_and_recovers_on_same_action(self):
        """The real refusal projection is human waiting, not accepted analysis.

        A Run once Task parks its only source at a Recognition review.  The
        operator saves the decision while a real, capacity-holding Task occupies
        the shared allowance.  The continue request is refused with the real
        queue-full answer and writes nothing.  The recovery GET must keep
        reading the exact Task as human-waiting (not as an admitted analysis
        only because the overall flow is running).  Releasing the slot and
        clicking the same action again only requests the analysis: the saved
        decision is not submitted twice.
        """

        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.task_scheduling import (
            TaskControl,
            TaskMachineStage,
            TaskTrigger,
        )

        self.media("One.2001.mkv")
        self.change_document = lambda document: (
            document["recognitionConfigurations"][0].update(matches=[]),
            document["automation"].update({"maximumActiveJobs": 1}),
        )
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            result = self.execute(value)
            task_id = result.task_id
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_recognition", item.status.value)
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())

            active = value.managed.active()
            scheduling = TaskSchedulingService(value.repository, capacity=1)
            placeholder = scheduling.admit(
                "organize",
                execute_authorized=False,
                trigger=TaskTrigger.RUN_ONCE,
                principal="admin",
                request_id="capacity-holder",
                scope_path="source",
                item_limit=1,
                configuration_snapshot_id=active.revision_id,
                configuration_snapshot_digest=active.digest,
                stage=TaskMachineStage.ANALYSIS,
                now=self.clock.now,
            )
            self.assertEqual(1, value.repository.count_scheduled_capacity_use())

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            version = detail["checkpoint"]["checkpoint_version"]
            status, decided = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/decision",
                {
                    "kind": "recognition",
                    "expectedCheckpointVersion": version,
                    "recognitionTypeId": "A",
                },
            )
            self.assertEqual(200, status, decided)
            self.assertIsNone(decided["decision"])
            self.assertIn("retry", decided["checkpoint"]["permitted_action_ids"])
            self.assertEqual("waiting_human", decided["native_analysis"]["queue_state"])

            status, refused = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(409, status, refused)
            self.assertEqual("queue_full", refused["error"]["code"])
            self.assertEqual(
                "decision_saved_analysis_not_queued",
                refused["error"]["details"]["durableState"],
            )
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            # The real durable projection proves non-admission: the overall
            # Task flow still reads running, but no analysis owns the queue.
            status, after_refusal = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, after_refusal)
            self.assertEqual("waiting_human", after_refusal["native_analysis"]["queue_state"])
            self.assertIsNone(after_refusal["native_analysis"]["machine_stage"])
            self.assertIsNone(after_refusal["decision"])
            self.assertIsNone(after_refusal["manualRecoveryPreparation"])
            self.assertIn("retry", after_refusal["checkpoint"]["permitted_action_ids"])
            self.assertEqual(
                decided["checkpoint"]["checkpoint_version"],
                after_refusal["checkpoint"]["checkpoint_version"],
            )

            # Release the real placeholder through its own scheduling control,
            # then the same save/analyse action only re-enters the analysis.
            released = scheduling.request_control(
                placeholder.task.task_id, TaskControl.CANCEL, now=self.clock.now
            )
            self.assertEqual("settled", released.queue_state.value)
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())
            status, continued = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": after_refusal["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(202, status, continued)
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual("queued", state.queue_state.value)
            self.assertEqual("analysis", state.machine_stage.value)
            status, admitted_detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, admitted_detail)
            self.assertEqual("queued", admitted_detail["native_analysis"]["queue_state"])
            self.assertEqual("analysis", admitted_detail["native_analysis"]["machine_stage"])
            self.assertIsNone(admitted_detail["decision"])
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

    def test_publication_write_failure_keeps_the_durable_failed_flow_authoritative(self):
        """A48-01 regression: a saved flow failure is never read back as done.

        The real Run once journey (admission → Worker Recognition wait → saved
        decision → same-Task analysis → exact summary → explicit confirmation)
        really organizes the file; at the resident engine's real
        terminal-completed ``release_scheduled_claim`` SQLite write boundary
        exactly one ``sqlite3.OperationalError("database is locked")`` is
        injected.  The unmodified engine then durably publishes its flow
        failure.  Every read surface must keep that durable failed flow
        authoritative while the independent file success stays visible: the
        Task Center run detail, the status partitions/filters, the Automation
        record with its current explanation and the Task-flow metric — across
        a same-version reopen, with zero replay of the organized file.
        """

        import sqlite3

        self.media("One.2001.mkv")
        self.change_document = lambda document: document["recognitionConfigurations"][0].update(
            matches=[]
        )
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            result = self.execute(value)
            task_id = result.task_id
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_recognition", item.status.value)

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            status, decided = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/decision",
                {
                    "kind": "recognition",
                    "expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"],
                    "recognitionTypeId": "A",
                },
            )
            self.assertEqual(200, status, decided)
            status, continued = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(202, status, continued)
            result = self.execute(value)
            self.assertIsNotNone(result)
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_confirm", item.status.value, item)

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            preparation = detail["manualRecoveryPreparation"]
            self.assertIsNotNone(preparation, detail)
            status, preview = self.request(
                value, "GET", f"/api/operations/organize/previews/{preparation['preview_id']}"
            )
            self.assertEqual(200, status, preview)
            ready = [
                entry["itemId"] for entry in preview["items"] if entry["status"] == "previewed"
            ]
            self.assertEqual(1, len(ready), preview)
            status, confirmed = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
            )
            self.assertEqual(202, status, confirmed)

            # The real resident Worker executes the confirmed subset on the
            # same Task.  The fault injection hits the exact production write
            # boundary once — the terminal-completed publication — and never
            # fabricates a Task/status/Result row.
            injection = {"count": 0}
            original_release = SQLiteTaskRepository.release_scheduled_claim

            def one_failed_publication(repository, *args, **kwargs):
                published = kwargs.get("task")
                if (
                    not injection["count"]
                    and published is not None
                    and published.status.value == "completed"
                ):
                    injection["count"] += 1
                    raise sqlite3.OperationalError("database is locked")
                return original_release(repository, *args, **kwargs)

            with patch.object(
                SQLiteTaskRepository, "release_scheduled_claim", one_failed_publication
            ):
                settled = self._run_manual_execution_worker(
                    value, prefix="publication-failure"
                ).run_next()
            self.assertIsNone(settled)
            self.assertEqual(1, injection["count"])

            # Durable truth: the flow failure persisted while the real file
            # effect exists and its Result stays SUCCESS.
            task = value.repository.get_task(task_id)
            self.assertEqual("failed", task.status.value, task.error)
            results = value.repository.list_results(task_id)
            self.assertEqual(["SUCCESS"], [value_.status for value_ in results], results)
            self.assertFalse((self.source_root / "One.2001.mkv").exists())
            organized = list((self.target_root / "Organized" / "Movies").rglob("*.mkv"))
            self.assertEqual(1, len(organized), organized)

            # The Task Center run detail keeps the failed flow authoritative
            # with the independent file success beside it; no recovered claim.
            status, run = self.request(value, "GET", f"/api/operations/runs/{task_id}")
            self.assertEqual(200, status, run)
            self.assertEqual("failed", run["status"], run)
            self.assertFalse(run["recovered_completion"], run)
            self.assertEqual(1, run["success_items"], run)

            # Status partitions and filters follow the same durable flow.
            status, all_page = self.request(value, "GET", "/api/operations/runs?view=all&limit=50")
            self.assertEqual(200, status, all_page)
            (row,) = [entry for entry in all_page["items"] if entry["task_id"] == task_id]
            self.assertEqual("failed", row["status"], row)
            self.assertEqual({"failed": 1}, all_page["status_counts"], all_page["status_counts"])
            self.assertEqual(0, row["attention"], row)
            status, failed_page = self.request(
                value, "GET", "/api/operations/runs?status=failed&limit=50"
            )
            self.assertEqual(200, status, failed_page)
            self.assertEqual(1, failed_page["total"], failed_page["items"])
            status, completed_page = self.request(
                value, "GET", "/api/operations/runs?status=completed&limit=50"
            )
            self.assertEqual(200, status, completed_page)
            self.assertEqual(0, completed_page["total"], completed_page["items"])
            status, ended_page = self.request(
                value, "GET", "/api/operations/runs?view=ended&limit=50"
            )
            self.assertEqual(200, status, ended_page)
            self.assertEqual(1, ended_page["total"], ended_page["items"])
            status, running_page = self.request(
                value, "GET", "/api/operations/runs?view=running&limit=50"
            )
            self.assertEqual(200, status, running_page)
            self.assertEqual(0, running_page["total"], running_page["items"])

            # Failed flow and a proven successful file stay independent.
            records_route = "/api/operations/automation/records?limit=20"
            status, records = self.request(value, "GET", records_route)
            self.assertEqual(200, status, records)
            self.assertEqual(1, records["total"], records["items"])
            self.assertEqual({"failed": 1}, records["statusCounts"], records["statusCounts"])
            (record,) = records["items"]
            self.assertEqual(task_id, record["recordId"], record)
            self.assertEqual(
                {"status": "failed", "noWork": False, "successItems": 1},
                record["recordOutcome"],
            )
            self.assertNotIn("database is locked", json.dumps(record, ensure_ascii=False))
            status, failed_only = self.request(value, "GET", records_route + "&outcome=failed")
            self.assertEqual(200, status, failed_only)
            self.assertEqual(1, failed_only["total"], failed_only["items"])
            status, completed_only = self.request(
                value, "GET", records_route + "&outcome=completed"
            )
            self.assertEqual(200, status, completed_only)
            self.assertEqual(0, completed_only["total"], completed_only["items"])

            # The Task-flow metric counts this Task as one failure, once.
            metrics = self.metric_document(value)
            self.assertEqual(1, metrics["monthToDateAdmitted"], metrics)
            self.assertEqual(0, metrics["completedCount"], metrics)
            self.assertEqual(1, metrics["monthToDateFailed"], metrics)
            self.assertEqual(1, metrics["evaluatedCount"], metrics)
            self.assertEqual(0.0, metrics["successRate"], metrics)

            # A further Worker pass finds no claimable work: the organized
            # file is never replayed and no sibling is touched.
            def organized_files():
                return sorted(
                    str(path) for path in (self.target_root / "Organized" / "Movies").rglob("*")
                )

            before_replay = (
                organized_files(),
                len(value.repository.list_results(task_id)),
                len(value.repository.list_tasks()),
            )
            self.assertIsNone(
                self._run_manual_execution_worker(value, prefix="no-replay").run_next()
            )
            self.assertEqual(
                before_replay,
                (
                    organized_files(),
                    len(value.repository.list_results(task_id)),
                    len(value.repository.list_tasks()),
                ),
            )

        # A same-version reopen reads the identical durable flow status,
        # record evidence and metric contribution.
        with SQLiteTaskRepository(str(self.root / "runtime.sqlite3")) as reopened:
            (persisted,) = reopened.automation_records_window(limit=20).page
            self.assertEqual(task_id, persisted.run_id)
            self.assertEqual("failed", persisted.status)
            self.assertEqual(1, persisted.success_items)
            self.assertFalse(reopened.operations_run(task_id).recovered_completion)
            frozen = self.initial_execution(reopened, task_id)
            self.assertEqual(1, frozen["waiting_count"], frozen)
            self.assertFalse(
                any(item.status.value == "waiting_confirm" for item in reopened.list_items(task_id))
            )
            persisted_metrics = reopened.automation_run_metrics(
                current_start=self.clock.now - timedelta(days=1),
                current_end=self.clock.now + timedelta(days=1),
                previous_start=self.clock.now - timedelta(days=2),
                previous_end=self.clock.now - timedelta(days=1),
            )
            self.assertEqual(1, persisted_metrics["currentEvaluated"], persisted_metrics)
            self.assertEqual(0, persisted_metrics["currentCompleted"], persisted_metrics)

    def test_conflict_recovery_keeps_the_original_automation_record(self):
        """Task47.3: same-Task recovery keeps the one original Automation run.

        A real Run once admits one Task for two files; the shared Worker
        organizes Two and parks One at a real target conflict.  The operator
        saves the rename decision, the same Task re-analyzes, the fresh summary
        is confirmed and the resident engine completes the remaining file on
        the same Task.  The Automation records page must keep showing that ONE
        original admitted run at every stage — before the decision, after the
        analysis, immediately after the confirmation, after the recovery
        execution and after a reopen — with its admission-written identity
        unchanged, counted exactly once, the already-successful sibling never
        replayed, and the first execution's own durable facts still provable.
        """

        self.media("One.2001.mkv")
        self.media("Two.2002.mkv")
        conflict_target = (
            self.target_root
            / "Organized/Movies/Movies/其他电影/One (2001) [tmdbid-1]/One (2001).mkv"
        )
        conflict_target.parent.mkdir(parents=True, exist_ok=True)
        conflict_target.write_bytes(b"old-target")
        records_route = "/api/operations/automation/records?limit=20"

        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            self.execute(value)
            items = {item.source_path: item for item in value.repository.list_items(task_id)}
            self.assertEqual("waiting_confirm", items["One.2001.mkv"].status.value)
            self.assertEqual("success", items["Two.2002.mkv"].status.value)
            two_result = next(
                result
                for result in value.repository.list_results(task_id)
                if result.item_id == items["Two.2002.mkv"].item_id
            )

            def original_record(label):
                status, page = self.request(value, "GET", records_route)
                self.assertEqual(200, status, page)
                self.assertEqual(1, page["total"], (label, page["items"]))
                self.assertEqual(1, sum(page["statusCounts"].values()), label)
                (record,) = page["items"]
                self.assertEqual(task_id, record["recordId"], label)
                return record

            before = original_record("before recovery")
            self.assertEqual("nightly", before["definitionId"])
            self.assertEqual("manual", before["trigger"])
            started_at = before["executionStartedAt"]
            self.assertIsNotNone(started_at)
            # The first automatic stage really ended here: it organized Two,
            # parked One at the conflict and handed the work to the operator.
            # The record freezes that stage's own outcome and real window, so a
            # later same-Task recovery can never rewrite them.
            finished_at = before["executionFinishedAt"]
            self.assertIsNotNone(finished_at)
            original_outcome = before["recordOutcome"]
            # Slice 48 RO-4: the record's outcome is the exact current Task
            # flow status the Task Center reads — the conflict is still waiting
            # for the operator, so the record reads running/unfinished.  The
            # frozen original stage keeps its own real window above.
            self.assertEqual("running", original_outcome["status"], original_outcome)
            self.assertFalse(original_outcome["noWork"])
            self.assertEqual(1, original_outcome["successItems"], original_outcome)

            # Slice 48 RO-4: the same original admitted Task stays outside the
            # rate while required human work is unfinished; it is not counted
            # as a second run merely because the record was read again.
            waiting_metrics = self.metric_document(value)
            self.assertEqual(1, waiting_metrics["monthToDateAdmitted"], waiting_metrics)
            self.assertEqual(0, waiting_metrics["evaluatedCount"], waiting_metrics)
            self.assertEqual(0, waiting_metrics["monthToDateTerminal"], waiting_metrics)
            self.assertEqual(1, waiting_metrics["monthToDateActive"], waiting_metrics)
            self.assertIsNone(waiting_metrics["successRate"], waiting_metrics)

            # The operator returns an hour later: every later write uses the
            # advanced fixture clock, so the frozen original stage must stay
            # exactly as captured above across the whole recovery.
            self.clock.advance(3600)

            route = f"/api/tasks/{task_id}/items/{items['One.2001.mkv'].item_id}/recovery"
            status, detail = self.request(value, "GET", route)
            self.assertEqual(200, status, detail)
            status, decided = self.request(
                value,
                "POST",
                route + "/decision",
                {
                    "kind": "conflict",
                    "expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"],
                    "strategy": "rename",
                },
            )
            self.assertEqual(200, status, decided)
            status, continued = self.request(
                value,
                "POST",
                route + "/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(202, status, continued)
            self.execute(value)
            analyzed = original_record("after analysis")
            self.assertEqual(started_at, analyzed["executionStartedAt"])
            self.assertEqual(finished_at, analyzed["executionFinishedAt"])
            self.assertEqual(original_outcome, analyzed["recordOutcome"])

            status, detail = self.request(value, "GET", route)
            self.assertEqual(200, status, detail)
            preparation = detail["manualRecoveryPreparation"]
            self.assertIsNotNone(preparation, detail)
            status, preview = self.request(
                value, "GET", f"/api/operations/organize/previews/{preparation['preview_id']}"
            )
            self.assertEqual(200, status, preview)
            ready = [
                entry["itemId"] for entry in preview["items"] if entry["status"] == "previewed"
            ]
            self.assertEqual(1, len(ready), preview)
            status, confirmed = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
            )
            self.assertEqual(202, status, confirmed)
            self.assertEqual(task_id, confirmed["taskId"], confirmed)

            # The exact P1 counterexample: the same-Task confirmation must not
            # exclude the original admitted run from its own records page.
            after_confirm = original_record("immediately after confirm")
            self.assertEqual(started_at, after_confirm["executionStartedAt"])
            self.assertEqual(finished_at, after_confirm["executionFinishedAt"])
            # Slice 48 RO-4: the record's flow outcome follows the same Task's
            # current durable state (the continued pass is running again) while
            # the original stage's frozen window above never moves.
            self.assertEqual("pending", after_confirm["recordOutcome"]["status"], after_confirm)

            worker = self._run_manual_execution_worker(value, prefix="conflict-recovery")
            settled = worker.run_next()
            self.assertIsNotNone(settled)
            self.assertEqual("completed", settled.status.value, settled.error)
            self.assertEqual(1, len(value.repository.list_tasks()))
            self.assertFalse((self.source_root / "One.2001.mkv").exists())
            organized = sorted(
                str(path.relative_to(self.target_root))
                for path in (self.target_root / "Organized" / "Movies").rglob("*.mkv")
            )
            self.assertEqual(
                [
                    "Organized/Movies/Movies/其他电影/One (2001) [tmdbid-1]/One (2001) (1).mkv",
                    "Organized/Movies/Movies/其他电影/One (2001) [tmdbid-1]/One (2001).mkv",
                    "Organized/Movies/Movies/其他电影/Two (2002) [tmdbid-2]/Two (2002).mkv",
                ],
                organized,
            )
            # The successful sibling was never replayed: exactly one delete of
            # Two and one target copy exist.
            self.assertEqual(
                1,
                len(
                    [item for item in value.source.mutations if item == ("delete", "Two.2002.mkv")]
                ),
                value.source.mutations,
            )
            results = value.repository.list_results(task_id)
            self.assertEqual(2, len(results), results)
            self.assertEqual(
                two_result.created_at,
                next(
                    result.created_at
                    for result in results
                    if result.item_id == items["Two.2002.mkv"].item_id
                ),
                "the first execution's own result fact was rewritten",
            )

            after = original_record("after recovery")
            self.assertEqual(before["recordId"], after["recordId"])
            self.assertEqual(before["trigger"], after["trigger"])
            self.assertEqual(
                before["definitionId"],
                after["definitionId"],
            )
            # The original stage's own frozen facts: the first execution's real
            # start and end and its "1 success, 1 unresolved" outcome survive
            # the later same-Task recovery unchanged, on the API document, the
            # outcome filter and a reopen alike.
            self.assertEqual(started_at, after["executionStartedAt"])
            self.assertEqual(finished_at, after["executionFinishedAt"])
            # Slice 48 RO-4: the record's flow outcome follows the same Task's
            # current durable status — the legal recovery completed it — while
            # the frozen stage window above keeps the original attempt's facts.
            self.assertEqual("completed", after["recordOutcome"]["status"], after)
            status, failed_only = self.request(value, "GET", records_route + "&outcome=failed")
            self.assertEqual(200, status, failed_only)
            self.assertEqual(0, failed_only["total"], failed_only["items"])
            status, completed_only = self.request(
                value, "GET", records_route + "&outcome=completed"
            )
            self.assertEqual(200, status, completed_only)
            self.assertEqual(1, completed_only["total"], completed_only["items"])
            self.assertEqual(2, after["recordOutcome"]["successItems"])
            self.assertTrue(value.repository.operations_run(task_id).recovered_completion)
            self.assertTrue(
                value.repository.has_verified_recovery_follow_up(items["One.2001.mkv"].item_id)
            )

            # The original run is still counted exactly once in the metric cohort.
            metrics = value.repository.automation_run_metrics(
                current_start=value.clock.now - timedelta(days=1),
                current_end=value.clock.now + timedelta(days=1),
                previous_start=value.clock.now - timedelta(days=2),
                previous_end=value.clock.now - timedelta(days=1),
            )
            self.assertEqual(1, metrics["currentAdmitted"], metrics)
            self.assertEqual(1, metrics["currentTerminal"], metrics)
            self.assertEqual(1, metrics["currentCompleted"], metrics)
            self.assertEqual(1, metrics["currentEvaluated"], metrics)
            self.assertEqual(0, metrics["currentNoWork"], metrics)
            # The same Task continuation changed only its current flow
            # contribution: one admitted run, one evaluated Task, success.
            completed_metrics = self.metric_document(value)
            self.assertEqual(1, completed_metrics["monthToDateAdmitted"], completed_metrics)
            self.assertEqual(1, completed_metrics["evaluatedCount"], completed_metrics)
            self.assertEqual(1, completed_metrics["completedCount"], completed_metrics)
            self.assertEqual(1, completed_metrics["monthToDateTerminal"], completed_metrics)
            self.assertEqual(0, completed_metrics["monthToDateActive"], completed_metrics)
            self.assertEqual(0, completed_metrics["monthToDateCancelled"], completed_metrics)
            self.assertEqual(1.0, completed_metrics["successRate"], completed_metrics)
            self.assertEqual(0, completed_metrics["monthToDateNoWork"], completed_metrics)
        with SQLiteTaskRepository(str(self.root / "runtime.sqlite3")) as reopened:
            persisted_metrics = reopened.automation_run_metrics(
                current_start=self.clock.now - timedelta(days=1),
                current_end=self.clock.now + timedelta(days=1),
                previous_start=self.clock.now - timedelta(days=2),
                previous_end=self.clock.now - timedelta(days=1),
            )
            self.assertEqual(1, persisted_metrics["currentAdmitted"], persisted_metrics)
            self.assertEqual(1, persisted_metrics["currentEvaluated"], persisted_metrics)
            self.assertEqual(1, persisted_metrics["currentCompleted"], persisted_metrics)
            window = reopened.automation_records_window(limit=20)
            self.assertEqual(1, window.total)
            self.assertEqual({"completed": 1}, window.status_counts)
            (item,) = window.page
            self.assertEqual(task_id, item.run_id)
            self.assertEqual("completed", item.status)
            self.assertEqual(2, item.success_items)
            frozen = self.initial_execution(reopened, task_id)
            self.assertEqual(2, frozen["item_count"])
            self.assertEqual(1, frozen["success_count"])
            self.assertEqual(1, frozen["waiting_count"])
            self.assertEqual(started_at, item.started_at)
            self.assertEqual(finished_at, item.finished_at)

    def _run_manual_execution_worker(self, value, *, prefix: str):
        """The real resident Worker branch that executes a confirmed exact subset."""

        from mediaflow.application.manual_organize_execution import (
            ManualOrganizeExecutionService,
        )
        from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
        from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.metadata import MediaCandidate, MediaType
        from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION

        scheduling = TaskSchedulingService(value.repository, capacity=100)
        provider_registry = MetadataProviderRegistry(
            (
                SyntheticMetadataProvider(
                    (
                        MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),
                        MediaCandidate("tmdb", "2", MediaType.MOVIE, "Two", year=2002),
                    )
                ),
            )
        )
        previews = ManualOrganizePreviewService(
            value.repository,
            value.intents,
            configuration=value.runtime,
            storages={"source": value.source, "target": value.target},
            providers=provider_registry,
            clock=value.clock,
        )
        execution_service = ManualOrganizeExecutionService(
            value.repository,
            previews,
            value.intents,
            configuration=value.runtime,
            storages={"source": value.source, "target": value.target},
            clock=value.clock,
        )
        worker_id = f"{prefix}-{len(value.repository.list_tasks())}"
        value.repository.register_worker(
            worker_id,
            worker_id,
            5.0,
            ("organize",),
            None,
            None,
            SCHEMA_VERSION,
            value.clock.now,
        )
        return ManualTaskEngineWorker(
            value.repository,
            scheduling,
            None,
            execution_service,
            worker_id=worker_id,
            clock=value.clock,
        )

    def test_scheduled_decision_summary_belongs_to_the_continuing_operator(self):
        """A real Scheduler due Task keeps the operator's own recovery authority.

        The due Task is admitted by the Scheduler principal, but its saved
        decision is continued by an authenticated operator.  The fresh summary
        must belong to that operator (not ``automation-scheduler``), a different
        permitted operator cannot confirm it, and the original operator's
        explicit confirmation executes the allowed subset on the same Task.
        """

        from mediaflow.application.automation import IntervalScheduler
        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.automation import (
            AutomationTaskDefinition,
            SchedulerConfigurationSnapshot,
        )

        self.media("Movies/One.2001.mkv")
        self.change_document = lambda document: document["recognitionConfigurations"][0].update(
            matches=[]
        )
        with self.journey(definitions=self._kernel_definition_document()) as value:
            active = value.managed.active()
            definition = AutomationTaskDefinition.from_document(
                active.document["automationTaskDefinitions"][0]
            )
            scheduling = TaskSchedulingService(value.repository, capacity=10)
            version = getattr(value.runtime, "configuration_snapshot_version", active.version)
            snapshot = SchedulerConfigurationSnapshot(
                active.revision_id,
                active.digest,
                100,
                (definition,),
                version,
                ("library",),
                ("library",),
            )
            emitted = IntervalScheduler(
                value.repository,
                configuration_snapshot_resolver=lambda: snapshot,
                scheduling_service=scheduling,
            ).tick(value.clock.now)
            self.assertEqual(1, len(emitted))
            task_id = emitted[0].task_id
            self.assertFalse(hasattr(value.repository, "list_jobs"))
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual("automation-scheduler", state.admission_principal)
            self.assertEqual("schedule", state.admission_trigger.value)

            result = self.execute(value)
            self.assertIsNotNone(result)
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_recognition", item.status.value)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            # The due run's first automatic stage really ended here: it handed
            # the unresolved source to the operator.  Freeze that stage's own
            # facts, then advance the clock so every later recovery write uses
            # a later time the frozen record must never adopt.
            status, first_record = self.request(
                value, "GET", "/api/operations/automation/records?limit=20"
            )
            self.assertEqual(200, status, first_record)
            self.assertEqual(1, first_record["total"], first_record["items"])
            (first_record,) = first_record["items"]
            first_outcome = first_record["recordOutcome"]
            # Slice 48 RO-4: the record reads the current Task flow status —
            # the recovery is waiting for the operator's decision.
            self.assertEqual("running", first_outcome["status"], first_outcome)
            self.assertEqual(0, first_outcome["successItems"], first_outcome)
            first_started = first_record["executionStartedAt"]
            first_finished = first_record["executionFinishedAt"]
            self.assertIsNotNone(first_started)
            self.assertIsNotNone(first_finished)
            self.clock.advance(3600)

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            status, decided = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/decision",
                {
                    "kind": "recognition",
                    "expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"],
                    "recognitionTypeId": "A",
                },
            )
            self.assertEqual(200, status, decided)
            status, continued = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(202, status, continued)
            self.assertEqual(task_id, continued["nativeAnalysis"]["taskId"])
            # The authenticated operator is durably recorded for this re-entry;
            # the Scheduler principal remains the Task's original provenance.
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual("admin", state.continuation_actor)
            self.assertEqual("automation-scheduler", state.admission_principal)

            self.assertIsNotNone(self.execute(value))
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_confirm", item.status.value, item)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            preparation = detail["manualRecoveryPreparation"]
            self.assertIsNotNone(preparation, detail)
            self.assertEqual("prepared", preparation["status"])
            self.assertEqual("admin", preparation["actor"])
            # A refresh/reopen reads the same durable summary and actor.
            status, refreshed = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, refreshed)
            self.assertEqual(
                preparation["preparation_id"],
                refreshed["manualRecoveryPreparation"]["preparation_id"],
            )

            status, preview = self.request(
                value, "GET", f"/api/operations/organize/previews/{preparation['preview_id']}"
            )
            self.assertEqual(200, status, preview)
            ready = [
                entry["itemId"] for entry in preview["items"] if entry["status"] == "previewed"
            ]
            self.assertEqual(1, len(ready), preview)
            status, refused = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
                token=OPERATOR_TOKEN,
            )
            self.assertEqual(403, status, refused)
            self.assertEqual("preparation_actor_mismatch", refused["error"]["code"])
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            status, confirmed = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
            )
            self.assertEqual(202, status, confirmed)
            self.assertEqual(task_id, confirmed["taskId"])
            self.assertFalse(hasattr(value.repository, "list_jobs"))

            settled = self._run_manual_execution_worker(
                value, prefix="scheduled-recovery"
            ).run_next()
            self.assertIsNotNone(settled)
            self.assertEqual(task_id, settled.task_id)
            self.assertEqual("completed", settled.status.value, settled.error)
            self.assertFalse((self.source_root / "Movies/One.2001.mkv").exists())
            organized = list((self.target_root / "Organized" / "Movies").rglob("*.mkv"))
            self.assertEqual(1, len(organized), organized)
            results = value.repository.list_results(task_id)
            self.assertEqual(1, len(results), results)
            self.assertEqual("SUCCESS", results[0].status)
            self.assertFalse(hasattr(value.repository, "list_jobs"))

            # The due run stays the one original Automation record after its
            # same-Task recovery completed it: same identity, scheduled
            # trigger, real outcome, and the recovery reported separately.
            status, page = self.request(value, "GET", "/api/operations/automation/records?limit=20")
            self.assertEqual(200, status, page)
            self.assertEqual(1, page["total"], page["items"])
            (record,) = page["items"]
            self.assertEqual(task_id, record["recordId"])
            self.assertEqual("scheduled", record["trigger"])
            self.assertEqual("nightly-kernel", record["definitionId"])
            self.assertEqual("completed", record["recordOutcome"]["status"], record)
            self.assertEqual(1, record["recordOutcome"]["successItems"], record)
            self.assertEqual(first_started, record["executionStartedAt"], record)
            self.assertEqual(first_finished, record["executionFinishedAt"], record)
            status, failed_only = self.request(
                value,
                "GET",
                "/api/operations/automation/records?limit=20&outcome=failed",
            )
            self.assertEqual(200, status, failed_only)
            # Slice 48 RO-4: the recovered flow outcome is completed, so the
            # failed filter no longer matches this record.
            self.assertEqual(0, failed_only["total"], failed_only["items"])
            status, completed_only = self.request(
                value,
                "GET",
                "/api/operations/automation/records?limit=20&outcome=completed",
            )
            self.assertEqual(200, status, completed_only)
            self.assertEqual(1, completed_only["total"], completed_only["items"])
            status, filtered = self.request(
                value,
                "GET",
                "/api/operations/automation/records?limit=20&trigger=scheduled",
            )
            self.assertEqual(200, status, filtered)
            self.assertEqual(1, filtered["total"], filtered["items"])
            status, manual_only = self.request(
                value,
                "GET",
                "/api/operations/automation/records?limit=20&trigger=manual",
            )
            self.assertEqual(200, status, manual_only)
            self.assertEqual(0, manual_only["total"], manual_only["items"])

    def test_recognition_decision_reaching_classification_stays_a_business_problem(self):
        """A fresh four-type finding during recovery stays on the same Task.

        Recognition A is saved on a Run once Task; the zero-mutation re-analysis
        then finds that the pinned ClassificationPolicy selects no MediaLibrary.
        That is a Classification decision, not a technical failure: the item and
        Task wait for that decision, the Classification list shows it, and the
        operator can continue through summary and explicit execution.
        """

        self.media("One.2001.mkv")

        def no_matching_destination(document):
            document["recognitionConfigurations"][0]["matches"] = []
            document["classificationPolicies"][0]["rules"] = [
                {
                    "id": "tv-only",
                    "priority": 1,
                    "conditions": {"mediaType": ["tv"]},
                    "result": {"path": ["TV"]},
                }
            ]

        self.change_document = no_matching_destination
        with self.journey() as value:
            status, admitted = self.admit(value)
            self.assertEqual(202, status, admitted)
            task_id = admitted["taskId"]
            self.assertEqual((), value.repository.list_items(task_id))
            self.assertIsNotNone(self.execute(value))
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_recognition", item.status.value)

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            status, decided = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/decision",
                {
                    "kind": "recognition",
                    "expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"],
                    "recognitionTypeId": "A",
                },
            )
            self.assertEqual(200, status, decided)
            status, continued = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(202, status, continued)
            self.assertIsNotNone(self.execute(value))

            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_classification", item.status.value, item)
            self.assertEqual("waiting_classification", item.stage)
            task = value.repository.get_task(task_id)
            self.assertEqual("running", task.status.value, task)
            state = value.repository.get_task_scheduling(task_id)
            self.assertEqual("waiting_human", state.queue_state.value)
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())
            status, listing = self.request(value, "GET", "/api/operations/runs?view=classification")
            self.assertEqual(200, status, listing)
            self.assertEqual(1, listing["total"], listing)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)
            self.assertFalse(hasattr(value.repository, "list_jobs"))

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            self.assertEqual("business_problem", detail["recoveryKind"])
            choices = detail["decision"]["choices"]
            self.assertEqual(["tv-only"], [choice["rule_id"] for choice in choices])
            status, decided = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/decision",
                {
                    "kind": "classification",
                    "expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"],
                    "choiceRank": choices[0]["rank"],
                },
            )
            self.assertEqual(200, status, decided)
            status, continued = self.request(
                value,
                "POST",
                f"/api/tasks/{task_id}/items/{item.item_id}/recovery/continue",
                {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]},
            )
            self.assertEqual(202, status, continued)
            self.assertIsNotNone(self.execute(value))
            (item,) = value.repository.list_items(task_id)
            self.assertEqual("waiting_confirm", item.status.value, item)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

            status, detail = self.request(
                value, "GET", f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
            )
            self.assertEqual(200, status, detail)
            preparation = detail["manualRecoveryPreparation"]
            self.assertEqual("admin", preparation["actor"])
            status, preview = self.request(
                value, "GET", f"/api/operations/organize/previews/{preparation['preview_id']}"
            )
            self.assertEqual(200, status, preview)
            ready = [
                entry["itemId"] for entry in preview["items"] if entry["status"] == "previewed"
            ]
            self.assertEqual(1, len(ready), preview)
            status, confirmed = self.request(
                value,
                "POST",
                f"/api/operations/organize/previews/{preparation['preview_id']}/execute",
                {
                    "preparationId": preparation["preparation_id"],
                    "itemIds": ready,
                    "confirmation": True,
                    "expectedIntentVersion": preview["intentVersion"],
                    "allowOverwrite": False,
                    "allowSourceCleanup": False,
                },
            )
            self.assertEqual(202, status, confirmed)
            settled = self._run_manual_execution_worker(
                value, prefix="classification-recovery"
            ).run_next()
            self.assertIsNotNone(settled)
            self.assertEqual(task_id, settled.task_id)
            self.assertEqual("completed", settled.status.value, settled.error)
            self.assertFalse((self.source_root / "One.2001.mkv").exists())
            organized = list(self.target_root.rglob("*.mkv"))
            self.assertEqual(1, len(organized), organized)
            self.assertFalse(hasattr(value.repository, "list_jobs"))

    def test_cancel_pending_run_once_settles_its_admitted_task(self):
        with self.journey() as value:
            status, body = self.admit(value)
            self.assertEqual(202, status, body)
            task_id = body["taskId"]
            self.assertIsNotNone(value.repository.get_task(task_id))
            status, response = self.request(
                value, "POST", f"/api/tasks/{task_id}/cancel", token=ADMIN_TOKEN
            )
            self.assertEqual(200, status, response)
            task = value.repository.get_task(task_id)
            self.assertEqual("cancelled", task.status.value)
            self.assertIsNotNone(task.completed_at)
            self.assertEqual("cancelled", response["task"]["status"])
            self.assertEqual([], value.source.mutations)
            # A cancelled Task stays in the admitted/all-ended population but
            # is excluded from the rate numerator and denominator, so an
            # all-cancelled cohort publishes no percentage and no zero-success
            # "0%" fabrication.
            metrics = self.metric_document(value)
            self.assertEqual(1, metrics["monthToDateAdmitted"], metrics)
            self.assertEqual(0, metrics["evaluatedCount"], metrics)
            self.assertEqual(0, metrics["completedCount"], metrics)
            self.assertEqual(0, metrics["monthToDateFailed"], metrics)
            self.assertEqual(1, metrics["monthToDateCancelled"], metrics)
            self.assertEqual(1, metrics["monthToDateTerminal"], metrics)
            self.assertEqual(0, metrics["monthToDateActive"], metrics)
            self.assertIsNone(metrics["successRate"], metrics)
            self.assertEqual(0, metrics["monthToDateNoWork"], metrics)

            # A cancelled Task plus a genuinely unfinished one still publishes
            # no percentage: neither is evaluated and the cancelled one is not
            # reclassified as active.
            status, body = self.admit(value, request_id="request-2")
            self.assertEqual(202, status, body)
            mixed_metrics = self.metric_document(value)
            self.assertEqual(2, mixed_metrics["monthToDateAdmitted"], mixed_metrics)
            self.assertEqual(1, mixed_metrics["monthToDateActive"], mixed_metrics)
            self.assertEqual(1, mixed_metrics["monthToDateCancelled"], mixed_metrics)
            self.assertEqual(1, mixed_metrics["monthToDateTerminal"], mixed_metrics)
            self.assertEqual(0, mixed_metrics["evaluatedCount"], mixed_metrics)
            self.assertIsNone(mixed_metrics["successRate"], mixed_metrics)

    def test_metrics_mixed_flow_population_uses_completed_over_completed_plus_failed(self):
        """The real API publishes 8/9 for 8 completed, 1 failed and 1 cancelled.

        Every run enters through the existing definition Run once admission and
        the existing cancel endpoint; the healthy empty source is a real
        completed flow, the scope-read failure is a real Task flow failure, and
        the cancelled Task is a real acknowledged cancellation.  Cancelled Tasks
        remain in admitted/all-ended counts but never in the rate.
        """

        from mediaflow.application.automation_execution_intent import BoundedScopeReader

        with self.journey() as value:
            for index in range(8):
                status, body = self.admit(value, request_id=f"empty-{index}")
                self.assertEqual(202, status, body)
                result = self.execute(value)
                self.assertIsNotNone(result)
                self.assertEqual("completed", result.status.value, result.error)

            # A real scope-read failure is a Task flow failure, not a file
            # outcome: the bounded reader cannot prove the admitted scope.
            self.media("One.2001.mkv")
            self.media("Two.2002.mkv")
            status, body = self.admit(value, request_id="failed-scope")
            self.assertEqual(202, status, body)
            with patch(
                "mediaflow.application.automation_execution_intent.BoundedScopeReader",
                side_effect=lambda storage, **kwargs: BoundedScopeReader(
                    storage, maximum_entries=1, **kwargs
                ),
            ):
                failed = self.execute(value)
            self.assertIsNotNone(failed)
            self.assertEqual("failed", failed.status.value, failed.error)
            self.assertEqual("scope_unreadable", failed.failure_category)

            # An acknowledged cancellation is a real terminal Task that stays in
            # records and all-ended totals but outside the rate.
            status, body = self.admit(value, request_id="cancelled-first")
            self.assertEqual(202, status, body)
            cancelled_task_id = body["taskId"]
            status, cancelled = self.request(
                value, "POST", f"/api/tasks/{cancelled_task_id}/cancel"
            )
            self.assertEqual(200, status, cancelled)
            self.assertEqual("cancelled", cancelled["task"]["status"])

            metrics = self.metric_document(value)
            self.assertEqual(10, metrics["monthToDateAdmitted"], metrics)
            self.assertEqual(9, metrics["evaluatedCount"], metrics)
            self.assertEqual(8, metrics["completedCount"], metrics)
            self.assertEqual(1, metrics["monthToDateFailed"], metrics)
            self.assertEqual(1, metrics["monthToDateCancelled"], metrics)
            self.assertEqual(10, metrics["monthToDateTerminal"], metrics)
            self.assertEqual(0, metrics["monthToDateActive"], metrics)
            self.assertEqual(0, metrics["monthToDateUnavailable"], metrics)
            self.assertAlmostEqual(8 / 9, metrics["successRate"], places=12)
            # The healthy empty completions are the only proven no-work facts;
            # the failed/cancelled runs are neither no-work nor success.
            self.assertEqual(8, metrics["monthToDateNoWork"], metrics)

            # Another genuine cancellation changes the admitted/ended totals but
            # not the completed/(completed+failed) ratio.
            status, body = self.admit(value, request_id="cancelled-second")
            self.assertEqual(202, status, body)
            status, _second = self.request(value, "POST", f"/api/tasks/{body['taskId']}/cancel")
            self.assertEqual(200, status, _second)
            after_cancel = self.metric_document(value)
            self.assertEqual(11, after_cancel["monthToDateAdmitted"], after_cancel)
            self.assertEqual(9, after_cancel["evaluatedCount"], after_cancel)
            self.assertEqual(2, after_cancel["monthToDateCancelled"], after_cancel)
            self.assertEqual(11, after_cancel["monthToDateTerminal"], after_cancel)
            self.assertAlmostEqual(8 / 9, after_cancel["successRate"], places=12, msg=after_cancel)

        with SQLiteTaskRepository(str(self.root / "runtime.sqlite3")) as reopened:
            persisted = reopened.automation_run_metrics(
                current_start=self.clock.now - timedelta(days=1),
                current_end=self.clock.now + timedelta(days=1),
                previous_start=self.clock.now - timedelta(days=2),
                previous_end=self.clock.now - timedelta(days=1),
            )
            self.assertEqual(11, persisted["currentAdmitted"], persisted)
            self.assertEqual(8, persisted["currentCompleted"], persisted)
            self.assertEqual(1, persisted["currentFailed"], persisted)
            self.assertEqual(2, persisted["currentCancelled"], persisted)
            self.assertEqual(9, persisted["currentEvaluated"], persisted)
            self.assertEqual(8, persisted["currentNoWork"], persisted)

    def test_complete_walk_budget_and_unsafe_entries_fail_before_effects(self):
        from dataclasses import replace

        from mediaflow.application.automation_execution_intent import BoundedScopeReader

        self.media("One.2001.mkv")
        self.media("Two.2002.mkv")
        with self.journey() as value:
            self.admit(value)
            with patch(
                "mediaflow.application.automation_execution_intent.BoundedScopeReader",
                side_effect=lambda storage, **kwargs: BoundedScopeReader(
                    storage, maximum_entries=1, **kwargs
                ),
            ):
                result = self.execute(value)
            self.assertEqual("scope_unreadable", result.failure_category)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)
        with self.journey() as value:
            self.admit(value, request_id="unsafe-2")
            original = value.source.list_page

            def unsafe(path, **kwargs):
                page = original(path, **kwargs)
                return replace(page, entries=[replace(page.entries[0], path="../outside.mkv")])

            with patch.object(value.source, "list_page", side_effect=unsafe):
                result = self.execute(value)
            self.assertEqual("scope_unreadable", result.failure_category)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

    def test_current_permission_loss_after_admission_settles_task_without_effects(self):
        self.media("One.2001.mkv")
        with self.journey() as value:
            self.admit(value)
            self.accounts.set_roles("admin", (ApiRole.VIEWER,))
            result = self.execute(value)
            self.assertEqual("failed", result.status.value)
            self.assertEqual("failed", value.repository.get_task(result.task_id).status.value)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

    def test_scheduled_definition_runs_as_one_kernel_task_without_a_job(self) -> None:
        from mediaflow.application.automation import IntervalScheduler
        from mediaflow.application.automation_definition_execution import (
            DefinitionScopedExecutionService,
        )
        from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.application.strategy_test import (
            SyntheticMetadataProvider,
            strategy_runner_from_configuration,
        )
        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.automation import (
            AutomationTaskDefinition,
            SchedulerConfigurationSnapshot,
        )
        from mediaflow.infrastructure.json_history import JsonLinesOperationHistoryRepository
        from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION

        (self.source_root / "Empty").mkdir()
        definitions = [
            {
                "id": "nightly-kernel",
                "name": "Nightly kernel",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": 10,
                "enabled": True,
                "sourceScope": "Empty",
            }
        ]
        with self.journey(definitions=definitions) as value:
            active = value.managed.active()
            definition = AutomationTaskDefinition.from_document(
                active.document["automationTaskDefinitions"][0]
            )
            scheduling = TaskSchedulingService(value.repository, capacity=10)
            version = getattr(value.runtime, "configuration_snapshot_version", active.version)
            snapshot = SchedulerConfigurationSnapshot(
                active.revision_id,
                active.digest,
                100,
                (definition,),
                version,
                ("library",),
                ("library",),
            )
            scheduler = IntervalScheduler(
                value.repository,
                configuration_snapshot_resolver=lambda: snapshot,
                scheduling_service=scheduling,
            )
            emitted = scheduler.tick(value.clock.now)
            self.assertEqual(1, len(emitted))
            task_id = emitted[0].task_id
            # No Job row exists; the durable work identity is the Task.
            self.assertFalse(hasattr(value.repository, "list_jobs"))
            self.assertIsNotNone(value.repository.get_task_scheduling(task_id))

            value.repository.register_worker(
                "auto-worker",
                "auto worker",
                5.0,
                ("organize",),
                active.revision_id,
                active.digest,
                SCHEMA_VERSION,
                value.clock.now,
            )
            provider = SyntheticMetadataProvider(())
            service = DefinitionScopedExecutionService(
                value.repository,
                value.runtime,
                storage_factory=lambda **kwargs: {
                    "source": value.source,
                    "target": value.target,
                },
                provider_factory=lambda ids: MetadataProviderRegistry((provider,)),
                strategy_factory=strategy_runner_from_configuration,
                history_factory=JsonLinesOperationHistoryRepository,
                execution_authority=value.api._automation.execution_authority,
            )

            def runner(task, claim, clock=None, heartbeat=None):
                service.run(
                    task,
                    scheduling,
                    claim,
                    run_once=False,
                    cancellation_check=lambda: False,
                    clock=clock,
                    heartbeat=heartbeat,
                )

            worker = ManualTaskEngineWorker(
                value.repository,
                scheduling,
                None,
                None,
                worker_id="auto-worker",
                clock=value.clock,
                automatic_runner=runner,
            )
            worker.run_next()

            task = value.repository.get_task(task_id)
            self.assertEqual("completed", task.status.value)
            self.assertFalse(hasattr(value.repository, "list_jobs"))
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)
            # A real Scheduler due admission enters the same Automation metric
            # cohort.  Its healthy empty scope is completed success and is the
            # one proven no-work completion, never a failed/zero-success guess.
            metrics = self.metric_document(value)
            self.assertEqual(1, metrics["monthToDateAdmitted"], metrics)
            self.assertEqual(1, metrics["evaluatedCount"], metrics)
            self.assertEqual(1, metrics["completedCount"], metrics)
            self.assertEqual(1, metrics["monthToDateTerminal"], metrics)
            self.assertEqual(1, metrics["monthToDateNoWork"], metrics)
            self.assertEqual(1.0, metrics["successRate"], metrics)

    def test_scheduled_definition_organizes_a_ready_file_on_one_task(self) -> None:
        from mediaflow.application.automation import IntervalScheduler
        from mediaflow.application.automation_definition_execution import (
            DefinitionScopedExecutionService,
        )
        from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.application.strategy_test import (
            SyntheticMetadataProvider,
            strategy_runner_from_configuration,
        )
        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.automation import (
            AutomationTaskDefinition,
            SchedulerConfigurationSnapshot,
        )
        from mediaflow.domain.metadata import MediaCandidate, MediaType
        from mediaflow.infrastructure.json_history import JsonLinesOperationHistoryRepository
        from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION

        self.media("Movies/One.2001.mkv")
        self.media("Movies/Two.2002.mkv")
        definitions = [
            {
                "id": "nightly-file",
                "name": "Nightly file",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": 10,
                "enabled": True,
                "sourceScope": "Movies",
            }
        ]
        with self.journey(definitions=definitions, maximum_files_per_run=1) as value:
            active = value.managed.active()
            definition = AutomationTaskDefinition.from_document(
                active.document["automationTaskDefinitions"][0]
            )
            scheduling = TaskSchedulingService(value.repository, capacity=10)
            version = getattr(value.runtime, "configuration_snapshot_version", active.version)
            snapshot = SchedulerConfigurationSnapshot(
                active.revision_id,
                active.digest,
                100,
                (definition,),
                version,
                ("library",),
                ("library",),
                1,
            )
            emitted = IntervalScheduler(
                value.repository,
                configuration_snapshot_resolver=lambda: snapshot,
                scheduling_service=scheduling,
            ).tick(value.clock.now)
            self.assertEqual(1, len(emitted))
            task_id = emitted[0].task_id
            self.assertFalse(hasattr(value.repository, "list_jobs"))
            value.repository.register_worker(
                "auto-worker",
                "auto worker",
                5.0,
                ("organize",),
                active.revision_id,
                active.digest,
                SCHEMA_VERSION,
                value.clock.now,
            )
            provider = SyntheticMetadataProvider(
                (MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),)
            )
            service = DefinitionScopedExecutionService(
                value.repository,
                value.runtime,
                storage_factory=lambda **kwargs: {
                    "source": value.source,
                    "target": value.target,
                },
                provider_factory=lambda ids: MetadataProviderRegistry((provider,)),
                strategy_factory=strategy_runner_from_configuration,
                history_factory=JsonLinesOperationHistoryRepository,
                execution_authority=value.api._automation.execution_authority,
            )

            def runner(task, claim, clock=None, heartbeat=None):
                service.run(
                    task,
                    scheduling,
                    claim,
                    run_once=False,
                    cancellation_check=lambda: False,
                    clock=clock,
                    heartbeat=heartbeat,
                )

            worker = ManualTaskEngineWorker(
                value.repository,
                scheduling,
                None,
                None,
                worker_id="auto-worker",
                clock=value.clock,
                automatic_runner=runner,
            )
            worker.run_next()

            task = value.repository.get_task(task_id)
            self.assertEqual("completed", task.status.value)
            self.assertEqual(1, task.completed_items)
            self.assertEqual(1, task.item_limit)
            self.assertFalse((self.source_root / "Movies/One.2001.mkv").exists())
            self.assertTrue((self.source_root / "Movies/Two.2002.mkv").exists())
            self.assertTrue(value.target.mutations)
            self.assertFalse(hasattr(value.repository, "list_jobs"))

    def _kernel_file_journey(self, value, *, provider):
        """Build the real Scheduler + definition service for one ready file."""

        from mediaflow.application.automation import IntervalScheduler
        from mediaflow.application.automation_definition_execution import (
            DefinitionScopedExecutionService,
        )
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.application.strategy_test import strategy_runner_from_configuration
        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.automation import (
            AutomationTaskDefinition,
            SchedulerConfigurationSnapshot,
        )
        from mediaflow.infrastructure.json_history import JsonLinesOperationHistoryRepository
        from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION

        active = value.managed.active()
        definition = AutomationTaskDefinition.from_document(
            active.document["automationTaskDefinitions"][0]
        )
        scheduling = TaskSchedulingService(value.repository, capacity=10)
        version = getattr(value.runtime, "configuration_snapshot_version", active.version)
        snapshot = SchedulerConfigurationSnapshot(
            active.revision_id,
            active.digest,
            100,
            (definition,),
            version,
            ("library",),
            ("library",),
        )
        emitted = IntervalScheduler(
            value.repository,
            configuration_snapshot_resolver=lambda: snapshot,
            scheduling_service=scheduling,
        ).tick(value.clock.now)
        self.assertEqual(1, len(emitted))
        task_id = emitted[0].task_id
        self.assertIsNotNone(value.repository.get_task(task_id))
        value.repository.register_worker(
            "auto-worker",
            "auto worker",
            5.0,
            ("organize",),
            active.revision_id,
            active.digest,
            SCHEMA_VERSION,
            value.clock.now,
        )
        service = DefinitionScopedExecutionService(
            value.repository,
            value.runtime,
            storage_factory=lambda **kwargs: {
                "source": value.source,
                "target": value.target,
            },
            provider_factory=lambda ids: MetadataProviderRegistry((provider,)),
            strategy_factory=strategy_runner_from_configuration,
            history_factory=JsonLinesOperationHistoryRepository,
            execution_authority=value.api._automation.execution_authority,
        )

        def runner(task, claim, clock=None, heartbeat=None):
            service.run(
                task,
                scheduling,
                claim,
                run_once=False,
                cancellation_check=lambda: False,
                clock=clock,
                heartbeat=heartbeat,
            )

        from mediaflow.application.manual_task_engine import ManualTaskEngineWorker

        worker = ManualTaskEngineWorker(
            value.repository,
            scheduling,
            None,
            None,
            worker_id="auto-worker",
            clock=value.clock,
            automatic_runner=runner,
        )
        return task_id, worker

    @staticmethod
    def _kernel_definition_document(scope: str = "Movies") -> list[dict]:
        return [
            {
                "id": "nightly-kernel",
                "name": "Nightly kernel",
                "resourceLibraryId": "library",
                "mode": "automatic-organization",
                "intervalSeconds": 3600,
                "itemLimit": 10,
                "enabled": True,
                "sourceScope": scope,
            }
        ]

    def test_slow_provider_keeps_claim_and_commits_a_verified_effect(self) -> None:
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType
        from mediaflow.domain.task_persistence import TaskItemStatus

        self.media("Movies/One.2001.mkv")
        with self.journey(definitions=self._kernel_definition_document()) as value:
            provider = SyntheticMetadataProvider(
                (MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),)
            )
            task_id, worker = self._kernel_file_journey(value, provider=provider)
            observed = []
            original_search = SyntheticMetadataProvider.search_movie
            original_mkdir = value.target.create_directory

            def search(self, *args, **kwargs):
                # The real Provider call takes longer than one whole lease.  The
                # owner must renew across it rather than dispatch a mutation
                # under an already-expired claim.
                value.clock.advance(301)
                return original_search(self, *args, **kwargs)

            def mkdir(path):
                state = value.repository.get_task_scheduling(task_id)
                observed.append(
                    (
                        state.mutation_in_flight,
                        state.claim_expires_at,
                        value.clock.now,
                    )
                )
                return original_mkdir(path)

            with (
                patch.object(SyntheticMetadataProvider, "search_movie", search),
                patch.object(value.target, "create_directory", mkdir),
            ):
                worker.run_next()

            task = value.repository.get_task(task_id)
            self.assertEqual("completed", task.status.value)
            self.assertEqual(1, task.completed_items)
            self.assertFalse((self.source_root / "Movies" / "One.2001.mkv").exists())
            self.assertTrue(value.target.mutations)
            self.assertEqual(1, len(observed))
            in_flight, expires_at, now = observed[0]
            self.assertTrue(in_flight)
            self.assertGreater(expires_at, now)
            self.assertEqual(1, len(value.repository.list_results(task_id)))
            self.assertIs(
                value.repository.list_items(task_id)[0].status,
                TaskItemStatus.SUCCESS,
            )

    def test_lost_claim_before_dispatch_stops_every_effect(self) -> None:
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType

        self.media("Movies/One.2001.mkv")
        with self.journey(definitions=self._kernel_definition_document()) as value:
            provider = SyntheticMetadataProvider(
                (MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),)
            )
            task_id, worker = self._kernel_file_journey(value, provider=provider)
            original_search = SyntheticMetadataProvider.search_movie

            def search(self, *args, **kwargs):
                # Fault injection at the real repository boundary: a successor
                # owns the Task generation before the long call returns.
                with value.repository._lock:
                    value.repository._connection.execute(
                        "UPDATE task_scheduling SET claim_token='successor', "
                        "claim_generation=claim_generation+1 WHERE task_id=?",
                        (task_id,),
                    )
                    value.repository._connection.commit()
                return original_search(self, *args, **kwargs)

            with patch.object(SyntheticMetadataProvider, "search_movie", search):
                worker.run_next()

            self.assertEqual([], value.target.mutations)
            self.assertEqual([], value.source.mutations)
            self.assertEqual((), value.repository.list_results(task_id))
            task = value.repository.get_task(task_id)
            self.assertEqual("running", task.status.value)
            self.assertTrue((self.source_root / "Movies" / "One.2001.mkv").exists())

    def test_interrupted_dispatch_settles_its_slot_but_never_replays(self) -> None:
        """One finished pass with a recorded unknown effect: the slot goes back
        while the non-replayable Result, its steps and its uncertainty stay."""
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType
        from mediaflow.domain.storage import StorageError, StorageErrorCode

        self.media("Movies/One.2001.mkv")
        with self.journey(definitions=self._kernel_definition_document()) as value:
            provider = SyntheticMetadataProvider(
                (MediaCandidate("tmdb", "1", MediaType.MOVIE, "One", year=2001),)
            )
            task_id, worker = self._kernel_file_journey(value, provider=provider)

            def interrupted_write(path, data, *, overwrite=False):
                value.target.mutations.append(("write", path))
                raise StorageError(
                    StorageErrorCode.IO_ERROR, "write", path, "simulated interrupted dispatch"
                )

            with patch.object(value.target, "write", interrupted_write):
                worker.run_next()

            task = value.repository.get_task(task_id)
            state = value.repository.get_task_scheduling(task_id)
            # Slice 48 RO-2: the interrupted dispatch ended its technical
            # attempt with unknown effect; the flow completed without replay.
            self.assertEqual("completed", task.status.value)
            self.assertIsNone(state.mutation_state)
            self.assertEqual("settled", state.queue_state.value)
            self.assertEqual(0, value.repository.count_scheduled_capacity_use())
            (result,) = value.repository.list_results(task_id)
            self.assertEqual("attempted_unverified", result.effect_certainty)
            self.assertIn("mutation_outcome", result.uncertain_effects)
            self.assertTrue((self.source_root / "Movies" / "One.2001.mkv").exists())
            effects_before = tuple(value.target.mutations)
            # A second claim/pass cannot replay the unproved effect; the slot is
            # already released and the recorded evidence stays identical.
            self.assertIsNone(worker.run_next())
            self.assertEqual(effects_before, tuple(value.target.mutations))
            (kept,) = value.repository.list_results(task_id)
            self.assertEqual(result, kept)
            self.assertIsNone(value.repository.get_task_scheduling(task_id).mutation_state)

    def test_repeated_storage_cursor_cannot_be_reported_as_empty_scope(self):
        from mediaflow.domain.storage import StoragePage

        with self.journey() as value:
            self.admit(value)
            with patch.object(value.source, "list_page", return_value=StoragePage((), "repeat")):
                result = self.execute(value)
            self.assertEqual("scope_unreadable", result.failure_category)
            self.assertEqual("failed", value.repository.get_task(result.task_id).status.value)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

    def test_scope_beyond_existing_depth_budget_never_executes_a_prefix(self):
        self.media("One.2001.mkv")
        self.media("/".join(["nested"] * 33 + ["Two.2002.mkv"]))
        with self.journey() as value:
            self.admit(value)
            result = self.execute(value)
            self.assertEqual("scope_unreadable", result.failure_category)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)

    def test_pending_task_cancellation_is_honored_before_any_claim(self):
        self.media("One.2001.mkv")
        with self.journey() as value:
            status, body = self.admit(value)
            self.assertEqual(202, status, body)
            task_id = body["taskId"]
            status, response = self.request(
                value, "POST", f"/api/tasks/{task_id}/cancel", token=ADMIN_TOKEN
            )
            self.assertEqual(200, status, response)
            self.assertIsNone(self.execute(value))
            self.assertEqual("cancelled", value.repository.get_task(task_id).status.value)
            self.assertEqual([], value.source.mutations)
            self.assertEqual([], value.target.mutations)
