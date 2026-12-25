from __future__ import annotations

import io
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.infrastructure.configuration_snapshot import (
    MAX_SECTION_ITEMS,
    build_configuration_snapshot,
)
from mediaflow.infrastructure.runtime_configuration import (
    RuntimeConfiguration,
    StorageDefinition,
    load_runtime_configuration,
)
from mediaflow.infrastructure.sqlite_configuration_schema import CONFIGURATION_SCHEMA_VERSION
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.managed_config_fixture import publish_managed_document
from tests.resident_entry_fixtures import run_api_entry, serve_once


def example_document():
    return json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))


class AuditOnlyRepository:
    def __init__(self) -> None:
        self.audit = []

    def append_security_audit(self, value) -> None:
        self.audit.append(value)

    def __getattr__(self, name):
        raise AssertionError(f"system status must not access repository method {name}")


def request(api, method="GET", query="", token="viewer-token"):
    statuses = []
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": "/api/system/status",
        "QUERY_STRING": query,
        "CONTENT_LENGTH": "0",
        "REMOTE_ADDR": "127.0.0.1",
        "wsgi.input": io.BytesIO(),
    }
    if token:
        environ["HTTP_AUTHORIZATION"] = f"Bearer {token}"
    body = b"".join(api(environ, lambda status, headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(body)


class ConfigurationSnapshotTests(unittest.TestCase):
    def test_snapshot_is_bounded_deterministic_and_preserves_c_references(self) -> None:
        runtime = load_runtime_configuration(example_document())
        storages = tuple(
            StorageDefinition(f"storage-{index:03}", "local", f"/secret/{index}", "hidden")
            for index in range(MAX_SECTION_ITEMS + 3, 0, -1)
        )
        snapshot = build_configuration_snapshot(replace(runtime, storage_definitions=storages))
        document = snapshot.as_document()
        self.assertEqual(document["system"]["runtime_schema_version"], SCHEMA_VERSION)
        self.assertTrue(document["system"]["python_supported"])
        self.assertTrue(document["system"]["configuration_valid"])
        self.assertEqual(document["storages"]["total"], MAX_SECTION_ITEMS + 3)
        self.assertTrue(document["storages"]["truncated"])
        self.assertEqual(len(document["storages"]["items"]), MAX_SECTION_ITEMS)
        ids = [item["id"] for item in document["storages"]["items"]]
        self.assertEqual(ids, sorted(ids))
        policies = {
            item["recognition_type_id"]: item
            for item in document["recognition_type_policies"]["items"]
        }
        self.assertEqual(policies["C"]["metadata_policy_id"], "C")
        self.assertEqual(policies["C"]["naming_policy_id"], "A")
        self.assertEqual(policies["C"]["classification_policy_id"], "A")
        self.assertEqual(policies["C"]["organize_policy_id"], "A")
        changed = snapshot.as_document()
        changed["system"]["configuration_valid"] = False
        self.assertTrue(snapshot.as_document()["system"]["configuration_valid"])

    def test_hostile_configuration_content_is_never_exposed(self) -> None:
        source = example_document()
        secret = "DO-NOT-LEAK-9f43"
        source["storages"][0]["rootPath"] = f"/{secret}"
        source["storages"][0]["passwordEnv"] = secret
        source["resourceLibraries"][0]["displayRootPath"] = f"/{secret}/media"
        source["recognitionConfigurations"][0]["matches"][0]["condition"]["children"][1][
            "value"
        ] = secret
        source["namingPolicies"][0]["directoryTemplate"] = "{title}-" + secret
        source["classificationPolicies"][0]["rules"][0]["result"]["path"] = [secret]
        document = build_configuration_snapshot(load_runtime_configuration(source)).as_document()
        rendered = json.dumps(document, ensure_ascii=False)
        # The injected hostile values never appear anywhere in the projection.
        self.assertNotIn(secret, rendered)
        # The forbidden raw configuration fields that could carry those values
        # are never projected. The bounded, intentional `root_path` projection
        # (a safe ResourceLibrary-relative display segment, not the hostile
        # Storage root) remains allowed, so this must not be a broad substring
        # ban on the word "root".
        for forbidden in (
            "rootPath",
            "displayRootPath",
            "passwordEnv",
            "template",
            "condition",
        ):
            self.assertNotIn(forbidden, rendered)
        # The intentional bounded root_path projection stays present and never
        # carries the hostile value.
        libraries = document["resource_libraries"]["items"]
        self.assertTrue(all("root_path" in item for item in libraries))
        self.assertTrue(all(secret not in item["root_path"] for item in libraries))

    def test_system_status_storage_projection_includes_operator_name_but_never_root(
        self,
    ) -> None:
        source = example_document()
        secret_root = "/private/mount/DO-NOT-LEAK-9f43"
        source["storages"][0]["rootPath"] = secret_root
        document = build_configuration_snapshot(load_runtime_configuration(source)).as_document()
        storage = document["storages"]["items"][0]
        self.assertIn("name", storage)
        self.assertIsInstance(storage["name"], str)
        self.assertNotIn(secret_root, json.dumps(document))
        self.assertNotIn("rootPath", json.dumps(document))

    def test_api_rbac_method_query_allowlist_and_no_repository_reads(self) -> None:
        snapshot = build_configuration_snapshot(load_runtime_configuration(example_document()))
        repository = AuditOnlyRepository()
        viewer = ResolvedApiPrincipal("viewer", "viewer-token", frozenset({ApiPermission.READ}))
        api = MediaFlowApi(repository, principals=(viewer,), system_status=snapshot)
        self.assertEqual(request(api, token=None)[0], 401)
        self.assertEqual(request(api, method="POST")[0], 405)
        self.assertEqual(request(api, query="paths=true")[0], 400)
        status, document = request(api)
        self.assertEqual(status, 200)
        self.assertEqual(
            set(document),
            {
                "system",
                "storages",
                "resource_libraries",
                "media_libraries",
                "recognition_types",
                "recognition_rules",
                "recognition_type_policies",
                "metadata_policies",
                "naming_policies",
                "classification_policies",
                "organize_policies",
            },
        )
        self.assertGreaterEqual(len(repository.audit), 7)

    def test_production_api_bootstrap_injects_snapshot_without_storage(self) -> None:

        class Server:
            app = None

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return None

            def serve_forever(self):
                return None

        with tempfile.TemporaryDirectory() as directory:
            source = example_document()
            source["persistence"]["databasePath"] = str(Path(directory, "runtime.sqlite3"))
            source["historyPath"] = str(Path(directory, "history.jsonl"))
            config = Path(directory, "strategy.json")
            config.write_text(json.dumps(source), encoding="utf-8")
            publish_managed_document(source)
            server = Server()

            def make_server(host, port, app):
                server.app = app
                return server

            with (
                patch.dict(os.environ, {"MEDIAFLOW_API_TOKEN": "viewer-token"}, clear=True),
                patch("mediaflow.production_wsgi.serve", side_effect=serve_once(make_server)),
                patch.object(
                    RuntimeConfiguration,
                    "create_storages",
                    side_effect=AssertionError("API status bootstrap constructed Storage"),
                ),
            ):
                status = run_api_entry(
                    config,
                    stdout=io.StringIO(),
                    stderr=io.StringIO(),
                )
            self.assertEqual(status, 0)
            self.assertIsNotNone(server.app)
            self.assertTrue(
                server.app._system_status.as_document()["system"]["configuration_valid"]
            )


if __name__ == "__main__":
    unittest.main()


class RetiredDatabaseStartupTests(unittest.TestCase):
    """A retired V1 runtime database is refused before any write."""

    def test_api_serve_rejects_v1_job_schema_without_modifying_the_file(self) -> None:
        import hashlib
        import sqlite3

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "v1.sqlite3")
            with sqlite3.connect(database) as connection:
                connection.execute(
                    "CREATE TABLE schema_version ("
                    "component TEXT PRIMARY KEY, version INTEGER NOT NULL)"
                )
                connection.execute(
                    "INSERT INTO schema_version VALUES "
                    "('configuration_management', 10), ('runtime', 33)"
                )
                connection.execute("CREATE TABLE jobs (job_id TEXT PRIMARY KEY)")
                connection.commit()
            source = example_document()
            source["persistence"]["databasePath"] = str(database)
            config = Path(directory, "strategy.json")
            config.write_text(json.dumps(source), encoding="utf-8")
            before = hashlib.sha256(database.read_bytes()).hexdigest()
            stderr = io.StringIO()
            code = run_api_entry(
                config,
                stdout=io.StringIO(),
                stderr=stderr,
                skip_preflight=False,
            )
            self.assertEqual(1, code)
            self.assertIn("retired V1 Job schema", stderr.getvalue())
            self.assertIn("file was not modified", stderr.getvalue())
            self.assertEqual(before, hashlib.sha256(database.read_bytes()).hexdigest())
            with sqlite3.connect(database) as connection:
                self.assertEqual(
                    [("configuration_management", 10), ("runtime", 33)],
                    connection.execute(
                        "SELECT component, version FROM schema_version ORDER BY component"
                    ).fetchall(),
                )

    def test_api_serve_rejects_another_application_database_without_modifying_it(
        self,
    ) -> None:
        import hashlib
        import sqlite3

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "notes.sqlite3")
            with sqlite3.connect(database) as connection:
                connection.execute("CREATE TABLE notes (note_id TEXT PRIMARY KEY, body TEXT)")
                connection.execute("INSERT INTO notes VALUES ('n-1', 'keep this note')")
                connection.commit()
            source = example_document()
            source["persistence"]["databasePath"] = str(database)
            config = Path(directory, "strategy.json")
            config.write_text(json.dumps(source), encoding="utf-8")
            before = hashlib.sha256(database.read_bytes()).hexdigest()
            stderr = io.StringIO()
            code = run_api_entry(
                config,
                stdout=io.StringIO(),
                stderr=stderr,
                skip_preflight=False,
            )
            self.assertEqual(1, code)
            self.assertIn("tables but no current MediaFlow schema marker", stderr.getvalue())
            self.assertIn("file was not modified", stderr.getvalue())
            self.assertEqual(before, hashlib.sha256(database.read_bytes()).hexdigest())
            with sqlite3.connect(database) as connection:
                self.assertEqual(
                    [("notes",)],
                    connection.execute(
                        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
                    ).fetchall(),
                )
                self.assertEqual(
                    [("n-1", "keep this note")],
                    connection.execute("SELECT note_id, body FROM notes").fetchall(),
                )

    def test_zero_table_sqlite_file_is_initialized_as_a_current_store(self) -> None:
        import sqlite3

        from mediaflow.infrastructure.sqlite_configuration_management import (
            SQLiteConfigurationRepository,
        )
        from mediaflow.infrastructure.sqlite_configuration_schema import (
            CONFIGURATION_SCHEMA_VERSION,
        )
        from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "empty.sqlite3")
            with sqlite3.connect(database) as connection:
                connection.execute("PRAGMA user_version = 1")
                connection.commit()
            self.assertGreater(database.stat().st_size, 0)
            with SQLiteConfigurationRepository(database):
                pass
            with SQLiteTaskRepository(database) as runtime:
                self.assertEqual(runtime.schema_version, SCHEMA_VERSION)
            with sqlite3.connect(database) as connection:
                self.assertEqual(
                    [
                        ("configuration_management", CONFIGURATION_SCHEMA_VERSION),
                        ("runtime", SCHEMA_VERSION),
                        ("store_origin", SCHEMA_VERSION),
                    ],
                    connection.execute(
                        "SELECT component, version FROM schema_version ORDER BY component"
                    ).fetchall(),
                )


