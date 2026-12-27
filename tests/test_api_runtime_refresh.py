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

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.configuration_management import DEPLOYMENT_LOCATION_KEY_NAME
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_configuration_snapshot import (
    activate_document,
    example_document,
    publish_document,
    request,
)

STATUS_ROUTE = "/api/system/status"


class ApiRuntimeRefreshTests(unittest.TestCase):
    def setUp(self) -> None:
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = root / "runtime.sqlite3"
        self.document = example_document()
        self.document["persistence"]["databasePath"] = str(self.path)
        self.document["automation"]["maximumActiveJobs"] = 2
        self.repository = self.enterContext(SQLiteConfigurationRepository(self.path))
        self.tasks = self.enterContext(SQLiteTaskRepository(self.path))
        self.service = self.configuration_service(self.repository)
        self.active = activate_document(self.service, self.document)
        self.api = self.make_api(self.service)

    def configuration_service(self, repository):
        return ManagedConfigurationService(repository, bootstrap_database_path=str(self.path))

    def make_api(self, configuration_service):
        return MediaFlowApi(
            self.tasks,
            principals=(ResolvedApiPrincipal("admin", "admin-token", frozenset(ApiPermission)),),
            configuration_service=configuration_service,
            management_only=True,
        )

    def assert_status(self, result, revision, maximum_active_jobs):
        code, body = result
        self.assertEqual(code, 200, body)
        system = body["system"]
        self.assertEqual(system["configuration_snapshot_id"], revision.revision_id)
        self.assertEqual(system["configuration_snapshot_digest"], revision.digest)
        self.assertEqual(system["maximum_active_jobs"], maximum_active_jobs)

    def test_warm_reads_skip_decode_validation_and_the_publication_lock(self):
        with (
            patch.object(self.repository, "_revision", wraps=self.repository._revision) as decode,
            patch.object(
                self.service, "verify_integrity", wraps=self.service.verify_integrity
            ) as verify,
            patch.object(
                self.service, "load_published_runtime", wraps=self.service.load_published_runtime
            ) as load,
            ThreadPoolExecutor(max_workers=4) as readers,
        ):
            self.assert_status(request(self.api, STATUS_ROUTE), self.active, 2)
            binding = self.api._runtime.binding
            with self.api._runtime.lock:
                # The requests must finish while a different thread owns the lock.
                reads = [readers.submit(request, self.api, STATUS_ROUTE) for _ in range(12)]
                for read in reads:
                    self.assert_status(read.result(timeout=5), self.active, 2)
            self.assertIs(self.api._runtime.binding, binding)
            decode.assert_called_once()
            verify.assert_called_once()
            load.assert_called_once()

    def test_concurrent_misses_rebuild_once_after_another_api_publishes(self):
        original = request(self.api, STATUS_ROUTE)
        self.assert_status(original, self.active, 2)
        changed = json.loads(json.dumps(self.document))
        changed["automation"]["maximumActiveJobs"] = 3
        with SQLiteConfigurationRepository(self.path) as publisher:
            service = self.configuration_service(publisher)
            code, result = publish_document(self.make_api(service), changed, expected=self.active)
            self.assertEqual(code, 200, result)
            successor = service.active()
        self.assertNotEqual(successor.revision_id, self.active.revision_id)

        # All four requests see the new row before any of them can validate it.
        first_observation = threading.Barrier(4, timeout=5)
        per_thread = threading.local()
        per_thread.observed = True
        read_source = self.repository.get_active_runtime_source

        def observe():
            source = read_source()
            if not getattr(per_thread, "observed", False):
                per_thread.observed = True
                first_observation.wait()
            return source

        with (
            patch.object(self.repository, "get_active_runtime_source", side_effect=observe),
            patch.object(self.repository, "_revision", wraps=self.repository._revision) as decode,
            patch.object(
                self.api._runtime, "build_binding", wraps=self.api._runtime.build_binding
            ) as build,
            ThreadPoolExecutor(max_workers=4) as readers,
        ):
            reads = [readers.submit(request, self.api, STATUS_ROUTE) for _ in range(4)]
            for read in reads:
                self.assert_status(read.result(timeout=10), successor, 3)
            self.assert_status(request(self.api, STATUS_ROUTE), successor, 3)
            decode.assert_called_once()
            build.assert_called_once()

    def test_warm_binding_never_masks_invalid_or_missing_active(self):
        self.assert_status(request(self.api, STATUS_ROUTE), self.active, 2)
        cases = (
            ("payload", "{", "active_unreadable"),
            ("payload", "{}", "digest_corrupt"),
            ("schema_version", 999, "schema_unsupported"),
            ("status", "superseded", "active_missing"),
        )
        with closing(sqlite3.connect(self.path)) as writer:
            for column, corrupt_value, reason in cases:
                with self.subTest(reason=reason):
                    query = (
                        f"UPDATE managed_configuration_revisions SET {column}=? WHERE revision_id=?"  # noqa: S608
                    )
                    good_value = writer.execute(
                        f"SELECT {column} FROM managed_configuration_revisions WHERE revision_id=?",  # noqa: S608
                        (self.active.revision_id,),
                    ).fetchone()[0]
                    with writer:
                        writer.execute(query, (corrupt_value, self.active.revision_id))
                    self.assert_unavailable(reason)
                    with writer:
                        writer.execute(query, (good_value, self.active.revision_id))
                    self.assert_status(request(self.api, STATUS_ROUTE), self.active, 2)

    def test_restore_locator_evidence_is_checked_even_if_active_is_unchanged(self):
        self.assert_status(request(self.api, STATUS_ROUTE), self.active, 2)
        with (
            SQLiteConfigurationRepository(self.path) as writer,
            patch.object(
                self.service, "load_published_runtime", wraps=self.service.load_published_runtime
            ) as load,
        ):
            writer.record_deployment_location(str(self.path))
            self.assert_status(request(self.api, STATUS_ROUTE), self.active, 2)
            self.assert_status(request(self.api, STATUS_ROUTE), self.active, 2)
            load.assert_called_once()
            writer.record_deployment_location(str(self.path.with_name("elsewhere.sqlite3")))
            self.assert_unavailable("runtime_invalid")
            writer.record_deployment_location(str(self.path))
            self.assert_status(request(self.api, STATUS_ROUTE), self.active, 2)
        with closing(sqlite3.connect(self.path)) as writer, writer:
            writer.execute(
                "UPDATE managed_internal_keys SET key_material=? WHERE key_name=?",
                (b"{", DEPLOYMENT_LOCATION_KEY_NAME),
            )
        self.assert_unavailable("runtime_invalid")

    def assert_unavailable(self, reason):
        for _ in range(2):
            code, body = request(self.api, STATUS_ROUTE)
            self.assertEqual(code, 503, body)
            self.assertEqual(body["error"]["code"], "configuration_unavailable")
            self.assertEqual(body["error"]["details"]["reason"], reason)
            self.assertEqual(body["error"]["details"]["revisionId"], self.active.revision_id)
