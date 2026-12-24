from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.storage_submission import StorageSubmission
from mediaflow.domain.configuration_management import (
    ConfigurationDestinationPrecheckStatus,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
    ConfigurationVersionConflict,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.storage import StorageCapabilities, StorageEntry, StorageEntryType
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_configuration_objects import example_document, request

SAVE_ROUTE = "/api/storages"
INVENTORY_ROUTE = "/api/operations/storage-management/inventory"
SUBMISSION_ROUTE = "/api/operations/storage-management/submission"

# Sentinel credential values.  They are injected only to prove that no response,
# audit record, validation error or log ever carries a secret value: the Storage
# contract accepts deployment-owned environment-variable *names*, never values.
SECRET_SENTINELS = {
    "SMB_USER": "sentinel-smb-user-value",
    "SMB_PASS": "sentinel-smb-password-value",
    "OPENLIST_TOKEN": "sentinel-openlist-token-value",
    "AWS_ACCESS_KEY_ID": "sentinel-access-key-value",
    "AWS_SECRET_ACCESS_KEY": "sentinel-secret-key-value",
    "R2_ACCESS_KEY_ID": "sentinel-r2-access-key-value",
    "R2_SECRET_ACCESS_KEY": "sentinel-r2-secret-key-value",
}


class ZeroMutationStorage:
    """Counts Storage reads and refuses writes."""

    def __init__(self, storage_id: str) -> None:
        self.storage_id = storage_id
        self.name = storage_id
        self.read_only = False
        self.capabilities = StorageCapabilities()
        self.mutations: list[str] = []
        self.read_calls: list[str] = []
        # When set, the root read is denied: the same unavailable-mount /
        # permission shape a real provider failure produces.
        self.fail = False

    def _read(self, operation: str, path: str) -> None:
        self.read_calls.append(f"{operation}:{path}")
        if self.fail:
            raise PermissionError(f"{self.storage_id} read denied")

    def stat(self, path: str) -> StorageEntry:
        self._read("stat", path)
        return StorageEntry(path, path, StorageEntryType.DIRECTORY, 0, datetime.now(UTC))

    def list(self, path: str):
        self._read("list", path)
        return ()

    def exists(self, path: str) -> bool:
        self._read("exists", path)
        return True

    def write(self, *args, **kwargs):
        self.mutations.append("write")
        raise AssertionError("Storage Save must not write Storage")

    def create_directory(self, *args, **kwargs):
        self.mutations.append("create_directory")
        raise AssertionError("Storage Save must not create Storage directories")

    def move(self, *args, **kwargs):
        self.mutations.append("move")
        raise AssertionError("Storage Save must not move Storage files")

    def copy(self, *args, **kwargs):
        self.mutations.append("copy")
        raise AssertionError("Storage Save must not copy Storage files")

    def delete(self, *args, **kwargs):
        self.mutations.append("delete")
        raise AssertionError("Storage Save must not delete Storage files")

    def hard_link(self, *args, **kwargs):
        self.mutations.append("hard_link")
        raise AssertionError("Storage Save must not hard-link Storage files")

    def soft_link(self, *args, **kwargs):
        self.mutations.append("soft_link")
        raise AssertionError("Storage Save must not soft-link Storage files")


def add_body(**overrides) -> dict:
    body = {
        "storageId": "local-new",
        "name": "Local New",
        "type": "local",
        "rootPath": "/media/storage-save",
        "readOnly": False,
        "enabled": True,
        "options": {},
    }
    body.update(overrides)
    return body


def edit_body(active: dict, storage_id: str, **overrides) -> dict:
    body = {
        "storageId": storage_id,
        "name": "Edited Storage",
        "type": "local",
        "rootPath": "/media/storage-save",
        "readOnly": False,
        "enabled": True,
        "options": {},
        "expectedRevisionId": active["revisionId"],
        "expectedVersion": active["revisionSequence"],
        "expectedDigest": active["digest"],
    }
    body.update(overrides)
    return body


def app_body(**overrides) -> dict:
    """One application-level candidate (canonical ``id`` field naming)."""

    body = {
        "id": "app-storage",
        "name": "App Storage",
        "type": "local",
        "rootPath": "",
        "readOnly": False,
        "enabled": True,
        "options": {},
    }
    body.update(overrides)
    return body


class StoragePageLocalSaveTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        (self.root / "source" / "incoming").mkdir(parents=True)
        (self.root / "target" / "Movies").mkdir(parents=True)
        self.environment = patch.dict(os.environ, SECRET_SENTINELS, clear=False)
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.addCleanup(self.directory.cleanup)

        document = example_document()
        document["persistence"]["databasePath"] = str(self.root / "configuration.sqlite3")
        document["storages"][0]["rootPath"] = str(self.root / "source")
        document["storages"][1]["rootPath"] = str(self.root / "target")
        document["resourceLibraries"][0]["storagePath"] = "incoming"
        document["mediaLibraries"][0]["rootPath"] = "Movies"

        self.configuration_repository = SQLiteConfigurationRepository(
            self.root / "configuration.sqlite3"
        )
        self.addCleanup(self.configuration_repository.close)
        self.configuration = ManagedConfigurationService(
            self.configuration_repository,
            bootstrap_database_path=str(self.root / "configuration.sqlite3"),
        )
        # The Active baseline is created with real Local Storage so its
        # evidence is current; per-test mutation probes are registered on the
        # application service/API afterwards.
        self.objects = ConfigurationObjectService(
            self.configuration,
            storage_browser_cursor_secret="storage-save-test-secret",
        )
        draft = self.configuration.import_draft(document, actor="operator")
        validated = self.configuration.validate(draft.revision_id, actor="operator")
        self._evidence_gates(validated)
        self.active = self.objects.activate_checked(
            validated.revision_id,
            expected_version=validated.version,
            actor="operator",
        )
        self.source = ZeroMutationStorage("source-storage")
        self.target = ZeroMutationStorage("media-target")
        self.adapters = {"source-storage": self.source, "media-target": self.target}
        (self.root / "six-local").mkdir()
        for storage_id in (
            "smb-six",
            "openlist-six",
            "s3-six",
            "r2-six",
            "s3c-six",
            "smb-preserve",
            "smb-switch",
            "smb-prefill",
            "openlist-audit",
        ):
            self.adapters[storage_id] = ZeroMutationStorage(storage_id)
        self.objects._storage_adapters.update(self.adapters)
        self.runtime_repository = SQLiteTaskRepository(str(self.root / "runtime.sqlite3"))
        self.addCleanup(self.runtime_repository.close)
        self.admin = ResolvedApiPrincipal("admin", "admin-token", frozenset(ApiPermission))
        self.viewer = ResolvedApiPrincipal(
            "viewer", "viewer-token", frozenset({ApiPermission.READ})
        )
        self.api = MediaFlowApi(
            self.runtime_repository,
            principals=(self.admin, self.viewer),
            configuration_service=self.configuration,
            storage_adapters=self.adapters,
            storage_browser_cursor_secret="storage-save-test-secret",
        )

    def tearDown(self) -> None:
        self.objects._diagnostics._executor.shutdown(wait=True)

    def _evidence_gates(self, revision) -> None:
        for storage_id in ("source-storage", "media-target"):
            evidence = self.objects.storage_check(
                revision.revision_id,
                storage_id=storage_id,
                expected_version=revision.version,
                expected_digest=revision.digest,
                actor="operator",
            )
            if evidence.status is not ConfigurationStorageCheckStatus.PASSED:
                raise AssertionError(f"initial Storage check failed: {storage_id}")
        strategy = self.objects.recognition_strategy_test(
            revision.revision_id,
            expected_version=revision.version,
            expected_digest=revision.digest,
            actor="operator",
            resource_library_id="source",
            synthetic_path="Example.Movie.2024.1080p.mkv",
        )
        if strategy.status is not ConfigurationStrategyTestStatus.COMPLETED:
            raise AssertionError("initial strategy test failed")
        destination = self.objects.destination_precheck(
            revision.revision_id,
            expected_version=revision.version,
            expected_digest=revision.digest,
            actor="operator",
            recognition_type="C",
            sample={
                "title": "The Matrix",
                "mediaType": "movie",
                "year": 1999,
                "genres": ["Action"],
                "extension": "mkv",
            },
        )
        if destination.status is not ConfigurationDestinationPrecheckStatus.COMPLETED:
            raise AssertionError("initial destination precheck failed")

    # ------------------------------------------------------------------
    # Helpers

    def add_body(self, **overrides) -> dict:
        active = self.configuration.active()
        return add_body(
            **{
                "rootPath": str(self.root / "source"),
                "expectedRevisionId": active.revision_id,
                "expectedVersion": active.revision_sequence,
                "expectedDigest": active.digest,
                **overrides,
            }
        )

    def active_identity(self) -> dict:
        status, inventory = request(self.api, INVENTORY_ROUTE)
        self.assertEqual(status, 200, inventory)
        self.assertTrue(inventory["available"], inventory)
        return inventory["active"]

    def form_identity(self, storage_id: str) -> dict:
        """The exact Active identity the operator's opened Add/Edit form binds to."""

        status, projection = request(self.api, f"{SAVE_ROUTE}/{storage_id}/edit")
        self.assertEqual(status, 200, projection)
        return projection["active"]

    def storage_of(self, storage_id: str) -> dict | None:
        document = self.configuration.active().document
        return next(
            (item for item in document["storages"] if item.get("id") == storage_id),
            None,
        )

    def assert_no_secret_values(self, payload) -> None:
        encoded = json.dumps(payload, ensure_ascii=False, default=str)
        for value in SECRET_SENTINELS.values():
            self.assertNotIn(value, encoded)

    def object_change_actions(self) -> list[str]:
        actions: list[str] = []
        for revision in self.configuration_repository.list_revisions():
            for audit in self.configuration_repository.list_revision_audits(revision.revision_id):
                change = audit.safe_after().get("objectChange")
                if isinstance(change, dict) and isinstance(change.get("action"), str):
                    actions.append(change["action"])
        return actions

    def _management_only_api(self) -> MediaFlowApi:
        """One isolated management-only bootstrap API with no Active runtime."""

        root = Path(tempfile.mkdtemp())
        repository = SQLiteConfigurationRepository(root / "configuration.sqlite3")
        task_repository = SQLiteTaskRepository(str(root / "runtime.sqlite3"))
        bootstrap = {"persistence": {"databasePath": str(root / "runtime.sqlite3")}}
        self.addCleanup(task_repository.close)
        self.addCleanup(repository.close)
        service = ManagedConfigurationService(
            repository,
            bootstrap_database_path=str(root / "runtime.sqlite3"),
            bootstrap_document=bootstrap,
            management_only=True,
        )
        return MediaFlowApi(
            task_repository,
            principals=(self.admin,),
            configuration_service=service,
            bootstrap_document=bootstrap,
            management_only=True,
        )

    # ------------------------------------------------------------------
    # Edit projection

    def test_form_receipt_is_atomic_actor_scoped_and_distinct_from_current(self) -> None:
        submission_id = str(uuid4())
        body = self.add_body(
            submissionId=submission_id,
            storageId="submission-openlist",
            name="Tracked OpenList",
            type="openlist",
            rootPath="",
            options={"baseUrl": "https://unreachable.invalid", "tokenEnv": "OPENLIST_TOKEN"},
        )
        status, receipt = request(self.api, SAVE_ROUTE, method="POST", body=body)
        self.assertEqual(status, 200, receipt)
        self.assertEqual(receipt["state"], "COMMITTED")
        published = self.configuration.active()
        self.assertEqual(receipt["revisionId"], published.revision_id)
        self.assertEqual(receipt["revisionSequence"], published.revision_sequence)
        self.assertEqual(self.api._runtime_binding.snapshot_id, published.revision_id)

        audit = self.configuration_repository.get_configuration_audit(
            StorageSubmission("admin", submission_id).audit_id
        )
        self.assertEqual(audit.actor, "admin")
        self.assertEqual(audit.object_id, published.revision_id)
        self.assertEqual(audit.safe_after()["objectChange"]["storageSubmissionId"], submission_id)
        self.assert_no_secret_values(audit.safe_after())
        self.assert_no_secret_values(receipt)
        self.assertEqual(request(self.api, SAVE_ROUTE, method="POST", body=body), (200, receipt))
        status, mismatch = request(
            self.api, SAVE_ROUTE, method="POST", body={**body, "name": "Different intent"}
        )
        self.assertEqual((status, mismatch["state"]), (409, "MISMATCH"))
        query = f"submissionId={submission_id}"
        self.assertEqual(request(self.api, SUBMISSION_ROUTE, query=query), (200, receipt))
        self.assertEqual(
            request(self.api, SUBMISSION_ROUTE, query=query, token="viewer-token")[0], 403
        )
        self.assertEqual(request(self.api, SUBMISSION_ROUTE, query=f"{query}&actor=admin")[0], 400)
        other = ResolvedApiPrincipal("other-admin", "other-token", frozenset(ApiPermission))
        other_api = MediaFlowApi(
            self.runtime_repository,
            principals=(other,),
            configuration_service=self.configuration,
            storage_adapters=self.adapters,
        )
        self.assertEqual(
            request(other_api, SUBMISSION_ROUTE, token="other-token", query=query)[1]["state"],
            "UNRESOLVED",
        )
        # A different actor publishes through the same formal Edit route.
        status, edited = request(
            other_api,
            f"{SAVE_ROUTE}/submission-openlist",
            method="PUT",
            token="other-token",
            body=edit_body(
                self.form_identity("submission-openlist"),
                "submission-openlist",
                name="Edited later",
                type="openlist",
                rootPath="",
                options={"baseUrl": "https://unreachable.invalid", "tokenEnv": "OPENLIST_TOKEN"},
            ),
        )
        self.assertEqual(status, 200, edited)
        self.assertEqual(
            request(self.api, SUBMISSION_ROUTE, query=query),
            (200, {**receipt, "currentChanged": True}),
        )
        current = self.configuration.active()
        status, removed = request(
            other_api,
            f"{SAVE_ROUTE}/submission-openlist",
            method="DELETE",
            token="other-token",
            body={
                "expectedRevisionId": current.revision_id,
                "expectedVersion": current.revision_sequence,
                "expectedDigest": current.digest,
            },
        )
        self.assertEqual(status, 200, removed)
        self.assertEqual(
            request(self.api, SUBMISSION_ROUTE, query=query),
            (200, {**receipt, "currentChanged": True}),
        )
        management_api = MediaFlowApi(
            self.runtime_repository,
            principals=(self.admin,),
            configuration_service=self.configuration,
            storage_adapters=self.adapters,
            management_only=True,
        )
        with patch.object(
            self.configuration_repository, "get_active_revision", side_effect=OSError
        ):
            self.assertEqual(request(management_api, SUBMISSION_ROUTE, query=query), (200, receipt))
        self.assertEqual(self.source.read_calls + self.target.read_calls, [])
        self.assertEqual(self.source.mutations + self.target.mutations, [])

    def test_form_receipts_report_sqlite_publication_rollback(self):
        source_id = "source-storage"
        marker = self.root / "source" / "incoming" / "kept.mkv"
        marker.write_bytes(b"unchanged media")
        active = self.configuration.active()
        self.assertEqual(self.active_identity()["revisionId"], active.revision_id)
        binding = self.api._runtime_binding
        self.assertEqual(binding.snapshot_id, active.revision_id)
        revisions = self.configuration_repository.list_revisions()
        audits = self.configuration_repository.list_revision_audits(active.revision_id)
        authority = {
            "expectedRevisionId": active.revision_id,
            "expectedVersion": active.revision_sequence,
            "expectedDigest": active.digest,
        }
        cases = (
            ("POST", SAVE_ROUTE, self.add_body(storageId="rollback-add")),
            ("PUT", f"{SAVE_ROUTE}/{source_id}", self.add_body(storageId=source_id)),
            (
                "POST",
                f"{SAVE_ROUTE}/{source_id}/copy",
                {
                    **authority,
                    "candidate": add_body(storageId="rollback-copy", rootPath=str(marker.parent)),
                },
            ),
        )
        with closing(sqlite3.connect(self.configuration_repository.database_path)) as conn:
            for method, path, command in cases:
                with self.subTest(method=method, path=path):
                    conn.execute("""
                        CREATE TRIGGER fail_form_activation_audit
                        BEFORE INSERT ON configuration_change_audits
                        WHEN NEW.action = 'activate'
                        BEGIN SELECT RAISE(ABORT, 'fixture activation audit failure'); END
                    """)
                    submission_id = str(uuid4())
                    body = {**command, "submissionId": submission_id}
                    expected = {
                        "submissionId": submission_id,
                        "state": "NOT_COMMITTED",
                        "failure": {"code": "storage_persistence_failed", "status": 503},
                    }
                    try:
                        self.assertEqual(
                            request(self.api, path, method=method, body=body), (503, expected)
                        )
                        self.assertEqual(
                            request(
                                self.api, SUBMISSION_ROUTE, query=f"submissionId={submission_id}"
                            ),
                            (200, expected),
                        )
                        status, legacy = request(self.api, path, method=method, body=command)
                        self.assertEqual(
                            (status, legacy["error"]["code"]), (503, "storage_persistence_failed")
                        )
                    finally:
                        conn.execute("DROP TRIGGER fail_form_activation_audit")
                    self.assertEqual(
                        request(self.api, path, method=method, body=body), (503, expected)
                    )
                    audit = self.configuration_repository.get_configuration_audit(
                        StorageSubmission("admin", submission_id).audit_id
                    )
                    self.assertEqual(audit.actor, "admin")
                    self.assertEqual(audit.action, "storage_form_not_committed")
                    after = audit.safe_after()
                    self.assertRegex(after["objectChange"].pop("requestDigest"), r"^[0-9a-f]{64}$")
                    self.assertEqual(
                        after,
                        {
                            "objectChange": {
                                "storageSubmissionId": submission_id,
                                "failure": expected["failure"],
                            }
                        },
                    )
                    self.assertEqual(self.configuration.active(), active)
                    self.assertEqual(self.configuration_repository.list_revisions(), revisions)
                    self.assertEqual(
                        self.configuration_repository.list_revision_audits(active.revision_id),
                        audits,
                    )
                    self.assertIs(self.api._runtime_binding, binding)
                    self.assertEqual(marker.read_bytes(), b"unchanged media")
        self.assertEqual(self.source.mutations + self.target.mutations, [])

    def test_form_refusals_are_terminal_but_a_failed_publication_without_evidence_is_unknown(self):
        cases = (
            (400, "invalid_request", self.add_body(rootPath="/")),
            (409, "storage_duplicate", self.add_body(storageId="source-storage")),
        )
        for status, code, body in cases:
            with self.subTest(code=code):
                submission_id = str(uuid4())
                payload = {**body, "submissionId": submission_id}
                query = f"submissionId={submission_id}"
                returned_status, refusal = request(
                    self.api, SAVE_ROUTE, method="POST", body=payload
                )
                self.assertEqual(
                    (returned_status, refusal["state"], refusal["failure"]["code"]),
                    (status, "NOT_COMMITTED", code),
                )
                self.assertEqual(request(self.api, SUBMISSION_ROUTE, query=query), (200, refusal))
                self.assertEqual(
                    request(self.api, SAVE_ROUTE, method="POST", body=payload), (status, refusal)
                )

        unknown_id = str(uuid4())
        body = self.add_body(submissionId=unknown_id, storageId="future-same-value")
        with patch.object(
            self.configuration_repository, "publish_revision_with_audit", side_effect=OSError
        ):
            status, unknown = request(self.api, SAVE_ROUTE, method="POST", body=body)
        self.assertEqual((status, unknown["state"]), (503, "UNRESOLVED"))
        self.assertEqual(self.configuration.active().revision_id, self.active.revision_id)
        other_body = {**body, "submissionId": str(uuid4())}
        self.assertEqual(request(self.api, SAVE_ROUTE, method="POST", body=other_body)[0], 200)
        self.assertEqual(
            request(self.api, SUBMISSION_ROUTE, query=f"submissionId={unknown_id}")[1]["state"],
            "UNRESOLVED",
        )

    def test_edit_and_copy_receipts_distinguish_missing_subject_from_stale_active(self):
        storage_id = "removable-form-source"
        path = f"{SAVE_ROUTE}/{storage_id}"
        root_path = str(self.root / "six-local")
        self.assertEqual(
            request(
                self.api,
                SAVE_ROUTE,
                method="POST",
                body=self.add_body(storageId=storage_id, rootPath=root_path),
            )[0],
            200,
        )
        opened = self.form_identity(storage_id)
        edit = edit_body(opened, storage_id, rootPath=root_path)
        copy_candidate = add_body(storageId="never-published-copy", rootPath=root_path)
        copy = {
            "candidate": copy_candidate,
            "expectedRevisionId": opened["revisionId"],
            "expectedVersion": opened["revisionSequence"],
            "expectedDigest": opened["digest"],
        }
        self.assertEqual(
            request(self.api, path, method="PUT", body={**edit, "name": "Concurrent rename"})[0],
            200,
        )
        commands = (
            ("PUT", path, edit, "configuration_version_conflict"),
            ("POST", f"{path}/copy", copy, "storage_copy_stale"),
        )
        stale_receipts = []
        for method, route, payload, code in commands:
            body = {**payload, "submissionId": str(uuid4())}
            status, refusal = request(self.api, route, method=method, body=body)
            self.assertEqual((status, refusal["state"]), (409, "NOT_COMMITTED"), refusal)
            self.assertEqual(refusal["failure"]["code"], code)
            stale_receipts.append((body, refusal))

        active = self.form_identity(storage_id)
        status, removed = request(
            self.api,
            path,
            method="DELETE",
            body={
                "expectedRevisionId": active["revisionId"],
                "expectedVersion": active["revisionSequence"],
                "expectedDigest": active["digest"],
            },
        )
        self.assertEqual(status, 200, removed)
        winner = self.configuration.active().revision_id
        for (method, route, payload, code), (old_body, old_receipt) in zip(
            commands, stale_receipts, strict=True
        ):
            with self.subTest(method=method):
                self.assertEqual(
                    request(self.api, route, method=method, body=old_body), (409, old_receipt)
                )
                self.assertEqual(
                    request(
                        self.api,
                        SUBMISSION_ROUTE,
                        query=f"submissionId={old_body['submissionId']}",
                    ),
                    (200, old_receipt),
                )
                submission_id = str(uuid4())
                status, refusal = request(
                    self.api, route, method=method, body={**payload, "submissionId": submission_id}
                )
                self.assertEqual((status, refusal["state"]), (404, "NOT_COMMITTED"), refusal)
                self.assertEqual(refusal["failure"]["code"], "storage_not_found")
                self.assertEqual(
                    request(self.api, SUBMISSION_ROUTE, query=f"submissionId={submission_id}"),
                    (200, refusal),
                )
                status, legacy = request(self.api, route, method=method, body=payload)
                self.assertEqual((status, legacy["error"]["code"]), (409, code))
        self.assertEqual(self.configuration.active().revision_id, winner)
        self.assertIsNone(self.storage_of(storage_id))
        self.assertIsNone(self.storage_of(copy_candidate["storageId"]))

    def test_form_commit_is_read_back_when_the_publisher_loses_its_return(self):
        submission_id = str(uuid4())
        publish = self.configuration_repository.publish_revision_with_audit

        def lose_return(*args, **kwargs):
            publish(*args, **kwargs)
            raise OSError("publication returned no result")

        with patch.object(
            self.configuration_repository, "publish_revision_with_audit", lose_return
        ):
            status, receipt = request(
                self.api, SAVE_ROUTE, method="POST", body=self.add_body(submissionId=submission_id)
            )
        self.assertEqual((status, receipt["state"]), (200, "COMMITTED"))
        self.assertEqual(receipt["revisionId"], self.configuration.active().revision_id)
        self.assertEqual(request(self.api, INVENTORY_ROUTE)[0], 200)
        self.assertEqual(self.api._runtime_binding.snapshot_id, receipt["revisionId"])

    def test_in_flight_form_writes_from_one_active_cannot_both_publish(self):
        repository = SQLiteConfigurationRepository(self.root / "configuration.sqlite3")
        self.addCleanup(repository.close)
        managed = ManagedConfigurationService(
            repository, bootstrap_database_path=str(self.root / "configuration.sqlite3")
        )
        second = MediaFlowApi(
            self.runtime_repository,
            principals=(self.admin,),
            configuration_service=managed,
            storage_adapters=self.adapters,
        )
        barrier = Barrier(2, timeout=5)

        def synchronize(prepare):
            def both_ready(revision):
                binding = prepare(revision)
                barrier.wait()
                return binding

            return both_ready

        bodies = [
            self.add_body(submissionId=str(uuid4()), storageId=f"racing-storage-{index}")
            for index in range(2)
        ]
        with (
            patch.object(
                self.api,
                "_prepare_storage_binding_for_revision",
                synchronize(self.api._prepare_storage_binding_for_revision),
            ),
            patch.object(
                second,
                "_prepare_storage_binding_for_revision",
                synchronize(second._prepare_storage_binding_for_revision),
            ),
            ThreadPoolExecutor(max_workers=2) as threads,
        ):

            def write_attempt(api, body):
                return request(api, SAVE_ROUTE, method="POST", body=body)

            attempts = [
                threads.submit(write_attempt, api, body)
                for api, body in zip((self.api, second), bodies, strict=True)
            ]
            results = [attempt.result() for attempt in attempts]
        self.assertEqual(sorted(status for status, _ in results), [200, 409], results)
        for body, (status, response) in zip(bodies, results, strict=True):
            self.assertEqual(
                request(self.api, SUBMISSION_ROUTE, query=f"submissionId={body['submissionId']}"),
                (200, response),
            )
            self.assertEqual(self.storage_of(body["storageId"]) is not None, status == 200)
        self.assertEqual(
            self.configuration.active().revision_sequence, self.active.revision_sequence + 1
        )

    def test_edit_projection_is_typed_secret_free_and_bound_to_active(self) -> None:
        status, projection = request(self.api, f"{SAVE_ROUTE}/source-storage/edit")
        self.assertEqual(status, 200, projection)
        storage = projection["storage"]
        self.assertEqual(storage["id"], "source-storage")
        self.assertEqual(storage["type"], "local")
        self.assertEqual(storage["rootPath"], str(self.root / "source"))
        self.assertEqual(storage["options"], {})
        self.assertEqual(storage["secretReadiness"], [])
        self.assertFalse(storage["readOnly"])
        self.assertTrue(storage["enabled"])
        self.assertEqual(projection["sideEffects"], "none")
        managed = self.configuration.active()
        self.assertEqual(projection["active"]["revisionId"], managed.revision_id)
        self.assertEqual(projection["active"]["revisionSequence"], managed.revision_sequence)
        self.assertEqual(projection["active"]["digest"], managed.digest)
        self.assertNotIn("notes", storage)
        self.assert_no_secret_values(projection)
        # A prefill read performs zero Storage access and zero mutation.
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.source.read_calls, [])
        self.assertEqual(self.target.mutations, [])

        missing = request(self.api, f"{SAVE_ROUTE}/does-not-exist/edit")
        self.assertEqual(missing[0], 404, missing[1])
        self.assertEqual(missing[1]["error"]["code"], "storage_not_found")

    def test_remote_edit_projection_exposes_references_without_values(self) -> None:
        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="smb-prefill",
                name="SMB Prefill",
                type="smb",
                rootPath="media",
                options={
                    "host": "nas.local",
                    "share": "media",
                    "usernameEnv": "SMB_USER",
                    "passwordEnv": "SMB_PASS",
                    "domain": "WORKGROUP",
                },
            ),
        )
        self.assertEqual(status, 200, created)
        status, projection = request(self.api, f"{SAVE_ROUTE}/smb-prefill/edit")
        self.assertEqual(status, 200, projection)
        storage = projection["storage"]
        self.assertEqual(storage["type"], "smb")
        # Reference names and deployment readiness cross the boundary; values do not.
        self.assertEqual(storage["options"]["passwordEnv"], "SMB_PASS")
        readiness = {entry["field"]: entry for entry in storage["secretReadiness"]}
        self.assertEqual(readiness["passwordEnv"]["env"], "SMB_PASS")
        self.assertEqual(readiness["passwordEnv"]["state"], "SET")
        self.assert_no_secret_values(projection)

    def test_setup_state_survives_add_as_actionable_error_not_false_success(self) -> None:
        api = self._management_only_api()
        status, document = request(
            api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="setup-storage",
                name="Setup Storage",
                rootPath="/tmp/setup-storage",
            ),
        )
        self.assertEqual(status, 503, document)
        self.assertEqual(document["error"]["code"], "configuration_unavailable")
        self.assertEqual(document["error"]["details"]["durableState"], "no_active_configuration")
        self.assertEqual(document["error"]["details"]["candidateState"], "not_saved")
        self.assertIn("activate", document["error"]["details"]["nextAction"])
        status, projection = request(api, f"{SAVE_ROUTE}/setup-storage/edit")
        self.assertEqual(status, 503, projection)
        self.assertEqual(projection["error"]["code"], "configuration_unavailable")

    # ------------------------------------------------------------------
    # Add / Edit for every supported provider type

    def _provider_cases(self) -> list[tuple[dict, dict]]:
        cases: list[tuple[dict, dict]] = []
        for storage_id, name, storage_type, root_path, options, edited_options in (
            (
                "local-six",
                "Local Six",
                "local",
                str(self.root / "six-local"),
                {},
                {},
            ),
            (
                "smb-six",
                "SMB Six",
                "smb",
                "media",
                {
                    "host": "nas.local",
                    "share": "media",
                    "usernameEnv": "SMB_USER",
                    "passwordEnv": "SMB_PASS",
                },
                {"domain": "WORKGROUP"},
            ),
            (
                "openlist-six",
                "OpenList Six",
                "openlist",
                "media",
                {"tokenEnv": "OPENLIST_TOKEN", "baseUrl": "https://openlist.example.local"},
                {"maxRetries": 4},
            ),
            (
                "s3-six",
                "S3 Six",
                "s3",
                "media",
                {
                    "bucket": "media-bucket",
                    "region": "us-east-1",
                    "accessKeyEnv": "AWS_ACCESS_KEY_ID",
                    "secretKeyEnv": "AWS_SECRET_ACCESS_KEY",
                },
                {"maxConcurrency": 8},
            ),
            (
                "r2-six",
                "R2 Six",
                "r2",
                "media",
                {
                    "bucket": "r2-bucket",
                    "endpoint": "https://account.r2.cloudflarestorage.com",
                    "accessKeyEnv": "R2_ACCESS_KEY_ID",
                    "secretKeyEnv": "R2_SECRET_ACCESS_KEY",
                },
                {"forcePathStyle": True},
            ),
            (
                "s3c-six",
                "S3 Compatible Six",
                "s3-compatible",
                "media",
                {
                    "bucket": "compatible-bucket",
                    "endpoint": "https://objects.example.local",
                    "accessKeyEnv": "AWS_ACCESS_KEY_ID",
                    "secretKeyEnv": "AWS_SECRET_ACCESS_KEY",
                },
                {"pageSize": 500},
            ),
        ):
            add = self.add_body(
                storageId=storage_id,
                name=name,
                type=storage_type,
                rootPath=root_path,
                options=dict(options),
            )
            edit = edit_body(
                {"revisionId": "", "revisionSequence": 0, "digest": ""},
                storage_id,
                name=f"{name} Edited",
                type=storage_type,
                rootPath=root_path,
                options={**options, **edited_options},
            )
            cases.append((add, edit))
        return cases

    def test_all_six_provider_types_add_then_edit_to_checked_active(self) -> None:
        for add, template in self._provider_cases():
            with self.subTest(storage=add["storageId"]):
                previous_revision = self.configuration.active().revision_id
                active = self.configuration.active()
                add.update(
                    expectedRevisionId=active.revision_id,
                    expectedVersion=active.revision_sequence,
                    expectedDigest=active.digest,
                )
                status, created = request(self.api, SAVE_ROUTE, method="POST", body=add)
                self.assertEqual(status, 200, created)
                self.assertEqual(created["storage"]["id"], add["storageId"])
                self.assertEqual(created["storage"]["type"], add["type"])
                self.assertEqual(created["storage"]["name"], add["name"])
                self.assertEqual(created["active"]["status"], "active")
                self.assertNotEqual(self.configuration.active().revision_id, previous_revision)
                self.assert_no_secret_values(created)
                persisted = self.storage_of(add["storageId"])
                self.assertIsNotNone(persisted)

                # The form re-opens from the newly published Active object.
                status, projection = request(self.api, f"{SAVE_ROUTE}/{add['storageId']}/edit")
                self.assertEqual(status, 200, projection)
                active = projection["active"]
                self.assertEqual(active["revisionId"], self.configuration.active().revision_id)
                edit = {
                    **template,
                    "expectedRevisionId": active["revisionId"],
                    "expectedVersion": active["revisionSequence"],
                    "expectedDigest": active["digest"],
                }
                status, updated = request(
                    self.api,
                    f"{SAVE_ROUTE}/{add['storageId']}",
                    method="PUT",
                    body=edit,
                )
                self.assertEqual(status, 200, updated)
                self.assertEqual(updated["storage"]["name"], edit["name"])
                self.assert_no_secret_values(updated)
                persisted = self.storage_of(add["storageId"])
                self.assertEqual(persisted["name"], edit["name"])

        # The refreshed inventory is served from the same Active authority.
        status, inventory = request(self.api, INVENTORY_ROUTE)
        self.assertEqual(status, 200, inventory)
        ids = {item["id"] for item in inventory["items"]}
        for add, _template in self._provider_cases():
            self.assertIn(add["storageId"], ids)
        # Provider-specific defaults persisted through the typed field path.
        self.assertEqual(self.storage_of("smb-six")["options"]["port"], 445)
        self.assertEqual(self.storage_of("openlist-six")["options"]["maxRetries"], 4)
        self.assertEqual(self.storage_of("s3-six")["options"]["maxConcurrency"], 8)
        self.assertIs(self.storage_of("r2-six")["options"]["forcePathStyle"], True)
        self.assertEqual(self.storage_of("s3c-six")["options"]["pageSize"], 500)
        # Nothing mutated Storage and no workflow work was created.
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])
        connection = sqlite3.connect(self.root / "runtime.sqlite3")
        try:
            self.assertEqual(
                connection.execute(
                    "SELECT name FROM sqlite_master WHERE name='automation_jobs'"
                ).fetchone(),
                None,
            )
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM tasks").fetchone()[0], 0)
        finally:
            connection.close()

    def test_edit_preserves_unexposed_options_and_rejects_id_change(self) -> None:
        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="smb-preserve",
                name="SMB Preserve",
                type="smb",
                rootPath="media",
                options={
                    "host": "nas.local",
                    "share": "media",
                    "usernameEnv": "SMB_USER",
                    "passwordEnv": "SMB_PASS",
                    "domain": "WORKGROUP",
                },
            ),
        )
        self.assertEqual(status, 200, created)
        active = self.form_identity("smb-preserve")
        # The focused form submits only the fields it exposes; every other
        # supported option must survive the edit untouched.
        status, edited = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve",
            method="PUT",
            body=edit_body(
                active,
                "smb-preserve",
                name="SMB Preserve Renamed",
                type="smb",
                rootPath="media",
                options={"host": "nas2.local", "share": "media"},
            ),
        )
        self.assertEqual(status, 200, edited)
        options = self.storage_of("smb-preserve")["options"]
        self.assertEqual(options["host"], "nas2.local")
        self.assertEqual(options["domain"], "WORKGROUP")
        self.assertEqual(options["usernameEnv"], "SMB_USER")
        self.assertEqual(options["passwordEnv"], "SMB_PASS")
        self.assertEqual(options["port"], 445)
        self.assert_no_secret_values(edited)

        # An explicit null clears an optional value.
        status, cleared = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve",
            method="PUT",
            body=edit_body(
                self.form_identity("smb-preserve"),
                "smb-preserve",
                name="SMB Preserve Renamed",
                type="smb",
                rootPath="media",
                options={"host": "nas2.local", "share": "media", "domain": None},
            ),
        )
        self.assertEqual(status, 200, cleared)
        self.assertNotIn("domain", self.storage_of("smb-preserve")["options"])

        # An ID change is rejected rather than re-identifying the object.
        status, rejected = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve",
            method="PUT",
            body=edit_body(
                self.form_identity("smb-preserve"),
                "smb-preserve",
                storageId="smb-reidentified",
                name="Renamed Identity",
                type="smb",
                rootPath="media",
            ),
        )
        self.assertEqual(status, 400, rejected)
        self.assertEqual(rejected["error"]["code"], "invalid_request")
        self.assertIsNotNone(self.storage_of("smb-preserve"))
        self.assertIsNone(self.storage_of("smb-reidentified"))

        # A PUT addressed at a Storage that does not exist cannot create one.
        status, rejected = request(
            self.api,
            f"{SAVE_ROUTE}/smb-never-existed",
            method="PUT",
            body=edit_body(
                self.form_identity("smb-preserve"),
                "smb-never-existed",
                name="Ghost",
                type="smb",
                rootPath="media",
                options={
                    "host": "nas.local",
                    "share": "media",
                    "usernameEnv": "SMB_USER",
                    "passwordEnv": "SMB_PASS",
                },
            ),
        )
        self.assertEqual(status, 404, rejected)
        self.assertEqual(rejected["error"]["code"], "storage_not_found")
        self.assertIsNone(self.storage_of("smb-never-existed"))

    def test_edit_provider_change_drops_unsupported_options(self) -> None:
        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="smb-switch",
                name="SMB Switch",
                type="smb",
                rootPath="media",
                options={
                    "host": "nas.local",
                    "share": "media",
                    "usernameEnv": "SMB_USER",
                    "passwordEnv": "SMB_PASS",
                },
            ),
        )
        self.assertEqual(status, 200, created)
        status, edited = request(
            self.api,
            f"{SAVE_ROUTE}/smb-switch",
            method="PUT",
            body=edit_body(
                self.form_identity("smb-switch"),
                "smb-switch",
                name="Now Local",
                type="local",
                rootPath=str(self.root / "source"),
                options={},
            ),
        )
        self.assertEqual(status, 200, edited)
        persisted = self.storage_of("smb-switch")
        self.assertEqual(persisted["type"], "local")
        self.assertEqual(persisted["options"], {})
        self.assertEqual(persisted["rootPath"], str(self.root / "source"))

    # ------------------------------------------------------------------
    # Concurrency, duplicates and invalid input

    def test_stale_writer_and_duplicate_id_preserve_prior_active(self) -> None:
        stale_active = self.form_identity("source-storage")
        status, first = request(
            self.api,
            f"{SAVE_ROUTE}/source-storage",
            method="PUT",
            body=edit_body(
                stale_active,
                "source-storage",
                name="Renamed Once",
                type="local",
                rootPath=str(self.root / "source"),
            ),
        )
        self.assertEqual(status, 200, first)
        published_name = self.storage_of("source-storage")["name"]
        self.assertEqual(published_name, "Renamed Once")
        winner_revision = self.configuration.active().revision_id

        # The same captured Active can never publish a second successor.
        status, stale = request(
            self.api,
            f"{SAVE_ROUTE}/source-storage",
            method="PUT",
            body=edit_body(
                stale_active,
                "source-storage",
                name="Renamed Twice",
                type="local",
                rootPath=str(self.root / "source"),
            ),
        )
        self.assertEqual(status, 409, stale)
        self.assertEqual(stale["error"]["code"], "configuration_version_conflict")
        self.assertEqual(stale["error"]["details"]["candidateState"], "not_published")
        self.assertEqual(self.storage_of("source-storage")["name"], published_name)
        self.assertEqual(self.configuration.active().revision_id, winner_revision)

        # Duplicate identity on Add is rejected before any successor work.
        status, duplicate = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="source-storage",
                name="Duplicate",
                rootPath=str(self.root / "duplicate"),
            ),
        )
        self.assertEqual(status, 409, duplicate)
        self.assertEqual(duplicate["error"]["code"], "storage_duplicate")
        self.assertEqual(self.configuration.active().revision_id, winner_revision)
        self.assertIsNone(self.storage_of("duplicate"))

    def test_invalid_provider_fields_never_publish_a_successor(self) -> None:
        winner = self.configuration.active().revision_id
        smb_options = {
            "host": "nas.local",
            "share": "media",
            "usernameEnv": "SMB_USER",
            "passwordEnv": "SMB_PASS",
        }
        cases: list[tuple[dict, str]] = [
            ({**self.add_body(rootPath=str(self.root / "rel")), "extra": True}, "extra field"),
            (
                self.add_body(
                    storageId="notes-storage",
                    rootPath=str(self.root / "noted"),
                    notes="not supported",
                ),
                "notes field",
            ),
            (self.add_body(rootPath="relative/path"), "local root must be absolute"),
            (self.add_body(rootPath="/"), "host root is unsupported"),
            (self.add_body(expectedVersion=True), "boolean is not a revision"),
            (self.add_body(storageId="Bad_ID"), "identifier shape"),
            (self.add_body(storageId="local/../escape"), "identifier traversal"),
            (self.add_body(name=""), "empty name"),
            (self.add_body(readOnly="yes"), "readOnly type"),
            (self.add_body(enabled=None), "enabled type"),
            (self.add_body(options=None), "options type"),
            (self.add_body(options={"host": "nas.local"}), "unsupported local option"),
            (
                self.add_body(type="quantum-drive", rootPath="media", options={}),
                "unsupported provider type",
            ),
            (
                self.add_body(type="smb", rootPath="media", options={**smb_options, "host": ""}),
                "missing SMB host",
            ),
            (
                self.add_body(
                    type="smb",
                    rootPath="media",
                    options={**smb_options, "port": 70000},
                ),
                "port out of range",
            ),
            (
                self.add_body(
                    type="smb",
                    rootPath="media",
                    options={**smb_options, "password": "sentinel-never-allowed"},
                ),
                "literal secret value",
            ),
            (
                self.add_body(
                    type="smb",
                    rootPath="/absolute/on/smb",
                    options=smb_options,
                ),
                "remote root must be relative",
            ),
            (
                self.add_body(
                    type="r2",
                    rootPath="media",
                    options={
                        "bucket": "r2-bucket",
                        "accessKeyEnv": "R2_ACCESS_KEY_ID",
                        "secretKeyEnv": "R2_SECRET_ACCESS_KEY",
                    },
                ),
                "missing R2 endpoint",
            ),
            (
                self.add_body(
                    type="s3-compatible",
                    rootPath="media",
                    options={
                        "bucket": "compatible-bucket",
                        "endpoint": "objects.example.local",
                        "accessKeyEnv": "AWS_ACCESS_KEY_ID",
                        "secretKeyEnv": "AWS_SECRET_ACCESS_KEY",
                    },
                ),
                "endpoint must be absolute",
            ),
        ]
        for body, label in cases:
            with self.subTest(case=label):
                status, document = request(self.api, SAVE_ROUTE, method="POST", body=body)
                self.assertEqual(status, 400, (label, document))
                self.assertEqual(document["error"]["code"], "invalid_request")
                self.assertEqual(self.configuration.active().revision_id, winner)
                self.assertNotIn("sentinel-never-allowed", json.dumps(document, ensure_ascii=False))
        # Nothing was added by any rejected candidate.
        self.assertIsNone(self.storage_of("local-new"))
        self.assertIsNone(self.storage_of("notes-storage"))

    def test_missing_mount_saves_then_explicit_view_check_reports_not_found(self) -> None:
        self.api._configuration_objects._storage_adapters["source-storage"] = None
        path = self.root / "does-not-exist"
        status, saved = request(
            self.api,
            f"{SAVE_ROUTE}/source-storage",
            method="PUT",
            body=edit_body(
                self.form_identity("source-storage"),
                "source-storage",
                name="Missing Mount",
                rootPath=str(path),
            ),
        )
        self.assertEqual(status, 200, saved)
        active = saved["active"]
        self.assertEqual(self.configuration.active().revision_id, active["revisionId"])
        self.assertEqual(self.api._runtime_binding.snapshot_id, active["revisionId"])
        self.assertEqual(self.storage_of("source-storage")["rootPath"], str(path))
        self.assertEqual(self.source.read_calls + self.target.read_calls, [])
        self.assertIsNone(
            self.configuration_repository.get_storage_setup_check(
                active["revisionId"], "source-storage"
            )
        )
        route = "/api/operations/storage-management/storage/source-storage/check"
        authority = {
            "expectedRevisionId": active["revisionId"],
            "expectedVersion": active["revisionSequence"],
        }
        status, check = request(self.api, route, method="POST", body=authority)
        self.assertEqual(status, 200, check)
        self.assertEqual(check["status"], "failed")
        self.assertEqual(check["failureCategory"], "not_found")

        path.mkdir()
        status, check = request(self.api, route, method="POST", body=authority)
        self.assertEqual(status, 200, check)
        self.assertEqual(check["status"], "passed")
        self.assertEqual(self.configuration.active().revision_id, active["revisionId"])
        self.assertEqual(self.source.mutations + self.target.mutations, [])

    def test_save_is_backend_authoritative_and_records_redacted_audit(self) -> None:
        status, denied = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            token="viewer-token",
            body=self.add_body(rootPath=str(self.root / "viewer-attempt")),
        )
        self.assertEqual(status, 403, denied)
        self.assertIsNone(self.storage_of("viewer-attempt"))
        status, denied = request(
            self.api, f"{SAVE_ROUTE}/source-storage", method="PUT", token="viewer-token"
        )
        self.assertEqual(status, 403, denied)
        # A viewer may read the edit projection but not publish through it.
        status, projection = request(
            self.api, f"{SAVE_ROUTE}/source-storage/edit", token="viewer-token"
        )
        self.assertEqual(status, 200, projection)

        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="openlist-audit",
                name="OpenList Audit",
                type="openlist",
                rootPath="media",
                options={
                    "tokenEnv": "OPENLIST_TOKEN",
                    "baseUrl": "https://openlist.example.local",
                },
            ),
        )
        self.assertEqual(status, 200, created)
        self.assertIn("storage_save", self.object_change_actions())

        status, edited = request(
            self.api,
            f"{SAVE_ROUTE}/openlist-audit",
            method="PUT",
            body=edit_body(
                self.form_identity("openlist-audit"),
                "openlist-audit",
                name="OpenList Audit Edited",
                type="openlist",
                rootPath="media",
                options={
                    "tokenEnv": "OPENLIST_TOKEN",
                    "baseUrl": "https://openlist.example.local",
                    "pageSize": 50,
                },
            ),
        )
        self.assertEqual(status, 200, edited)
        self.assertIn("storage_edit", self.object_change_actions())

        # No secret value in the response, the persisted Active document or the
        # configuration audits.
        self.assert_no_secret_values(created)
        self.assert_no_secret_values(edited)
        self.assert_no_secret_values(self.configuration.active().document)
        audits = self.configuration_repository.list_revision_audits(
            self.configuration.active().revision_id
        )
        self.assertTrue(audits)
        for audit in audits:
            self.assert_no_secret_values(audit.safe_before())
            self.assert_no_secret_values(audit.safe_after())

        # Security audit route evidence is templated, never raw.
        records = self.runtime_repository.list_security_audit(limit=200)
        self.assertTrue(records)
        routes = {record.route for record in records}
        self.assertIn(SAVE_ROUTE, routes)
        self.assertIn("/api/storages/{id}", routes)
        self.assertIn("/api/storages/{id}/edit", routes)
        self.assertFalse(any("openlist-audit" in route for route in routes))

        # The refreshed Active is consumed by the existing browse authority.
        status, browse = request(self.api, "/api/resource-libraries/source/files")
        self.assertEqual(status, 200, browse)
        self.assertEqual(self.source.mutations, [])

    def test_publication_does_not_invoke_or_store_diagnostics(self) -> None:
        objects = self.api._configuration_objects
        with (
            patch.object(
                objects, "recognition_strategy_test", wraps=objects.recognition_strategy_test
            ) as strategy,
            patch.object(
                objects, "destination_precheck", wraps=objects.destination_precheck
            ) as destination,
            patch.object(objects, "storage_check", wraps=objects.storage_check) as storage,
        ):
            status, created = request(
                self.api, SAVE_ROUTE, method="POST", body=self.add_body(name="Offline Local")
            )
        self.assertEqual(status, 200, created)
        for probe in (strategy, destination, storage):
            probe.assert_not_called()
        revision = self.configuration.active()
        detail = self.objects.revision_detail(revision.revision_id)
        self.assertIsNone(detail["recognitionStrategyTest"])
        self.assertIsNone(detail["destinationPrecheck"])
        self.assertEqual(detail["storageChecks"], [])
        self.assertEqual(self.source.read_calls + self.target.read_calls, [])
        connection = sqlite3.connect(self.root / "runtime.sqlite3")
        try:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM tasks").fetchone()[0], 0)
        finally:
            connection.close()

    def test_disabling_a_referenced_storage_is_blocked_by_full_validation(self) -> None:
        """Disabling cannot leave an enabled library bound to a disabled Storage."""

        winner = self.configuration.active().revision_id
        status, response = request(
            self.api,
            f"{SAVE_ROUTE}/media-target",
            method="PUT",
            body=edit_body(
                self.form_identity("media-target"),
                "media-target",
                name="Disabled target",
                rootPath=str(self.root / "target"),
                enabled=False,
            ),
        )
        self.assertEqual(status, 409, response)
        self.assertEqual(response["error"]["code"], "storage_disable_referenced")
        self.assertIn("movies", response["error"]["details"]["nextAction"])
        self.assertEqual(self.source.read_calls + self.target.read_calls, [])
        self.assertEqual(self.configuration.active().revision_id, winner)
        self.assertIsNot(self.storage_of("media-target").get("enabled"), False)
        self.assertEqual(self.target.mutations, [])

    def test_smb_edit_publishes_missing_credentials_and_view_reports_them(self) -> None:
        env_name = "MF_ABSENT_PASSWORD_REFERENCE"
        options = {
            "host": "nas.invalid",
            "share": "media",
            "usernameEnv": "SMB_USER",
            "passwordEnv": env_name,
        }
        initial = self.form_identity("media-target")
        with patch.dict(os.environ, {env_name: ""}):
            with patch.object(os.environ, "get", wraps=os.environ.get) as lookup:
                status, response = request(
                    self.api,
                    f"{SAVE_ROUTE}/media-target",
                    method="PUT",
                    body=edit_body(
                        initial,
                        "media-target",
                        name="SMB Target",
                        type="smb",
                        rootPath="media",
                        options=options,
                    ),
                )
            self.assertFalse(
                {call.args[0] for call in lookup.call_args_list} & {"SMB_USER", env_name}
            )
            self.assertEqual(status, 200, response)
            self.assertEqual(response["storage"]["secretReadiness"], [])
            active = response["active"]
            self.assertNotEqual(active["revisionId"], initial["revisionId"])
            self.assertEqual(self.source.read_calls + self.target.read_calls, [])
            status, projection = request(self.api, f"{SAVE_ROUTE}/media-target/edit")
            self.assertEqual(status, 200, projection)
            self.assertEqual(projection["active"], active)
            storage = projection["storage"]
            self.assertEqual((storage["type"], storage["rootPath"]), ("smb", "media"))
            self.assertEqual(storage["options"]["passwordEnv"], env_name)
            self.assertEqual(
                {row["env"]: row["state"] for row in storage["secretReadiness"]},
                {"SMB_USER": "SET", env_name: "UNSET"},
            )
            status, check = request(
                self.api,
                "/api/operations/storage-management/storage/media-target/check",
                method="POST",
                body={
                    "expectedRevisionId": active["revisionId"],
                    "expectedVersion": active["revisionSequence"],
                },
            )
            self.assertEqual(status, 200, check)
            self.assertEqual(check["failureCategory"], "missing_secret")
            self.assertEqual(self.configuration.active().revision_id, active["revisionId"])
        self.assertEqual(self.target.mutations, [])
        self.assert_no_secret_values([response, projection, check])

    def test_persistence_and_validation_failures_keep_active(self) -> None:
        # A successor-create persistence failure.
        with patch.object(
            self.configuration_repository,
            "publish_revision_with_audit",
            side_effect=RuntimeError("simulated successor persistence failure"),
        ):
            status, response = request(
                self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId="create-failure")
            )
        self.assertEqual(status, 503, response)
        self.assertEqual(response["error"]["code"], "storage_persistence_failed")
        self.assertEqual(response["error"]["details"]["durableState"], "active_preserved")

        # A validation lifecycle failure.
        with patch.object(
            self.configuration, "validate", side_effect=RuntimeError("simulated validation failure")
        ):
            status, response = request(
                self.api,
                SAVE_ROUTE,
                method="POST",
                body=self.add_body(storageId="validate-failure"),
            )
        self.assertEqual(status, 503, response)
        self.assertEqual(response["error"]["code"], "storage_persistence_failed")

        # A candidate that never reaches VALIDATED is a 422, not a silent save.
        with patch.object(self.configuration, "validate", return_value=self.active):
            status, response = request(
                self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId="invalid-status")
            )
        self.assertEqual(status, 422, response)
        self.assertEqual(response["error"]["code"], "storage_validation_failed")

        # The process runtime binding stays the previous usable Active.
        self.assertEqual(self.api._runtime_binding.snapshot_id, self.active.revision_id)
        # None of the failed admissions mutated Storage or created workflow work.
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])
        for storage_id in (
            "create-failure",
            "validate-failure",
            "invalid-status",
        ):
            self.assertIsNone(self.storage_of(storage_id))

    def test_runtime_binding_preparation_failure_is_reported_without_publication(self) -> None:
        # Warm the process binding from the current Active first, so the only
        # remaining `_build_runtime_binding` call is the successor publication
        # step inside Save itself (the same boundary the runtime-binding
        # failure must be reported at).
        warm_status, _inventory = request(self.api, INVENTORY_ROUTE)
        self.assertEqual(warm_status, 200)
        self.assertIsNotNone(self.api._runtime_binding.files_browser)
        with patch.object(
            self.api,
            "_build_runtime_binding",
            side_effect=RuntimeError("simulated runtime failure"),
        ):
            status, response = request(
                self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId="runtime-failure")
            )
        self.assertEqual(status, 503, response)
        self.assertEqual(response["error"]["code"], "storage_runtime_failed")
        self.assertEqual(response["error"]["details"]["durableState"], "active_preserved")
        # The Active pointer never moved, the process keeps serving the
        # previous binding, and the candidate is not presented as published.
        self.assertEqual(self.configuration.active().revision_id, self.active.revision_id)
        self.assertEqual(self.api._runtime_binding.snapshot_id, self.active.revision_id)
        self.assertIsNone(self.storage_of("runtime-failure"))

    def test_partial_management_authority_cannot_publish_a_successor(self) -> None:
        # Both management AND activation authority are required: a principal
        # holding only one of them is refused before any successor is created.
        for index, permissions in enumerate(
            (
                frozenset({ApiPermission.READ, ApiPermission.MANAGE_CONFIGURATION}),
                frozenset({ApiPermission.READ, ApiPermission.ACTIVATE_CONFIGURATION}),
            )
        ):
            principal = ResolvedApiPrincipal(
                f"limited-{index}", f"limited-token-{index}", permissions
            )
            limited_api = MediaFlowApi(
                self.runtime_repository,
                principals=(principal, self.admin),
                configuration_service=self.configuration,
                storage_adapters=self.adapters,
                storage_browser_cursor_secret="storage-save-test-secret",
            )
            status, response = request(
                limited_api,
                SAVE_ROUTE,
                method="POST",
                token=f"limited-token-{index}",
                body=self.add_body(
                    storageId=f"limited-{index}", rootPath=str(self.root / "source")
                ),
            )
            self.assertEqual(status, 403, response)
            self.assertEqual(response["error"]["code"], "forbidden")
            self.assertIsNone(self.storage_of(f"limited-{index}"))
            status, response = request(
                limited_api,
                f"{SAVE_ROUTE}/media-target",
                method="PUT",
                token=f"limited-token-{index}",
                body=edit_body(
                    self.form_identity("media-target"),
                    "media-target",
                    storageId="media-target",
                    rootPath=str(self.root / "target"),
                ),
            )
            self.assertEqual(status, 403, response)
            current = self.form_identity("media-target")
            authority = {
                "expectedRevisionId": current["revisionId"],
                "expectedVersion": current["revisionSequence"],
                "expectedDigest": current["digest"],
            }
            for action, method, body in (
                (
                    "copy",
                    "POST",
                    {
                        **authority,
                        "candidate": {
                            "storageId": f"limited-copy-{index}",
                            "name": "Limited Copy",
                            "type": "local",
                            "rootPath": str(self.root / "source"),
                            "readOnly": False,
                            "enabled": False,
                            "options": {},
                        },
                    },
                ),
                ("disable", "POST", {**authority, "enabled": False}),
                ("remove", "DELETE", authority),
            ):
                status, response = request(
                    limited_api,
                    (
                        f"{SAVE_ROUTE}/media-target/{action}"
                        if action != "remove"
                        else f"{SAVE_ROUTE}/media-target"
                    ),
                    method=method,
                    token=f"limited-token-{index}",
                    body=body,
                )
                self.assertEqual(status, 403, response)
                self.assertEqual(response["error"]["code"], "forbidden")
            self.assertIsNone(self.storage_of(f"limited-copy-{index}"))
        self.assertEqual(self.configuration.active().revision_id, self.active.revision_id)

    def test_known_failure_then_explicit_retry_publishes_once(self) -> None:
        with patch.object(
            self.configuration_repository, "_insert_audit", side_effect=OSError("write failed")
        ):
            status, response = request(
                self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId="retry-storage")
            )
        self.assertEqual(status, 503, response)
        self.assertEqual(response["error"]["code"], "storage_persistence_failed")
        self.assertEqual(self.configuration.active().revision_id, self.active.revision_id)
        self.assertEqual(len(self.configuration_repository.list_revisions()), 1)
        self.assertEqual(self.configuration._transient_revisions, {})
        status, response = request(
            self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId="retry-storage")
        )
        self.assertEqual(status, 200, response)
        self.assertIsNotNone(self.storage_of("retry-storage"))
        self.assertNotEqual(self.configuration.active().revision_id, self.active.revision_id)
        # The refreshed list and the browse authority both consume the successor.
        _status, inventory = request(self.api, INVENTORY_ROUTE)
        self.assertIn("retry-storage", {item["id"] for item in inventory["items"]})
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])

    def test_lifecycle_publications_use_sequence_for_followup_read_check(self) -> None:
        active = self.active_identity()
        command_identity = {
            "expectedRevisionId": active["revisionId"],
            "expectedVersion": active["revisionSequence"],
            "expectedDigest": self.configuration.active().digest,
        }
        status, copied = request(
            self.api,
            f"{SAVE_ROUTE}/source-storage/copy",
            method="POST",
            body={
                **command_identity,
                "newStorageId": "lifecycle-copy",
                "name": "Lifecycle Copy",
            },
        )
        self.assertEqual(status, 200, copied)
        copied_storage = self.storage_of("lifecycle-copy")
        self.assertIsNotNone(copied_storage)
        # The two-field API keeps its Base behavior and copies enablement.
        self.assertTrue(copied_storage["enabled"])

        for action, enabled in (("disable", False), ("enable", True)):
            current = self.configuration.active()
            status, changed = request(
                self.api,
                f"{SAVE_ROUTE}/lifecycle-copy/{action}",
                method="POST",
                body={
                    "enabled": enabled,
                    "expectedRevisionId": current.revision_id,
                    "expectedVersion": current.revision_sequence,
                    "expectedDigest": current.digest,
                },
            )
            self.assertEqual(status, 200, changed)
            self.assertEqual(self.storage_of("lifecycle-copy")["enabled"], enabled)

        current = self.configuration.active()
        status, removed = request(
            self.api,
            f"{SAVE_ROUTE}/lifecycle-copy",
            method="DELETE",
            body={
                "expectedRevisionId": current.revision_id,
                "expectedVersion": current.revision_sequence,
                "expectedDigest": current.digest,
            },
        )
        self.assertEqual(status, 200, removed)
        self.assertIsNone(self.storage_of("lifecycle-copy"))

        active = self.active_identity()
        self.assertNotEqual(active["revisionSequence"], active["version"])
        status, evidence = request(
            self.api,
            "/api/operations/storage-management/storage/source-storage/check",
            method="POST",
            body={
                "expectedRevisionId": active["revisionId"],
                "expectedVersion": active["revisionSequence"],
            },
        )
        self.assertEqual(status, 200, evidence)
        self.assertEqual(evidence["status"], "passed")
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])

    def test_typed_copy_publishes_one_disabled_candidate_and_preserves_source_options(
        self,
    ) -> None:
        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="smb-preserve",
                name="SMB Copy Source",
                type="smb",
                rootPath="media",
                options={
                    "host": "nas.local",
                    "share": "media",
                    "domain": "WORKGROUP",
                    "port": 445,
                    "usernameEnv": "SMB_USER",
                    "passwordEnv": "SMB_PASS",
                },
            ),
        )
        self.assertEqual(status, 200, created)
        source_active = self.form_identity("smb-preserve")
        status, copied = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve/copy",
            method="POST",
            body={
                "candidate": {
                    "storageId": "smb-copy-typed",
                    "name": "SMB Copy Typed",
                    "type": "smb",
                    "rootPath": "media",
                    "readOnly": False,
                    # A copy is disabled regardless of the submitted choice.
                    "enabled": True,
                    "options": {"host": "nas-copy.local", "share": "media"},
                },
                "expectedRevisionId": source_active["revisionId"],
                "expectedVersion": source_active["revisionSequence"],
                "expectedDigest": source_active["digest"],
            },
        )
        self.assertEqual(status, 200, copied)
        saved = self.storage_of("smb-copy-typed")
        self.assertFalse(saved["enabled"])
        self.assertEqual(saved["options"]["host"], "nas-copy.local")
        self.assertEqual(saved["options"]["domain"], "WORKGROUP")
        self.assertEqual(saved["options"]["port"], 445)
        self.assertEqual(saved["options"]["usernameEnv"], "SMB_USER")
        self.assertEqual(saved["options"]["passwordEnv"], "SMB_PASS")

        status, stale = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve/copy",
            method="POST",
            body={
                "candidate": {
                    "storageId": "stale-copy-target",
                    "name": "Stale Copy Target",
                    "type": "smb",
                    "rootPath": "media",
                    "readOnly": False,
                    "enabled": False,
                    "options": {"host": "nas.local", "share": "media"},
                },
                "expectedRevisionId": source_active["revisionId"],
                "expectedVersion": source_active["revisionSequence"],
                "expectedDigest": source_active["digest"],
            },
        )
        self.assertEqual(status, 409, stale)
        self.assertEqual(stale["error"]["code"], "storage_copy_stale")
        self.assertIsNone(self.storage_of("stale-copy-target"))

        current = self.form_identity("smb-preserve")
        status, rejected = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve/copy",
            method="POST",
            body={
                "candidate": {
                    "storageId": "smb-copy-typed",
                    "name": "Duplicate Copy",
                    "type": "smb",
                    "rootPath": "media",
                    "readOnly": False,
                    "enabled": False,
                    "options": {"host": "nas.local", "share": "media"},
                },
                "expectedRevisionId": current["revisionId"],
                "expectedVersion": current["revisionSequence"],
                "expectedDigest": current["digest"],
            },
        )
        self.assertEqual(status, 409, rejected)
        self.assertEqual(rejected["error"]["code"], "storage_duplicate")

        status, rejected = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve/copy",
            method="POST",
            body={
                "candidate": {
                    "storageId": "copy-extra-field",
                    "name": "Copy Extra Field",
                    "type": "smb",
                    "rootPath": "media",
                    "readOnly": False,
                    "enabled": False,
                    "options": {},
                    "notes": "not supported",
                },
                "expectedRevisionId": current["revisionId"],
                "expectedVersion": current["revisionSequence"],
                "expectedDigest": current["digest"],
            },
        )
        self.assertEqual(status, 400, rejected)
        self.assertIsNone(self.storage_of("copy-extra-field"))

        current = self.form_identity("smb-preserve")
        status, switched = request(
            self.api,
            f"{SAVE_ROUTE}/smb-preserve/copy",
            method="POST",
            body={
                "candidate": {
                    "storageId": "copy-as-local",
                    "name": "Copy As Local",
                    "type": "local",
                    "rootPath": str(self.root / "source"),
                    "readOnly": True,
                    "enabled": True,
                    "options": {},
                },
                "expectedRevisionId": current["revisionId"],
                "expectedVersion": current["revisionSequence"],
                "expectedDigest": current["digest"],
            },
        )
        self.assertEqual(status, 200, switched)
        local_copy = self.storage_of("copy-as-local")
        self.assertEqual(local_copy["type"], "local")
        self.assertEqual(local_copy["options"], {})
        self.assertFalse(local_copy["enabled"])
        self.assertTrue(local_copy["readOnly"])

        status, openlist_source = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="openlist-six",
                name="OpenList Copy Source",
                type="openlist",
                rootPath="",
                readOnly=True,
                enabled=False,
                options={
                    "baseUrl": "https://openlist.example",
                    "tokenEnv": "OPENLIST_TOKEN",
                },
            ),
        )
        self.assertEqual(status, 200, openlist_source)
        for target_id, root_path in (
            ("openlist-empty-copy", ""),
            ("openlist-slash-copy", "/"),
        ):
            source_active = self.form_identity("openlist-six")
            status, copied_root = request(
                self.api,
                f"{SAVE_ROUTE}/openlist-six/copy",
                method="POST",
                body={
                    "candidate": {
                        "storageId": target_id,
                        "name": target_id,
                        "type": "openlist",
                        "rootPath": root_path,
                        "readOnly": True,
                        "enabled": True,
                        "options": {
                            "baseUrl": "https://openlist.example",
                            "tokenEnv": "OPENLIST_TOKEN",
                        },
                    },
                    "expectedRevisionId": source_active["revisionId"],
                    "expectedVersion": source_active["revisionSequence"],
                    "expectedDigest": source_active["digest"],
                },
            )
            self.assertEqual(status, 200, copied_root)
            self.assertEqual(self.storage_of(target_id)["rootPath"], root_path)
            self.assertFalse(self.storage_of(target_id)["enabled"])
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])

    def test_typed_copy_rejects_missing_candidate_identity_before_publish(self) -> None:
        active = self.active_identity()
        before = self.configuration.active()
        status, rejected = request(
            self.api,
            f"{SAVE_ROUTE}/source-storage/copy",
            method="POST",
            body={
                "candidate": {
                    "name": "Missing Identity",
                    "type": "local",
                    "rootPath": str(self.root / "source"),
                    "readOnly": True,
                    "enabled": False,
                    "options": {},
                },
                "expectedRevisionId": active["revisionId"],
                "expectedVersion": active["revisionSequence"],
                "expectedDigest": before.digest,
            },
        )

        self.assertEqual(status, 400, rejected)
        self.assertEqual(rejected["error"]["code"], "invalid_request")
        self.assertEqual(self.configuration.active().revision_id, before.revision_id)
        self.assertIsNone(self.storage_of("missing-identity"))
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])

    def test_typed_copy_rejects_invalid_raw_fields_before_projection(self) -> None:
        active = self.active_identity()
        before = self.configuration.active()
        candidate = {
            "storageId": "invalid-copy",
            "name": "Invalid Copy",
            "type": "local",
            "rootPath": str(self.root / "source"),
            "readOnly": True,
            "enabled": False,
            "options": {},
        }
        cases = (
            ("invalid-empty-name", {"name": ""}),
            ("invalid-string-enabled", {"enabled": "false"}),
            ("invalid-null-option", {"options": {"unknownOption": None}}),
        )

        for target_id, change in cases:
            with self.subTest(target_id=target_id):
                status, rejected = request(
                    self.api,
                    f"{SAVE_ROUTE}/source-storage/copy",
                    method="POST",
                    body={
                        "candidate": {
                            **candidate,
                            **change,
                            "storageId": target_id,
                        },
                        "expectedRevisionId": active["revisionId"],
                        "expectedVersion": active["revisionSequence"],
                        "expectedDigest": before.digest,
                    },
                )

                self.assertEqual(status, 400, rejected)
                self.assertEqual(rejected["error"]["code"], "invalid_request")
                self.assertEqual(self.configuration.active().revision_id, before.revision_id)
                self.assertIsNone(self.storage_of(target_id))

        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])

    def test_lifecycle_receipts_follow_the_original_command_and_detect_recreation(self):
        storage_id = "receipt-lifecycle"
        route = f"{SAVE_ROUTE}/{storage_id}"
        marker = self.root / "source" / "receipt.mkv"
        marker.write_bytes(b"unchanged")
        self.assertEqual(
            request(
                self.api,
                SAVE_ROUTE,
                method="POST",
                body=self.add_body(storageId=storage_id, rootPath=str(marker.parent)),
            )[0],
            200,
        )

        def authority():
            active = self.configuration.active()
            return {
                "expectedRevisionId": active.revision_id,
                "expectedVersion": active.revision_sequence,
                "expectedDigest": active.digest,
            }

        for method, suffix, extra in (
            ("POST", "/disable", {"enabled": False}),
            ("POST", "/enable", {"enabled": True}),
            ("DELETE", "", {}),
        ):
            with self.subTest(method=method, suffix=suffix):
                submission_id = str(uuid4())
                body = {**authority(), **extra, "submissionId": submission_id}
                query = f"submissionId={submission_id}"
                status, receipt = request(self.api, route + suffix, method=method, body=body)
                self.assertEqual((status, receipt["state"]), (200, "COMMITTED"), receipt)
                published = self.configuration.active()
                self.assertEqual(receipt["revisionId"], published.revision_id)
                self.assertEqual(self.api._runtime_binding.snapshot_id, published.revision_id)
                audit = self.configuration_repository.get_configuration_audit(
                    StorageSubmission("admin", submission_id).audit_id
                )
                self.assertEqual(
                    (audit.actor, audit.action, audit.object_id),
                    ("admin", "activate", published.revision_id),
                )
                change = audit.safe_after()["objectChange"]
                self.assertEqual(
                    (change["storageId"], change["storageSubmissionId"]),
                    (storage_id, submission_id),
                )
                self.assertRegex(change["requestDigest"], r"^[a-f0-9]{64}$")
                self.assert_no_secret_values(change)
                self.assertEqual(request(self.api, SUBMISSION_ROUTE, query=query), (200, receipt))
                self.assertEqual(
                    request(self.api, route + suffix, method=method, body=body), (200, receipt)
                )
                self.assertEqual(self.configuration.active(), published)
                different = {**body, "expectedDigest": "different"}
                status, mismatch = request(self.api, route + suffix, method=method, body=different)
                self.assertEqual((status, mismatch["state"]), (409, "MISMATCH"))
                self.assertEqual(
                    request(self.api, SUBMISSION_ROUTE, query=query, token="viewer-token")[0],
                    403,
                )

        self.assertIsNone(self.storage_of(storage_id))
        self.assertEqual(
            request(self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId=storage_id))[
                0
            ],
            200,
        )
        self.assertEqual(
            request(self.api, SUBMISSION_ROUTE, query=query),
            (200, {**receipt, "currentChanged": True}),
        )
        self.assertEqual(
            self.configuration_repository.get_revision(self.active.revision_id).digest,
            self.active.digest,
        )
        self.assertEqual(self.source.read_calls + self.target.read_calls, [])
        self.assertEqual(self.source.mutations + self.target.mutations, [])
        self.assertEqual(marker.read_bytes(), b"unchanged")

    def test_lifecycle_receipts_report_sqlite_publication_rollback(self):
        storage_id = "lifecycle-rollback"
        route = f"{SAVE_ROUTE}/{storage_id}"
        marker = self.root / "six-local" / "kept.mkv"
        marker.write_bytes(b"unchanged media")
        self.assertEqual(
            request(
                self.api,
                SAVE_ROUTE,
                method="POST",
                body=self.add_body(
                    storageId=storage_id, rootPath=str(marker.parent), enabled=False
                ),
            )[0],
            200,
        )
        with closing(sqlite3.connect(self.configuration_repository.database_path)) as conn:
            reject_audit = """
                CREATE TRIGGER fail_lifecycle_activation_audit
                BEFORE INSERT ON configuration_change_audits
                WHEN NEW.action = 'activate'
                BEGIN SELECT RAISE(ABORT, 'fixture activation audit failure'); END
                """
            conn.execute(reject_audit)

            def check_rollback(method, suffix, extra):
                active = self.configuration.active()
                revisions = self.configuration_repository.list_revisions()
                authority = {
                    "expectedRevisionId": active.revision_id,
                    "expectedVersion": active.revision_sequence,
                    "expectedDigest": active.digest,
                }
                submission_id = str(uuid4())
                body = {**authority, **extra, "submissionId": submission_id}
                query = f"submissionId={submission_id}"
                status, receipt = request(self.api, route + suffix, method=method, body=body)
                self.assertEqual(status, 503, receipt)
                self.assertEqual(
                    receipt,
                    {
                        "submissionId": submission_id,
                        "state": "NOT_COMMITTED",
                        "failure": {"code": "storage_persistence_failed", "status": 503},
                    },
                )
                self.assertEqual(request(self.api, SUBMISSION_ROUTE, query=query), (200, receipt))
                self.assertEqual(
                    request(self.api, route + suffix, method=method, body=body), (503, receipt)
                )
                status, legacy = request(
                    self.api, route + suffix, method=method, body={**authority, **extra}
                )
                self.assertEqual(
                    (status, legacy["error"]["code"]), (503, "storage_persistence_failed")
                )
                self.assertEqual(self.configuration.active(), active)
                self.assertEqual(self.configuration_repository.list_revisions(), revisions)
                self.assertEqual(self.api._runtime_binding.snapshot_id, active.revision_id)
                self.assertEqual(marker.read_bytes(), b"unchanged media")
                return authority

            authority = check_rollback("POST", "/enable", {"enabled": True})
            self.assertFalse(self.storage_of(storage_id)["enabled"])
            conn.execute("DROP TRIGGER fail_lifecycle_activation_audit")
            self.assertEqual(
                request(
                    self.api,
                    route + "/enable",
                    method="POST",
                    body={**authority, "enabled": True},
                )[0],
                200,
            )
            conn.execute(reject_audit)
            check_rollback("POST", "/disable", {"enabled": False})
            check_rollback("DELETE", "", {})
            self.assertTrue(self.storage_of(storage_id)["enabled"])
        self.assertEqual(self.source.mutations + self.target.mutations, [])

    def test_lifecycle_refusal_is_exact_and_unproven_effect_stays_unknown(self):
        def command(storage_id, suffix, method, **fields):
            active = self.form_identity(storage_id)
            submission_id = str(uuid4())
            body = {
                "expectedRevisionId": active["revisionId"],
                "expectedVersion": active["revisionSequence"],
                "expectedDigest": active["digest"],
                "submissionId": submission_id,
                **fields,
            }
            return f"{SAVE_ROUTE}/{storage_id}{suffix}", method, body

        for args, fields, expected in (
            (
                ("source-storage", "/disable", "POST"),
                {"enabled": False},
                (409, "storage_disable_referenced"),
            ),
            (("source-storage", "", "DELETE"), {}, (409, "configuration_object_referenced")),
            (("source-storage", "/enable", "POST"), {"enabled": False}, (400, "invalid_request")),
        ):
            path, method, body = command(*args, **fields)
            query = f"submissionId={body['submissionId']}"
            self.assertEqual(
                request(self.api, path, method=method, body=body, token="viewer-token")[0], 403
            )
            self.assertEqual(
                request(self.api, SUBMISSION_ROUTE, query=query)[1]["state"], "UNRESOLVED"
            )
            status, receipt = request(self.api, path, method=method, body=body)
            self.assertEqual((status, receipt["failure"]["code"]), expected)
            self.assertEqual(receipt["state"], "NOT_COMMITTED")
            self.assertEqual(request(self.api, SUBMISSION_ROUTE, query=query), (200, receipt))
            self.assertEqual(self.configuration.active(), self.active)

        storage_id = "remove-without-evidence"
        self.assertEqual(
            request(self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId=storage_id))[
                0
            ],
            200,
        )
        path, method, body = command(storage_id, "", "DELETE")

        def deny_commit(operation, argument, *_):
            if operation == sqlite3.SQLITE_TRANSACTION and argument == "COMMIT":
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        connection = self.configuration_repository._connection
        connection.set_authorizer(deny_commit)
        try:
            status, receipt = request(self.api, path, method=method, body=body)
            self.assertEqual((status, receipt["state"]), (503, "UNRESOLVED"))
        finally:
            connection.set_authorizer(None)
        # A different request removes the same object; it is not the original evidence.
        winner = {**body, "submissionId": str(uuid4())}
        self.assertEqual(request(self.api, path, method=method, body=winner)[0], 200)
        self.assertIsNone(self.storage_of(storage_id))
        query = f"submissionId={body['submissionId']}"
        self.assertEqual(request(self.api, SUBMISSION_ROUTE, query=query)[1]["state"], "UNRESOLVED")
        status, receipt = request(self.api, path, method=method, body=body)
        self.assertEqual(
            (status, receipt["state"], receipt["failure"]["code"]),
            (404, "NOT_COMMITTED", "storage_not_found"),
        )

    def test_lifecycle_uses_its_activation_audit_if_publication_return_is_lost(self):
        storage_id = "committed-before-return"
        self.assertEqual(
            request(self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId=storage_id))[
                0
            ],
            200,
        )
        active = self.configuration.active()
        submission_id = str(uuid4())
        body = {
            "expectedRevisionId": active.revision_id,
            "expectedVersion": active.revision_sequence,
            "expectedDigest": active.digest,
            "submissionId": submission_id,
        }
        publish = self.configuration_repository.publish_revision_with_audit

        def lose_result(*args, **kwargs):
            publish(*args, **kwargs)
            raise OSError("fixture publication result unavailable after commit")

        with patch.object(
            self.configuration_repository, "publish_revision_with_audit", side_effect=lose_result
        ):
            status, receipt = request(
                self.api, f"{SAVE_ROUTE}/{storage_id}", method="DELETE", body=body
            )
        self.assertEqual((status, receipt["state"]), (200, "COMMITTED"))
        self.assertEqual(self.configuration.active().revision_id, receipt["revisionId"])
        self.assertEqual(
            request(self.api, SUBMISSION_ROUTE, query=f"submissionId={submission_id}"),
            (200, receipt),
        )
        self.assertIsNone(self.storage_of(storage_id))

    def test_remove_rejects_authority_captured_before_concurrent_edit(self) -> None:
        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(storageId="stale-remove", name="Spare Original"),
        )
        self.assertEqual(status, 200, created)
        stale = self.configuration.active()

        status, edited = request(
            self.api,
            f"{SAVE_ROUTE}/stale-remove",
            method="PUT",
            body=edit_body(
                self.form_identity("stale-remove"),
                "stale-remove",
                name="Spare Changed After Decision",
                rootPath=str(self.root / "source"),
            ),
        )
        self.assertEqual(status, 200, edited)

        status, rejected = request(
            self.api,
            f"{SAVE_ROUTE}/stale-remove",
            method="DELETE",
            body={
                "expectedRevisionId": stale.revision_id,
                "expectedVersion": stale.revision_sequence,
                "expectedDigest": stale.digest,
            },
        )
        self.assertEqual(status, 409, rejected)
        self.assertEqual(rejected["error"]["code"], "storage_remove_stale")
        self.assertEqual(self.storage_of("stale-remove")["name"], "Spare Changed After Decision")
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])

    def test_add_captures_open_time_authority_and_rejects_stale_or_missing_identity(self):
        reads_before = list(self.source.read_calls)
        status, authority = request(self.api, SAVE_ROUTE)
        self.assertEqual(status, 200, authority)
        self.assertEqual(authority["active"]["revisionId"], self.active.revision_id)
        self.assertEqual(self.source.read_calls, reads_before)
        stale = self.add_body(storageId="stale-add")
        winner = self.add_body(storageId="winner")
        status, result = request(self.api, SAVE_ROUTE, method="POST", body=winner)
        self.assertEqual(status, 200, result)
        active = self.configuration.active()
        count = len(self.configuration_repository.list_revisions())
        status, rejected = request(self.api, SAVE_ROUTE, method="POST", body=stale)
        self.assertEqual(status, 409, rejected)
        self.assertEqual(rejected["error"]["code"], "configuration_version_conflict")
        self.assertEqual(len(self.configuration_repository.list_revisions()), count)
        self.assertEqual(self.configuration.active().revision_id, active.revision_id)
        del stale["expectedDigest"]
        status, rejected = request(self.api, SAVE_ROUTE, method="POST", body=stale)
        self.assertEqual(status, 400, rejected)
        with self.assertRaises(ConfigurationVersionConflict):
            self.objects.save_storage(
                app_body(rootPath=str(self.root / "source")), actor="operator"
            )

    def test_absent_mount_and_missing_credentials_save_without_media_writes(self):
        marker = self.root / "source" / "keep.mkv"
        marker.write_bytes(b"unchanged media")
        status, saved = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(rootPath=str(self.root / "missing-mount")),
        )
        self.assertEqual(status, 200, saved)
        active = self.configuration.active()
        options = {
            "host": "nas.invalid",
            "share": "media",
            "usernameEnv": "MF_MISSING_STORAGE_USER",
            "passwordEnv": "MF_MISSING_STORAGE_SECRET",
        }
        candidate = self.add_body(
            storageId="remote-new",
            type="smb",
            rootPath="media",
            options=options,
        )
        with patch.dict(os.environ, {"MF_MISSING_STORAGE_SECRET": ""}):
            os.environ.pop("MF_MISSING_STORAGE_USER", None)
            with (
                patch.object(os.environ, "get", wraps=os.environ.get) as lookup,
                patch.object(self.api._configuration_objects, "storage_check") as probe,
            ):
                status, saved = request(self.api, SAVE_ROUTE, method="POST", body=candidate)
            self.assertEqual(status, 200, saved)
            self.assertEqual(saved["storage"]["secretReadiness"], [])
            self.assertNotEqual(saved["active"]["revisionId"], active.revision_id)
            self.assertFalse(
                {call.args[0] for call in lookup.call_args_list}
                & {options["usernameEnv"], options["passwordEnv"]}
            )
            probe.assert_not_called()
            status, readback = request(self.api, f"{SAVE_ROUTE}/remote-new/edit")
            self.assertEqual(status, 200, readback)
            self.assertEqual(readback["active"], saved["active"])
            self.assertEqual(
                [entry["state"] for entry in readback["storage"]["secretReadiness"]],
                ["UNSET", "UNSET"],
            )
        self.assertEqual(self.source.read_calls + self.target.read_calls, [])
        self.assertEqual(self.source.mutations + self.target.mutations, [])
        self.assertEqual(marker.read_bytes(), b"unchanged media")
        self.assertFalse((self.root / "missing-mount").exists())

    def test_edit_rejects_null_unsupported_option(self):
        status, rejected = request(
            self.api,
            f"{SAVE_ROUTE}/source-storage",
            method="PUT",
            body=edit_body(
                self.form_identity("source-storage"),
                "source-storage",
                rootPath=str(self.root / "source"),
                options={"password": None},
            ),
        )
        self.assertEqual(status, 400, rejected)
        self.assertEqual(self.configuration.active().revision_id, self.active.revision_id)

    def test_revision_object_api_rejects_an_older_active_with_same_document_version(self):
        for storage_id in ("first", "winner"):
            status, result = request(
                self.api, SAVE_ROUTE, method="POST", body=self.add_body(storageId=storage_id)
            )
            self.assertEqual(status, 200, result)
            if storage_id == "first":
                first = result["active"]
        winner = self.configuration.active()
        self.assertEqual(first["version"], winner.version)
        value = {
            "id": "first",
            "name": "Updated by object API",
            "type": "local",
            "rootPath": str(self.root / "still-missing"),
        }
        with patch.object(self.api._configuration_objects, "storage_check") as probe:
            status, result = request(
                self.api,
                f"/api/configuration/revisions/{first['revisionId']}/objects/storages/first",
                method="PUT",
                body={"expectedVersion": first["version"], "object": value},
            )
            self.assertEqual(status, 409, result)
            self.assertEqual(result["error"]["code"], "configuration_version_conflict")
            self.assertEqual(self.configuration.active(), winner)

            status, result = request(
                self.api,
                f"/api/configuration/revisions/{winner.revision_id}/objects/storages/first",
                method="PUT",
                body={"expectedVersion": winner.version, "object": value},
            )
            self.assertEqual(status, 200, result)
            probe.assert_not_called()
        self.assertEqual(self.storage_of("first")["rootPath"], value["rootPath"])
        self.assertEqual(self.api._runtime_binding.snapshot_id, result["revisionId"])
        self.assertIsNotNone(self.storage_of("winner"))

    def test_missing_smb_credentials_do_not_block_copy_toggle_or_library_rebinding(self):
        username_env = "MF_TASK635_COPY_USER"
        password_env = "MF_TASK635_COPY_PASSWORD"
        options = {
            "host": "nas.invalid",
            "share": "media",
            "usernameEnv": username_env,
            "passwordEnv": password_env,
        }

        def save(route, method, body):
            with (
                patch.object(os.environ, "get", wraps=os.environ.get) as lookup,
                patch.object(self.api._configuration_objects, "storage_check") as probe,
            ):
                status, result = request(self.api, route, method=method, body=body)
            self.assertFalse(
                {call.args[0] for call in lookup.call_args_list} & {username_env, password_env}
            )
            probe.assert_not_called()
            return status, result

        with patch.dict(os.environ):
            os.environ.pop(username_env, None)
            os.environ[password_env] = ""
            status, result = save(
                SAVE_ROUTE,
                "POST",
                self.add_body(
                    storageId="offline-smb",
                    type="smb",
                    rootPath="media",
                    options=options,
                ),
            )
            self.assertEqual(status, 200, result)
            self.assertEqual(self.storage_of("offline-smb")["options"]["passwordEnv"], password_env)

            def authority():
                active = self.configuration.active()
                return {
                    "expectedRevisionId": active.revision_id,
                    "expectedVersion": active.revision_sequence,
                    "expectedDigest": active.digest,
                }

            status, result = save(
                f"{SAVE_ROUTE}/offline-smb/copy",
                "POST",
                {
                    **authority(),
                    "candidate": add_body(
                        storageId="disabled-copy",
                        type="smb",
                        rootPath="media",
                        enabled=False,
                        options=options,
                    ),
                },
            )
            self.assertEqual(status, 200, result)
            self.assertFalse(self.storage_of("disabled-copy")["enabled"])
            for route, key, library in (
                (
                    "/api/resource-libraries/source",
                    "resourceLibrary",
                    {"resourceLibraryId": "source", "storagePath": "incoming"},
                ),
                (
                    "/api/media-libraries/movies",
                    "mediaLibrary",
                    {"mediaLibraryId": "movies", "rootPath": "Movies"},
                ),
            ):
                proposal = {
                    **authority(),
                    **library,
                    "name": "Rebound library",
                    "storageId": "disabled-copy",
                    "enabled": True,
                }
                initial = self.configuration.active()
                status, rejected = save(route, "PUT", proposal)
                self.assertEqual(status, 409, rejected)
                self.assertEqual(self.configuration.active(), initial)
                proposal["storageId"] = "offline-smb"
                status, result = save(route, "PUT", proposal)
                self.assertEqual(status, 200, result)
                status, readback = request(self.api, f"{route}/edit")
                self.assertEqual(status, 200, readback)
                self.assertEqual(readback[key]["storageId"], "offline-smb")
                self.assertEqual(readback["active"], result["active"])

            status, result = save(
                f"{SAVE_ROUTE}/disabled-copy/enable",
                "POST",
                {**authority(), "enabled": True},
            )
            self.assertEqual(status, 200, result)
            self.assertTrue(self.storage_of("disabled-copy")["enabled"])

            status, result = save(
                f"{SAVE_ROUTE}/disabled-copy/disable",
                "POST",
                {**authority(), "enabled": False},
            )
            self.assertEqual(status, 200, result)
            status, result = save(
                f"{SAVE_ROUTE}/disabled-copy",
                "DELETE",
                authority(),
            )
            self.assertEqual(status, 200, result)
            self.assertEqual(self.source.read_calls + self.target.read_calls, [])
            self.assertEqual(self.source.mutations + self.target.mutations, [])
            self.assertEqual(self.api._repository.list_tasks(), ())
            self.assertEqual(self.api._repository.list_deliveries(), ())

    def test_storage_save_command_is_stale_safe_at_application_boundary(self) -> None:
        stale_revision = self.configuration.active()
        saved = self.objects.save_storage(
            app_body(
                id="app-boundary",
                name="App Boundary",
                rootPath=str(self.root / "source"),
            ),
            actor="operator",
            expected_revision_id=stale_revision.revision_id,
            expected_version=stale_revision.revision_sequence,
            expected_digest=stale_revision.digest,
        )
        self.assertEqual(saved.revision_id, self.configuration.active().revision_id)
        with self.assertRaises(ConfigurationVersionConflict):
            self.objects.save_storage(
                app_body(
                    id="app-boundary",
                    name="App Boundary Stale",
                    rootPath=str(self.root / "source"),
                ),
                actor="operator",
                edit=True,
                expected_revision_id=stale_revision.revision_id,
                expected_version=stale_revision.revision_sequence,
                expected_digest=stale_revision.digest,
            )
        self.assertEqual(self.storage_of("app-boundary")["name"], "App Boundary")
        with self.assertRaises(ValueError):
            self.objects.save_storage({"id": "x", "name": "X"}, actor="operator")
        with self.assertRaises(ValueError):
            self.objects.save_storage(
                app_body(notes="Storage has no notes field"), actor="operator"
            )

    def test_provider_root_survives_checked_save_inventory_detail_and_edit(self) -> None:
        """A provider-valid empty root completes the whole typed round trip.

        OpenList resolves both ``""`` and ``/`` to its service root, so an
        unreferenced disabled object with an empty root is a supported
        configuration rather than a malformed one. This drives the real
        application/API projection through Add, checked Save, the refreshed
        full inventory, the detail view and a prefilled Edit, and proves the
        stored root is preserved byte for byte at every step. It uses the real
        managed Active runtime and real Local adapters, not a hand-authored
        frontend payload.
        """

        self.objects._storage_adapters["openlist-empty-root"] = ZeroMutationStorage(
            "openlist-empty-root"
        )
        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="openlist-empty-root",
                name="OpenList root",
                type="openlist",
                # The empty string is the provider service root, not a missing
                # value, and is deliberately different from an explicit "/".
                rootPath="",
                readOnly=True,
                enabled=False,
                options={
                    "baseUrl": "https://openlist.example",
                    "tokenEnv": "MF_OPENLIST_TOKEN",
                },
            ),
        )
        self.assertEqual(status, 200, created)
        self.assertEqual(created["storage"]["rootPath"], "")
        self.assertEqual(created["sideEffects"], "configuration_only")
        self.assertFalse(created["storage"]["enabled"])
        # The stored configuration is exactly what was submitted; nothing was
        # silently rewritten to "/" or dropped.
        self.assertEqual(self.storage_of("openlist-empty-root")["rootPath"], "")

        # The refreshed full inventory keeps the object beside the other valid
        # entries instead of dropping the row.
        status, inventory = request(self.api, INVENTORY_ROUTE)
        self.assertEqual(status, 200, inventory)
        self.assertTrue(inventory["available"], inventory)
        by_id = {item["id"]: item for item in inventory["items"]}
        self.assertIn("openlist-empty-root", by_id)
        # The remote location keeps the provider-relative root exactly. The
        # OpenList service URL is an approved deployment coordinate the
        # projection allowlists; either way the root is the stored empty value.
        location = by_id["openlist-empty-root"]["location"]
        self.assertEqual(location["kind"], "remote")
        self.assertEqual(location["rootPath"], "")
        # The already-existing valid entries are still readable.
        self.assertIn("source-storage", by_id)
        self.assertEqual(
            by_id["source-storage"]["location"],
            {"kind": "local", "rootPath": str(self.root / "source")},
        )
        self.assert_no_secret_values(inventory)

        # Detail binds the same empty root to the exact Active configuration.
        status, detail = request(
            self.api,
            "/api/operations/storage-management/storage/openlist-empty-root",
        )
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["storage"]["location"]["rootPath"], "")
        self.assertEqual(
            detail["activeConfiguration"]["revisionId"],
            inventory["active"]["revisionId"],
        )
        self.assert_no_secret_values(detail)

        # A prefilled Edit carries the stored value forward instead of guessing
        # a substitute root, so reopening and saving keeps the same object.
        status, projection = request(self.api, f"{SAVE_ROUTE}/openlist-empty-root/edit")
        self.assertEqual(status, 200, projection)
        self.assertEqual(projection["storage"]["rootPath"], "")
        stored = projection["storage"]
        status, updated = request(
            self.api,
            f"{SAVE_ROUTE}/openlist-empty-root",
            method="PUT",
            body={
                # The typed edit candidate carries the immutable Storage ID the
                # form opened, not the projection's object field name.
                "storageId": stored["id"],
                "name": stored["name"],
                "type": stored["type"],
                "rootPath": stored["rootPath"],
                "readOnly": stored["readOnly"],
                "enabled": stored["enabled"],
                "options": stored["options"],
                "expectedRevisionId": projection["active"]["revisionId"],
                "expectedVersion": projection["active"]["revisionSequence"],
                "expectedDigest": projection["active"]["digest"],
            },
        )
        self.assertEqual(status, 200, updated)
        self.assertEqual(updated["storage"]["rootPath"], "")
        self.assertEqual(self.storage_of("openlist-empty-root")["rootPath"], "")

        # No media content, Storage mutation or workflow work happened.
        self.assertEqual(self.source.mutations, [])
        self.assertEqual(self.target.mutations, [])

    def test_slash_provider_root_and_local_confinement_are_unchanged(self) -> None:
        """Accepting the empty root does not widen any other root rule.

        An explicit ``/`` is the same OpenList service root and still saves, an
        empty *Local* root is still rejected by confinement, an oversized or
        traversing remote root is still rejected, and no row is silently
        omitted from the inventory when a candidate is refused.
        """

        self.objects._storage_adapters["openlist-slash-root"] = ZeroMutationStorage(
            "openlist-slash-root"
        )
        status, created = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="openlist-slash-root",
                name="OpenList slash",
                type="openlist",
                rootPath="/",
                readOnly=True,
                enabled=False,
                options={
                    "baseUrl": "https://openlist.example",
                    "tokenEnv": "MF_OPENLIST_TOKEN",
                },
            ),
        )
        self.assertEqual(status, 200, created)
        # The stored `/` is preserved exactly, so it stays distinguishable from
        # the empty provider root in the projection.
        self.assertEqual(self.storage_of("openlist-slash-root")["rootPath"], "/")
        status, inventory = request(self.api, INVENTORY_ROUTE)
        by_id = {item["id"]: item for item in inventory["items"]}
        self.assertEqual(by_id["openlist-slash-root"]["location"]["rootPath"], "/")

        before = self.configuration.active().revision_id
        # Local confinement is unchanged: an empty Local root names no
        # directory inside the execution environment and stays refused.
        status, rejected = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="local-empty-root",
                name="Local empty",
                type="local",
                rootPath="",
            ),
        )
        self.assertEqual(status, 400, rejected)
        # A traversing remote root is still refused by the domain validator.
        status, rejected = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="openlist-escape",
                name="OpenList escape",
                type="openlist",
                rootPath="../etc",
                enabled=False,
                options={
                    "baseUrl": "https://openlist.example",
                    "tokenEnv": "MF_OPENLIST_TOKEN",
                },
            ),
        )
        self.assertEqual(status, 400, rejected)
        # An oversized root is still refused rather than truncated.
        status, rejected = request(
            self.api,
            SAVE_ROUTE,
            method="POST",
            body=self.add_body(
                storageId="openlist-oversized",
                name="OpenList oversized",
                type="openlist",
                rootPath="m" * 5000,
                enabled=False,
                options={
                    "baseUrl": "https://openlist.example",
                    "tokenEnv": "MF_OPENLIST_TOKEN",
                },
            ),
        )
        self.assertEqual(status, 400, rejected)
        # Every refused candidate left the previous Active and the inventory
        # untouched, with no row silently removed.
        self.assertEqual(self.configuration.active().revision_id, before)
        status, inventory = request(self.api, INVENTORY_ROUTE)
        self.assertEqual(status, 200, inventory)
        ids = {item["id"] for item in inventory["items"]}
        self.assertNotIn("local-empty-root", ids)
        self.assertNotIn("openlist-escape", ids)
        self.assertIn("openlist-slash-root", ids)
        self.assertIn("source-storage", ids)


if __name__ == "__main__":
    unittest.main()