class ConcurrentFirstInitializationTests(unittest.TestCase):
    """Four resident services may start against one empty data directory."""

    def test_empty_database_is_created_once_before_any_service_reads_it(self) -> None:
        import sqlite3
        import threading

        from mediaflow.infrastructure.sqlite_configuration_management import (
            SQLiteConfigurationRepository,
        )
        from mediaflow.infrastructure.sqlite_configuration_schema import (
            CONFIGURATION_SCHEMA_VERSION,
        )
        from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            barrier = threading.Barrier(4)
            failures: list[BaseException] = []

            def boot(index: int) -> None:
                try:
                    barrier.wait(5)
                    if index % 2:
                        with SQLiteConfigurationRepository(database):
                            pass
                        with SQLiteTaskRepository(database):
                            pass
                    else:
                        with SQLiteTaskRepository(database):
                            pass
                        with SQLiteConfigurationRepository(database):
                            pass
                except BaseException as error:  # pragma: no cover - reported below
                    failures.append(error)

            threads = [threading.Thread(target=boot, args=(index,)) for index in range(4)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(30)
            self.assertEqual([], failures)
            with sqlite3.connect(database) as connection:
                self.assertEqual(
                    [
                        ("configuration_management", CONFIGURATION_SCHEMA_VERSION),
                        ("runtime", SCHEMA_VERSION),
                        ("store_origin", SCHEMA_VERSION),
                    ],
                    connection.execute(
                        "SELECT component, version FROM schema_version ORDER BY component"
                    ).fetchall(),
                )
            with SQLiteTaskRepository(database) as runtime:
                self.assertEqual(runtime.schema_version, SCHEMA_VERSION)
            with SQLiteConfigurationRepository(database):
                pass


class ConfigurationPublicationTests(unittest.TestCase):
    """The current publication entrance keeps every configuration rule."""

    def _api(self, database: Path, bootstrap: dict):
        """One real API process shape over the deployment bootstrap."""

        from mediaflow.application.configuration_snapshot import ManagedConfigurationService
        from mediaflow.infrastructure.sqlite_configuration_management import (
            SQLiteConfigurationRepository,
        )
        from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository

        configuration_repository = SQLiteConfigurationRepository(database)
        runtime_repository = SQLiteTaskRepository(database)
        service = ManagedConfigurationService(
            configuration_repository,
            bootstrap_database_path=str(database),
            bootstrap_document=bootstrap,
        )
        api = MediaFlowApi(
            runtime_repository,
            principals=(ResolvedApiPrincipal("admin", "admin-token", frozenset(ApiPermission)),),
            configuration_service=service,
            bootstrap_document=bootstrap,
        )

        class _Context:
            def __enter__(self):
                return api

            def __exit__(self, *_):
                configuration_repository.close()
                runtime_repository.close()
                return False

        return _Context()

    def _request(self, api, method: str, path: str, body: dict | bytes | None = None):
        raw = body
        if not isinstance(raw, bytes):
            raw = b"" if body is None else json.dumps(body).encode("utf-8")
        statuses: list[str] = []
        environ = {
            "REQUEST_METHOD": method,
            "PATH_INFO": path,
            "QUERY_STRING": "",
            "CONTENT_LENGTH": str(len(raw)),
            "CONTENT_TYPE": "application/json",
            "wsgi.input": io.BytesIO(raw),
            "REMOTE_ADDR": "127.0.0.1",
            "HTTP_AUTHORIZATION": "Bearer admin-token",
        }
        payload = b"".join(api(environ, lambda value, headers: statuses.append(value)))
        return int(statuses[0].split()[0]), json.loads(payload)

    def _boot(self, config: Path):
        bindings = []
        stderr = io.StringIO()
        with patch(
            "mediaflow.production_wsgi.serve",
            side_effect=lambda app, **_: bindings.append(app._runtime.binding),
        ):
            code = run_api_entry(config, stderr=stderr, skip_preflight=False)
        self.assertEqual(0, code, stderr.getvalue())
        self.assertEqual(1, len(bindings))
        return bindings[0]

    def _bootstrap(self, root: Path):
        database = root / "configuration.sqlite3"
        bootstrap = {"version": 1, "persistence": {"databasePath": str(database)}}
        config = root / "bootstrap.json"
        config.write_text(json.dumps(bootstrap), encoding="utf-8")
        return database, bootstrap, config

    def test_startup_publishes_once_and_both_apis_consume_the_winner(self) -> None:
        from mediaflow.infrastructure.sqlite_configuration_management import (
            SQLiteConfigurationRepository,
        )

        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {}, clear=True):
            database, bootstrap, config = self._bootstrap(Path(directory))
            barrier = threading.Barrier(2, timeout=5)
            publish = SQLiteConfigurationRepository.publish_revision_with_audit

            def commit(repository, *args):
                barrier.wait()
                return publish(repository, *args)

            bindings = []
            outputs = [io.StringIO(), io.StringIO()]
            with (
                patch.object(SQLiteConfigurationRepository, "publish_revision_with_audit", commit),
                patch(
                    "mediaflow.production_wsgi.serve",
                    side_effect=lambda app, **_: bindings.append(app._runtime.binding),
                ),
                patch.object(
                    RuntimeConfiguration,
                    "create_storages",
                    side_effect=AssertionError("default publication constructed Storage"),
                ),
                ThreadPoolExecutor(max_workers=2) as pool,
            ):
                futures = [
                    pool.submit(run_api_entry, config, stderr=stderr, skip_preflight=False)
                    for stderr in outputs
                ]
                self.assertEqual(
                    [0, 0],
                    [future.result(timeout=15) for future in futures],
                    [stderr.getvalue() for stderr in outputs],
                )
            self.assertEqual(2, len(bindings))
            with self._api(database, bootstrap) as api:
                code, current = self._request(api, "GET", "/api/configuration/status")
                self.assertEqual(200, code)
                self.assertTrue(current["runtimeConfigured"])
                self.assertEqual("EMPTY_ACTIVE", current["businessState"])
                self.assertIn("配置已激活，媒体业务尚未配置", current["nextAction"])
                self.assertTrue(
                    all(
                        item["state"] == "UNCONFIGURED" for item in current["capabilities"].values()
                    )
                )
                active = current["active"]
                repository = api._configuration_service.repository
                self.assertEqual(1, len(repository.list_revisions()))
                self.assertEqual(
                    [("activate", "system")],
                    [
                        (item.action, item.actor)
                        for item in repository.list_revision_audits(active["revisionId"])
                    ],
                )
                self.assertEqual(
                    404, self._request(api, "POST", "/api/configuration/initialize")[0]
                )
                self.assertEqual(api._repository.list_tasks(), ())
                self.assertEqual(api._repository.list_deliveries(), ())
            bindings.append(self._boot(config))
            for binding in bindings:
                self.assertEqual(active["revisionId"], binding.snapshot_id)
                self.assertEqual(active["digest"], binding.snapshot_digest)
                self.assertEqual(100, binding.maximum_active_jobs)

    def test_startup_commit_failure_rolls_back_and_restart_publishes(self) -> None:
        from mediaflow.infrastructure.sqlite_configuration_management import (
            SQLiteConfigurationRepository,
        )

        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {}, clear=True):
            database, _, config = self._bootstrap(Path(directory))
            stderr = io.StringIO()
            with (
                patch.object(
                    SQLiteConfigurationRepository,
                    "_insert_audit",
                    side_effect=sqlite3.OperationalError("fixture write failure"),
                ),
                patch("mediaflow.production_wsgi.serve") as serve,
            ):
                self.assertEqual(2, run_api_entry(config, stderr=stderr, skip_preflight=False))
                serve.assert_not_called()
            self.assertIn(
                "default configuration publication failed (OperationalError)", stderr.getvalue()
            )
            self.assertIn("then restart the API", stderr.getvalue())
            with SQLiteConfigurationRepository(database) as repository:
                self.assertIsNone(repository.get_active_revision())
                self.assertFalse(repository.has_managed_activation())
                self.assertEqual((), repository.list_revisions())
            binding = self._boot(config)
            with SQLiteConfigurationRepository(database) as repository:
                (active,) = repository.list_revisions()
                self.assertEqual(binding.snapshot_id, active.revision_id)
                (audit,) = repository.list_revision_audits(active.revision_id)
                self.assertEqual(("activate", "system"), (audit.action, audit.actor))

    def test_startup_preserves_missing_or_corrupt_previously_published_active(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {}, clear=True):
            database, bootstrap, config = self._bootstrap(Path(directory))
            initial = self._boot(config)
            with sqlite3.connect(database) as connection:
                connection.execute(
                    "UPDATE managed_configuration_revisions SET digest=? WHERE revision_id=?",
                    ("a" * 64, initial.snapshot_id),
                )
            self.assertIsNone(self._boot(config).snapshot_id)
            with self._api(database, bootstrap) as api:
                _, status = self._request(api, "GET", "/api/configuration/status")
                self.assertTrue(status["recoveryRequired"])
                self.assertEqual(status["active"]["revisionId"], initial.snapshot_id)
                self.assertEqual(len(status["revisions"]), 1)
            with sqlite3.connect(database) as connection:
                connection.execute(
                    "DELETE FROM managed_configuration_revisions WHERE status='active'"
                )
            self.assertIsNone(self._boot(config).snapshot_id)
            with self._api(database, bootstrap) as api:
                _, status = self._request(api, "GET", "/api/configuration/status")
                self.assertTrue(status["recoveryRequired"])
                self.assertIsNone(status["active"])
                self.assertEqual(status["lastKnownActive"]["revisionId"], initial.snapshot_id)
                self.assertEqual(len(status["revisions"]), 0)

    def test_startup_serves_explicit_recovery_for_unreadable_active(self) -> None:
        from mediaflow.application.accounts import AccountService
        from mediaflow.domain.resident_services import ResidentServiceStatus
        from tests.test_management_setup import request as session_request

        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {}, clear=True):
            database, _, config = self._bootstrap(Path(directory))
            credentials = {"username": "admin", "password": "correct-horse"}
            stderr = io.StringIO()

            def setup_admin(app, **_):
                setup_code, _ = AccountService(app._repository).issue_first_admin_code()
                code, result = session_request(
                    app,
                    "/api/auth/bootstrap",
                    method="POST",
                    token=None,
                    body={**credentials, "code": setup_code},
                )
                self.assertEqual(201, code, result)
                (registration,) = app._repository.list_resident_services()
                self.assertEqual(
                    app._runtime.binding.snapshot_id, registration.configuration_snapshot_id
                )

            with patch("mediaflow.production_wsgi.serve", side_effect=setup_admin) as serve:
                self.assertEqual(
                    0, run_api_entry(config, stderr=stderr, skip_preflight=False), stderr.getvalue()
                )
                serve.assert_called_once()

            rows_query = (
                "SELECT revision_id, status, digest, payload FROM managed_configuration_revisions"
            )
            with closing(sqlite3.connect(database)) as connection, connection:
                ((revision_id, _, digest, payload),) = connection.execute(rows_query).fetchall()
                connection.execute(
                    "UPDATE managed_configuration_revisions SET payload=? WHERE revision_id=?",
                    ("{malformed", revision_id),
                )
                damaged_rows = connection.execute(rows_query).fetchall()
            document = json.loads(payload)
            document["automation"]["maximumActiveJobs"] = 101
            applied = {}

            def recover(app, **_):
                self.assertIsNone(app._runtime.binding.snapshot_id)
                (registration,) = [
                    item
                    for item in app._repository.list_resident_services()
                    if item.status == ResidentServiceStatus.LIVE
                ]
                self.assertIsNone(registration.configuration_snapshot_id)

                headers = {}
                code, login = session_request(
                    app,
                    "/api/auth/login",
                    method="POST",
                    token=None,
                    body=credentials,
                    response_headers=headers,
                )
                self.assertEqual(200, code, login)
                cookie = headers["Set-Cookie"].split(";", 1)[0]
                status_path = "/api/configuration/status"
                code, current = session_request(app, status_path, cookie=cookie)
                self.assertEqual(200, code, current)
                self.assertTrue(current["recoveryRequired"])
                self.assertTrue(current["canActivateConfiguration"])
                self.assertFalse(current["runtimeConfigured"])
                self.assertIsNone(current["active"])
                self.assertEqual(revision_id, current["lastKnownActive"]["revisionId"])
                self.assertEqual(digest, current["lastKnownActive"]["digest"])
                with closing(sqlite3.connect(database)) as connection:
                    self.assertEqual(damaged_rows, connection.execute(rows_query).fetchall())

                code, replacement = session_request(
                    app,
                    "/api/configuration/publish",
                    method="POST",
                    cookie=cookie,
                    body={"document": document, "replaceActive": True},
                )
                self.assertEqual(200, code, replacement)
                self.assertNotEqual(revision_id, replacement["revisionId"])
                code, current = session_request(app, status_path, cookie=cookie)
                self.assertEqual(200, code, current)
                self.assertFalse(current["recoveryRequired"])
                self.assertTrue(current["runtimeConfigured"])
                self.assertEqual(replacement["revisionId"], current["active"]["revisionId"])
                self.assertEqual(replacement["digest"], current["active"]["digest"])
                self.assertEqual(replacement["revisionId"], app._runtime.binding.snapshot_id)
                self.assertEqual(replacement["digest"], app._runtime.binding.snapshot_digest)
                self.assertEqual(101, app._runtime.binding.maximum_active_jobs)
                applied.update(replacement)

            stderr = io.StringIO()
            with patch("mediaflow.production_wsgi.serve", side_effect=recover) as serve:
                self.assertEqual(
                    0, run_api_entry(config, stderr=stderr, skip_preflight=False), stderr.getvalue()
                )
                serve.assert_called_once()
            restarted = self._boot(config)
            self.assertEqual(applied["revisionId"], restarted.snapshot_id)
            self.assertEqual(applied["digest"], restarted.snapshot_digest)
            self.assertEqual(101, restarted.maximum_active_jobs)

    def test_two_document_publications_on_one_baseline_have_one_winner(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            database, bootstrap, config = self._bootstrap(root)
            self._boot(config)
            with self._api(database, bootstrap) as left, self._api(database, bootstrap) as right:
                left_service = left._configuration_service
                right_service = right._configuration_service
                baseline = left_service.active()
                barrier = threading.Barrier(2, timeout=5)

                def synchronized_commit(repository):
                    publish = repository.publish_revision_with_audit

                    def publish_at_barrier(*args):
                        barrier.wait()
                        return publish(*args)

                    return publish_at_barrier

                def apply(api, candidate):
                    return self._request(
                        api,
                        "POST",
                        "/api/configuration/publish",
                        {
                            "document": {**baseline.document, "historyPath": str(root / candidate)},
                            "expectedActiveRevisionId": baseline.revision_id,
                            "expectedActiveVersion": baseline.revision_sequence,
                            "expectedActiveDigest": baseline.digest,
                        },
                    )

                with (
                    patch.object(
                        left_service.repository,
                        "publish_revision_with_audit",
                        side_effect=synchronized_commit(left_service.repository),
                    ),
                    patch.object(
                        right_service.repository,
                        "publish_revision_with_audit",
                        side_effect=synchronized_commit(right_service.repository),
                    ),
                    ThreadPoolExecutor(max_workers=2) as pool,
                ):
                    submitted = (
                        pool.submit(apply, left, "left.jsonl"),
                        pool.submit(apply, right, "right.jsonl"),
                    )
                    results = dict(future.result(timeout=10) for future in submitted)
                self.assertEqual(set(results), {200, 409}, results)
                winner = results[200]
                conflict = results[409]["error"]
                self.assertEqual(conflict["code"], "configuration_conflict")
                self.assertEqual(conflict["details"]["currentRevisionId"], winner["revisionId"])
                self.assertEqual(conflict["details"]["durableState"], "active_winner_preserved")
                self.assertEqual(left_service.active().digest, winner["digest"])
                self.assertEqual(right_service.active().digest, winner["digest"])
                self.assertEqual(len(left_service.repository.list_revisions()), 2)

    def test_full_json_capacity_applies_to_an_already_prepared_files_summary(self) -> None:
        from datetime import UTC, datetime, timedelta
        from uuid import uuid4

        from mediaflow.application.accounts import AccountService
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.application.strategy_test import SyntheticMetadataProvider
        from mediaflow.domain.metadata import MediaCandidate, MediaType
        from mediaflow.domain.task_persistence import PersistentTaskStatus
        from mediaflow.domain.task_scheduling import TaskQueueState
        from tests.resident_entry_fixtures import run_resident_step
        from tests.test_management_setup import request as session_request
        from tests.test_media_discovery import _DiscoveryFixture

        fixture = _DiscoveryFixture()
        fixture.setUp()
        self.addCleanup(fixture.tearDown)
        fixture.database, _, config = self._bootstrap(fixture.root)
        modified = datetime.now(UTC) - timedelta(hours=1)
        first = fixture.media("Movies/One.2001.mkv", modified_at=modified)
        second = fixture.media("Movies/Two.2002.mkv", modified_at=modified)
        provider = SyntheticMetadataProvider(
            tuple(
                MediaCandidate(
                    "tmdb",
                    str(year),
                    MediaType.MOVIE,
                    title,
                    year=year,
                    genres=("Animation",),
                    countries=("JP",),
                )
                for title, year in (("One", 2001), ("Two", 2002))
            )
        )

        def serve(app, **_):
            repository = app._repository
            setup_code, _ = AccountService(repository).issue_first_admin_code()
            headers = {}
            code, result = session_request(
                app,
                "/api/auth/bootstrap",
                method="POST",
                token=None,
                response_headers=headers,
                body={"username": "admin", "password": "correct-horse", "code": setup_code},
            )
            self.assertEqual(201, code, result)
            cookie = headers["Set-Cookie"].split(";", 1)[0]

            def call(path, **kwargs):
                return session_request(app, path, cookie=cookie, **kwargs)

            def publish(document, baseline):
                code, result = call(
                    "/api/configuration/publish",
                    method="POST",
                    body={
                        "document": document,
                        "expectedActiveRevisionId": baseline["revisionId"],
                        "expectedActiveVersion": baseline["revisionSequence"],
                        "expectedActiveDigest": baseline["digest"],
                    },
                )
                self.assertEqual(200, code, result)
                return result

            def admit(source):
                code, result = call(
                    "/api/resource-libraries/library/files/discoveries",
                    method="POST",
                    body={
                        "paths": [source.relative_to(fixture.source_root).as_posix()],
                        "autoPrepare": True,
                        "requestId": str(uuid4()),
                    },
                )
                self.assertEqual(202, code, result)
                return result["organizeTaskId"]

            def drive_to(task_id, queue_state):
                for _ in range(8):
                    code, output = run_resident_step("worker", config)
                    self.assertEqual(0, code, output)
                    if repository.get_task_scheduling(task_id).queue_state == queue_state:
                        return
                self.assertEqual(queue_state, repository.get_task_scheduling(task_id).queue_state)

            code, status = call("/api/configuration/status")
            self.assertEqual(200, code, status)
            document = fixture.document(attachments=True)
            document.pop("_examples", None)
            document["automation"]["maximumActiveJobs"] = 100
            previous = publish(document, status["active"])
            task_id = admit(first)
            drive_to(task_id, TaskQueueState.WAITING_HUMAN)
            task = repository.get_task(task_id)
            self.assertEqual(previous["revisionId"], task.configuration_snapshot_id)
            self.assertEqual(previous["digest"], task.configuration_snapshot_digest)
            preview_id = repository.get_media_discovery_for_task(task_id).preview_id
            preview = repository.get_manual_preview(preview_id)
            path = f"/api/operations/organize/previews/{preview_id}"
            code, summary = call(path)
            self.assertEqual(200, code, summary)
            (item,) = [item for item in summary["items"] if item["status"] == "previewed"]
            confirmation = {
                "confirmation": True,
                "itemIds": [item["itemId"]],
                "expectedIntentVersion": summary["intentVersion"],
                "allowOverwrite": False,
                "allowSourceCleanup": False,
            }

            document["automation"]["maximumActiveJobs"] = 1
            current = publish(document, previous)
            code, settings = call("/api/system/settings")
            self.assertEqual(200, code, settings)
            self.assertEqual(
                1, settings["sections"]["Automation"]["automation.maximumActiveJobs"]["value"]
            )
            competitor = admit(second)
            self.assertEqual(
                current["revisionId"], repository.get_task(competitor).configuration_snapshot_id
            )
            self.assertEqual(1, repository.count_scheduled_capacity_use())

            code, refused = call(f"{path}/execute", method="POST", body=confirmation)
            self.assertEqual(409, code, refused)
            self.assertEqual("capacity_full", refused["error"]["code"])
            self.assertEqual("none", refused["error"]["details"]["sideEffects"])
            self.assertEqual(task, repository.get_task(task_id))
            self.assertEqual(preview, repository.get_manual_preview(preview_id))
            self.assertIs(
                TaskQueueState.WAITING_HUMAN, repository.get_task_scheduling(task_id).queue_state
            )
            self.assertEqual((), repository.list_manual_executions_for_preview(preview_id))
            self.assertEqual(1, repository.count_scheduled_capacity_use())
            self.assertTrue(first.is_file())
            self.assertTrue(second.is_file())
            self.assertEqual([], list(fixture.target_root.iterdir()))

            drive_to(competitor, TaskQueueState.WAITING_HUMAN)
            self.assertEqual(0, repository.count_scheduled_capacity_use())
            code, accepted = call(f"{path}/execute", method="POST", body=confirmation)
            self.assertEqual(202, code, accepted)
            self.assertEqual(task_id, accepted["taskId"])
            drive_to(task_id, TaskQueueState.SETTLED)
            self.assertIs(PersistentTaskStatus.COMPLETED, repository.get_task(task_id).status)
            self.assertEqual(
                previous["revisionId"], repository.get_task(task_id).configuration_snapshot_id
            )
            self.assertEqual(
                previous["digest"], repository.get_task(task_id).configuration_snapshot_digest
            )
            self.assertFalse(first.exists())
            self.assertTrue(second.is_file())
            target = fixture.target_root / item["plan"]["destination"]["storageRelativePath"]
            self.assertTrue(target.is_file())

        stderr = io.StringIO()
        with (
            patch.dict(os.environ, {"TMDB_TOKEN": "local-fixture-token"}, clear=True),
            patch("mediaflow.production_wsgi.serve", side_effect=serve) as server,
            patch(
                "mediaflow.resident_entry.metadata_provider_registry_from_environment",
                return_value=MetadataProviderRegistry((provider,)),
            ),
        ):
            code = run_api_entry(config, stderr=stderr, skip_preflight=False)
        self.assertEqual(0, code, stderr.getvalue())
        server.assert_called_once()

    def test_full_publication_accepts_package_size_limit_without_raising_settings_limit(
        self,
    ) -> None:
        from scripts.make_deployment_config import make_deployment_configuration

        with tempfile.TemporaryDirectory() as directory:
            database, bootstrap, config = self._bootstrap(Path(directory))
            self._boot(config)
            with self._api(database, bootstrap) as api:
                _, before = self._request(api, "GET", "/api/configuration/status")
                baseline = before["active"]
                document = make_deployment_configuration()
                document["operationalLogging"]["retentionDays"] = 14
                raw = json.dumps(
                    {
                        "document": document,
                        "expectedActiveRevisionId": baseline["revisionId"],
                        "expectedActiveVersion": baseline["revisionSequence"],
                        "expectedActiveDigest": baseline["digest"],
                    }
                ).encode("utf-8")
                at_limit = raw.ljust(1_500_000)
                self.assertEqual(1_500_000, len(at_limit))

                for method, path, body, limit in (
                    ("POST", "/api/configuration/publish", at_limit + b" ", 1_500_000),
                    ("PUT", "/api/system/settings", b"{}".ljust(16_385), 16_384),
                ):
                    with self.subTest(path=path):
                        status, refused = self._request(api, method, path, body)
                        self.assertEqual(400, status, refused)
                        self.assertEqual("invalid_request", refused["error"]["code"])
                        self.assertEqual(
                            f"request body exceeds {limit} bytes", refused["error"]["message"]
                        )
                _, after = self._request(api, "GET", "/api/configuration/status")
                self.assertEqual(baseline, after["active"])

                status, published = self._request(
                    api, "POST", "/api/configuration/publish", at_limit
                )
                self.assertEqual(200, status, published)
                self.assertTrue(published["published"])
                _, current = self._request(api, "GET", "/api/configuration/status")
                self.assertNotEqual(baseline["revisionId"], published["revisionId"])
                self.assertEqual(published["revisionId"], current["active"]["revisionId"])
                self.assertEqual(published["digest"], current["active"]["digest"])

    def test_publish_and_explicit_replacement_with_missing_media_mounts(self) -> None:
        from scripts.make_deployment_config import make_deployment_configuration

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            database, bootstrap, config = self._bootstrap(root)
            self._boot(config)
            document = make_deployment_configuration()
            document["storages"][0]["rootPath"] = str(root / "incoming")
            document["storages"][1]["rootPath"] = str(root / "organized")
            with (
                self._api(database, bootstrap) as api,
                patch.dict(os.environ, {}, clear=True),
                patch.object(api._configuration_services.objects, "storage_check") as storage_check,
                patch.object(
                    api._configuration_services.objects, "recognition_strategy_test"
                ) as strategy,
                patch.object(
                    api._configuration_services.objects, "destination_precheck"
                ) as destination,
                patch(
                    "mediaflow.infrastructure.metadata_provider_bootstrap.TMDBClient"
                ) as tmdb_client,
            ):
                baseline = api._configuration_service.active()
                status, published = self._request(
                    api,
                    "POST",
                    "/api/configuration/publish",
                    {
                        "document": document,
                        "expectedActiveRevisionId": baseline.revision_id,
                        "expectedActiveVersion": baseline.revision_sequence,
                        "expectedActiveDigest": baseline.digest,
                    },
                )
                self.assertEqual(200, status, published)
                self.assertTrue(published["published"])
                _, current = self._request(api, "GET", "/api/configuration")
                self.assertEqual(current["active"]["revisionId"], published["revisionId"])
                self.assertEqual(current["active"]["digest"], published["digest"])

                with sqlite3.connect(database) as connection:
                    markers = dict(
                        connection.execute("SELECT component, version FROM schema_version")
                    )
                    self.assertEqual(
                        markers["configuration_management"], CONFIGURATION_SCHEMA_VERSION
                    )
                    self.assertEqual(markers["store_origin"], SCHEMA_VERSION)
                    self.assertEqual(markers.get("runtime"), SCHEMA_VERSION)
                    connection.execute(
                        "DELETE FROM managed_configuration_revisions WHERE status='active'"
                    )
                status, refused = self._request(
                    api, "POST", "/api/configuration/publish", {"document": document}
                )
                self.assertEqual(503, status, refused)
                _, current = self._request(api, "GET", "/api/configuration")
                self.assertIsNone(current["active"])
                self.assertTrue(current["recoveryRequired"])
                status, replacement = self._request(
                    api,
                    "POST",
                    "/api/configuration/publish",
                    {"document": document, "replaceActive": True},
                )
                self.assertEqual(200, status, replacement)
                _, current = self._request(api, "GET", "/api/configuration")
                self.assertEqual(current["active"]["revisionId"], replacement["revisionId"])
                self.assertEqual(current["active"]["digest"], replacement["digest"])
                self.assertEqual(api._repository.list_tasks(), ())
                self.assertFalse((root / "incoming").exists())
                self.assertFalse((root / "organized").exists())
                storage_check.assert_not_called()
                strategy.assert_not_called()
                destination.assert_not_called()
                tmdb_client.assert_not_called()

    def test_full_document_and_changed_bindings_do_not_read_deployment_credentials(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            database, bootstrap, config = self._bootstrap(root)
            self._boot(config)
            document = example_document()
            document["persistence"]["databasePath"] = str(database)
            for storage in document["storages"]:
                storage["rootPath"] = str(root / storage["id"])
            document["storages"].append(
                {
                    "id": "remote-source",
                    "type": "openlist",
                    "rootPath": "/media",
                    "options": {
                        "baseUrl": "https://storage.example.invalid",
                        "tokenEnv": "TASK631_STORAGE_CREDENTIAL",
                    },
                }
            )
            document["storages"].append(
                {
                    "id": "s3-source",
                    "type": "s3",
                    "rootPath": "media",
                    "options": {
                        "bucket": "media-bucket",
                        "region": "us-east-1",
                        "accessKeyEnv": "TASK634_ACCESS_KEY",
                        "secretKeyEnv": "TASK634_SECRET_KEY",
                        "sessionTokenEnv": "TASK634_SESSION_TOKEN",
                    },
                }
            )
            document["webhooks"][0]["enabled"] = True
            document["webhooks"][0]["secretEnv"] = "TASK631_SIGNING_CREDENTIAL"
            fixture_secret = "task-631-fixture-secret-not-for-output"
            with (
                self._api(database, bootstrap) as api,
                patch.dict(
                    os.environ,
                    {
                        "TMDB_TOKEN": "",
                        "TASK631_SIGNING_CREDENTIAL": "",
                        "TASK634_SECRET_KEY": fixture_secret,
                    },
                    clear=True,
                ),
                patch("mediaflow.infrastructure.webhook.UrllibWebhookTransport.send") as send,
                patch.object(api._configuration_services.objects, "storage_check") as storage_check,
            ):
                endpoint = "/api/configuration/publish"
                service = api._configuration_service
                startup = service.active()

                def publish(candidate, active=startup):
                    body = {"document": candidate}
                    if active:
                        body.update(
                            expectedActiveRevisionId=active.revision_id,
                            expectedActiveVersion=active.revision_sequence,
                            expectedActiveDigest=active.digest,
                        )
                    with patch.object(os.environ, "get", wraps=os.environ.get) as lookup:
                        result = self._request(api, "POST", endpoint, body)
                    self.assertFalse(
                        {
                            call.args[0]
                            for call in lookup.call_args_list
                            if call.args[0].startswith(("TASK63", "TMDB_"))
                        }
                    )
                    self.assertNotIn(fixture_secret, json.dumps(result))
                    return result

                self.assertEqual(service.repository.list_revisions(), (startup,))
                status, first = publish(document)
                self.assertEqual(200, status, first)
                first_active = service.active()
                self.assertEqual(first_active.revision_id, first["revisionId"])
                status, readback = self._request(
                    api, "GET", f"/api/configuration/revisions/{first_active.revision_id}"
                )
                self.assertEqual(200, status, readback)
                self.assertEqual(readback["document"]["storages"], document["storages"])
                self.assertEqual(
                    readback["document"]["metadataPolicies"], document["metadataPolicies"]
                )
                self.assertNotIn(fixture_secret, json.dumps(readback))
                os.environ.clear()

                unrelated = deepcopy(document)
                unrelated["operationalLogging"]["retentionDays"] = 31
                status, saved = publish(unrelated, first_active)
                self.assertEqual(200, status, saved)
                current = service.active()
                self.assertEqual(current.digest, saved["digest"])

                rebind = deepcopy(unrelated)
                rebind["resourceLibraries"][0]["storageId"] = "remote-source"
                rebind_s3 = deepcopy(rebind)
                rebind_s3["resourceLibraries"][0]["storageId"] = "s3-source"
                rebind["recognitionConfigurations"][0]["metadataPolicy"] = "B"
                status, rebound = publish(rebind, current)
                self.assertEqual(200, status, rebound)
                current = service.active()
                self.assertEqual(current.revision_id, rebound["revisionId"])
                self.assertEqual(
                    current.document["resourceLibraries"][0]["storageId"], "remote-source"
                )
                self.assertEqual(
                    current.document["recognitionConfigurations"][0]["metadataPolicy"], "B"
                )

                status, rebound_s3 = publish(rebind_s3, current)
                self.assertEqual(200, status, rebound_s3)
                current = service.active()
                self.assertEqual(current.document["resourceLibraries"][0]["storageId"], "s3-source")

                rebind_s3["resourceLibraries"][0]["enabled"] = False
                rebind_s3["webhooks"][0]["enabled"] = False
                rebind_s3["webhooks"].append(
                    {**rebind_s3["webhooks"][0], "id": "disabled-copy", "secretEnv": "TASK631_COPY"}
                )
                status, disabled = publish(rebind_s3, current)
                self.assertEqual(200, status, disabled)
                current = service.active()
                enable_copy = deepcopy(rebind_s3)
                enable_copy["webhooks"][1]["enabled"] = True
                enable_copy["resourceLibraries"][0]["enabled"] = True
                status, enabled = publish(enable_copy, current)
                self.assertEqual(200, status, enabled)
                current = service.active()
                self.assertTrue(current.document["webhooks"][1]["enabled"])
                self.assertTrue(current.document["resourceLibraries"][0]["enabled"])

                invalid_document = deepcopy(enable_copy)
                invalid_document["storages"][-1]["enabled"] = False
                status, invalid = publish(invalid_document, current)
                self.assertEqual(400, status, invalid)
                self.assertIn("references disabled Storage", invalid["error"]["message"])
                self.assertEqual(service.active(), current)
                self.assertEqual(api._repository.list_tasks(), ())
                self.assertEqual(api._repository.list_deliveries(), ())
                send.assert_not_called()
                storage_check.assert_not_called()

    def test_retired_draft_commands_have_no_runtime_surface(self) -> None:
        """The retired Draft lifecycle commands and the CLI that carried them are gone."""

        for module in ("mediaflow.cli", "mediaflow.final_cli"):
            with self.subTest(module=module):
                with self.assertRaises(ModuleNotFoundError):
                    __import__(module)
