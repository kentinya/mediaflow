from __future__ import annotations

import io
import json
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.organizer import OrganizerExecutor
from mediaflow.domain.configuration_management import (
    ConfigurationDestinationPrecheckStatus,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.storage import StorageCapabilities, StorageEntry, StorageEntryType
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_configuration_objects import example_document


def request(
    api: MediaFlowApi,
    url: str,
    *,
    method: str = "GET",
    body: object | None = None,
    token: str = "admin-token",
):
    """WSGI request helper that routes query strings like the real server."""

    split = urlsplit(url)
    payload = b"" if body is None else json.dumps(body).encode("utf-8")
    statuses: list[str] = []
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": split.path,
        "QUERY_STRING": split.query,
        "CONTENT_LENGTH": str(len(payload)),
        "wsgi.input": io.BytesIO(payload),
        "REMOTE_ADDR": "127.0.0.1",
        "HTTP_AUTHORIZATION": f"Bearer {token}",
    }
    result = b"".join(api(environ, lambda status, headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(result)


def _removal_confirmation(preview: dict) -> dict[str, object]:
    """The exact previewed Active revision identity bound to one confirmation."""

    active = preview["active"]
    return {
        "expectedRevisionId": active["revisionId"],
        "expectedVersion": active["version"],
        "expectedDigest": active["digest"],
        "expectedLibraryId": preview["resourceLibrary"]["id"],
    }


def _unreference_source(document: dict[str, object]) -> None:
    """Point every recognition rule at a different library ID."""

    for configuration in document["recognitionConfigurations"]:
        for group in configuration["matches"]:
            for child in group["condition"].get("children", []):
                if child.get("field") == "resource_library_id" and child.get("value") == "source":
                    child["value"] = "another-library"


class MutationFreeStorage:
    """A provider-neutral fake that refuses every mutating Storage call."""

    def __init__(self, storage_id: str, *, read_only: bool = False) -> None:
        self.storage_id = storage_id
        self.name = storage_id
        self.read_only = read_only
        self.mutations: list[str] = []
        self.capabilities = StorageCapabilities()

    def stat(self, path: str) -> StorageEntry:
        return StorageEntry(Path(path).name, path, StorageEntryType.DIRECTORY, 0, datetime.now(UTC))

    def list(self, path: str):
        return ()

    def exists(self, path: str) -> bool:
        return True

    def read(self, path: str):
        return io.BytesIO(b"")

    def write(self, *args, **kwargs):
        self.mutations.append("write")
        raise AssertionError("this journey must not write Storage")

    def create_directory(self, *args, **kwargs):
        self.mutations.append("create_directory")
        raise AssertionError("this journey must not create Storage directories")

    def move(self, *args, **kwargs):
        self.mutations.append("move")
        raise AssertionError("this journey must not move Storage entries")

    def copy(self, *args, **kwargs):
        self.mutations.append("copy")
        raise AssertionError("this journey must not copy Storage entries")

    def delete(self, *args, **kwargs):
        self.mutations.append("delete")
        raise AssertionError("this journey must not delete Storage entries")

    def hard_link(self, *args, **kwargs):
        self.mutations.append("hard_link")
        raise AssertionError("this journey must not hard-link Storage entries")

    def soft_link(self, *args, **kwargs):
        self.mutations.append("soft_link")
        raise AssertionError("this journey must not soft-link Storage entries")


class ResourceLibraryRemovalTests(unittest.TestCase):
    """Application and API evidence for the Files direct command journey."""

    def _document(self, root: Path) -> dict[str, object]:
        document = example_document()
        document["persistence"]["databasePath"] = str(root / "configuration.sqlite3")
        document["storages"][0]["rootPath"] = str(root / "source")
        document["storages"][1]["rootPath"] = str(root / "target")
        document["resourceLibraries"][0]["storagePath"] = ""
        document["mediaLibraries"][0]["rootPath"] = "Movies"
        return document

    def _activate(
        self,
        root: Path,
        *,
        storage_adapters=None,
        document_overrides=None,
    ):
        document = self._document(root)
        if document_overrides is not None:
            document_overrides(document)
        (root / "source").mkdir(parents=True, exist_ok=True)
        (root / "target" / "Movies").mkdir(parents=True, exist_ok=True)
        configuration_repository = SQLiteConfigurationRepository(root / "configuration.sqlite3")
        self.addCleanup(configuration_repository.close)
        service = ManagedConfigurationService(
            configuration_repository,
            bootstrap_database_path=str(root / "configuration.sqlite3"),
        )
        objects = ConfigurationObjectService(
            service,
            storage_adapters=storage_adapters,
            storage_browser_cursor_secret="direct-files-test-secret",
        )
        draft = service.import_draft(document, actor="operator")
        validated = service.validate(draft.revision_id, actor="operator")
        for storage_id in ("source-storage", "media-target"):
            evidence = objects.storage_check(
                validated.revision_id,
                storage_id=storage_id,
                expected_version=validated.version,
                expected_digest=validated.digest,
                actor="operator",
            )
            self.assertEqual(evidence.status, ConfigurationStorageCheckStatus.PASSED)
        strategy = objects.recognition_strategy_test(
            validated.revision_id,
            expected_version=validated.version,
            expected_digest=validated.digest,
            actor="operator",
            resource_library_id="source",
            synthetic_path="Example.Movie.2024.1080p.mkv",
        )
        self.assertEqual(strategy.status, ConfigurationStrategyTestStatus.COMPLETED)
        destination = objects.destination_precheck(
            validated.revision_id,
            expected_version=validated.version,
            expected_digest=validated.digest,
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
        self.assertEqual(destination.status, ConfigurationDestinationPrecheckStatus.COMPLETED)
        active = objects.activate_checked(
            validated.revision_id,
            expected_version=validated.version,
            actor="operator",
        )
        runtime_repository = SQLiteTaskRepository(root / "runtime.sqlite3")
        self.addCleanup(runtime_repository.close)
        api = MediaFlowApi(
            runtime_repository,
            principals=(
                ResolvedApiPrincipal("admin", "admin-token", frozenset(ApiPermission)),
                ResolvedApiPrincipal("viewer", "viewer-token", frozenset({ApiPermission.READ})),
            ),
            configuration_service=service,
            bootstrap_document=document,
            storage_adapters=storage_adapters,
            storage_browser_cursor_secret="direct-files-test-secret",
        )
        return api, objects, active, runtime_repository

    def _save_library(self, api, library_id: str, *, storage_id: str = "source-storage"):
        status, body = request(
            api,
            "/api/resource-libraries",
            method="POST",
            body={
                "resourceLibraryId": library_id,
                "name": f"Library {library_id}",
                "enabled": True,
                "storageId": storage_id,
                "storagePath": f"incoming/{library_id}",
            },
        )
        self.assertEqual(status, 200, body)
        return body

    def test_retired_file_apis_are_not_found_for_both_library_kinds(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, runtime = self._activate(root)
            before = self._tree_bytes(root / "source")
            for library_kind in ("resource-libraries", "media-libraries"):
                library = f"/api/{library_kind}/source"
                for method, suffix in (
                    ("POST", "/files/commands"),
                    ("POST", "/files/transfers"),
                    ("GET", "/files/transfers/old-task"),
                    ("GET", "/files/deletes/old-task"),
                    ("GET", "/files/rename-evidence?path=keep.txt"),
                    ("GET", "/files/text?path=keep.txt"),
                    ("GET", "/files/delete-impact?path=keep.txt"),
                    ("GET", "/files/transfer-impact?path=keep.txt"),
                    ("GET", "/files/operations/old-task"),
                    ("GET", "/file-operations"),
                ):
                    with self.subTest(library_kind=library_kind, suffix=suffix):
                        status, body = request(api, library + suffix, method=method)
                        self.assertEqual(status, 404, body)
                        self.assertEqual(body["error"]["code"], "not_found")
                status, body = request(api, f"/api/{library_kind}/operation-origins")
                self.assertEqual(status, 404, body)
            status, body = request(api, "/api/files/operation-origin/old-task")
            self.assertEqual(status, 404, body)
            self.assertEqual(runtime.list_tasks(), ())
            self.assertEqual(self._tree_bytes(root / "source"), before)

    def test_removal_preview_reports_references_without_mutation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(root)
            status, body = request(
                api,
                "/api/resource-libraries/source/removal-preview",
            )
            self.assertEqual(status, 200, body)
            self.assertEqual(body["resourceLibrary"]["id"], "source")
            self.assertEqual(body["storage"]["id"], "source-storage")
            self.assertGreaterEqual(body["references"]["total"], 1)
            self.assertEqual(body["sideEffects"], "none")

    def test_referenced_library_cannot_be_removed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(root)
            (root / "source" / "keep.txt").write_text("keep", encoding="utf-8")
            status, preview = request(
                api,
                "/api/resource-libraries/source/removal-preview",
            )
            self.assertEqual(status, 200, preview)
            status, body = request(
                api,
                "/api/resource-libraries/source",
                method="DELETE",
                body=_removal_confirmation(preview),
            )
            self.assertEqual(status, 409, body)
            self.assertEqual(body["error"]["code"], "configuration_object_referenced")
            self.assertGreaterEqual(body["error"]["details"]["referenceCount"], 1)
            self.assertTrue((root / "source" / "keep.txt").exists())
            status, libraries = request(
                api,
                "/api/resource-libraries/files",
            )
            self.assertEqual(status, 200)
            self.assertEqual(libraries["total"], 1)

    def test_unreferenced_removal_publishes_successor_and_keeps_storage(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(
                root,
                document_overrides=_unreference_source,
            )
            self._save_library(api, "second")
            (root / "source" / "movie.mkv").write_bytes(b"\x00mkv-bytes")
            (root / "source" / "nested").mkdir()
            (root / "source" / "nested" / "deep.txt").write_text("deep", encoding="utf-8")
            before = self._tree_bytes(root / "source")
            status, preview = request(
                api,
                "/api/resource-libraries/second/removal-preview",
            )
            self.assertEqual(status, 200, preview)
            status, body = request(
                api,
                "/api/resource-libraries/second",
                method="DELETE",
                body=_removal_confirmation(preview),
            )
            self.assertEqual(status, 200, body)
            self.assertEqual(body["removed"]["id"], "second")
            self.assertEqual(body["sideEffects"], "configuration_only")
            self.assertEqual(self._tree_bytes(root / "source"), before)
            status, libraries = request(api, "/api/resource-libraries/files")
            self.assertEqual(status, 200)
            self.assertEqual([item["id"] for item in libraries["items"]], ["source"])
            status, browse = request(api, "/api/resource-libraries/source/files?path=")
            self.assertEqual(status, 200, browse)
            self.assertEqual(browse["resourceLibrary"]["id"], "source")

    def test_removing_the_final_library_reaches_the_empty_state(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(
                root,
                document_overrides=_unreference_source,
            )
            (root / "source" / "still-here.txt").write_text("data", encoding="utf-8")
            before = self._tree_bytes(root / "source")
            status, preview = request(
                api,
                "/api/resource-libraries/source/removal-preview",
            )
            self.assertEqual(status, 200, preview)
            status, body = request(
                api,
                "/api/resource-libraries/source",
                method="DELETE",
                body=_removal_confirmation(preview),
            )
            self.assertEqual(status, 200, body)
            self.assertEqual(self._tree_bytes(root / "source"), before)
            status, libraries = request(api, "/api/resource-libraries/files")
            self.assertEqual(status, 200)
            self.assertEqual(libraries["items"], [])
            self.assertEqual(libraries["total"], 0)
            status, browse = request(api, "/api/resource-libraries/source/files?path=")
            self.assertEqual(status, 404)

    def test_removal_never_invokes_organizer_executor_or_storage_mutation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fake = MutationFreeStorage("source-storage")
            api, _objects, _active, _tasks = self._activate(
                root,
                storage_adapters={"source-storage": fake},
                document_overrides=_unreference_source,
            )
            with patch.object(OrganizerExecutor, "execute") as execute:
                status, preview = request(
                    api,
                    "/api/resource-libraries/source/removal-preview",
                )
                self.assertEqual(status, 200, preview)
                status, body = request(
                    api,
                    "/api/resource-libraries/source",
                    method="DELETE",
                    body=_removal_confirmation(preview),
                )
                self.assertEqual(status, 200, body)
                execute.assert_not_called()
            self.assertEqual(fake.mutations, [])

    def test_removal_requires_configuration_permissions(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(root)
            status, preview = request(
                api,
                "/api/resource-libraries/source/removal-preview",
            )
            self.assertEqual(status, 200, preview)
            status, body = request(
                api,
                "/api/resource-libraries/source",
                method="DELETE",
                token="viewer-token",
                body=_removal_confirmation(preview),
            )
            self.assertEqual(status, 403, body)
            self.assertEqual(body["error"]["code"], "forbidden")

    def test_missing_library_removal_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(root)
            self._save_library(api, "does-not-exist-target")
            status, preview = request(
                api,
                "/api/resource-libraries/source/removal-preview",
            )
            self.assertEqual(status, 200, preview)
            confirmation = _removal_confirmation(preview)
            confirmation["expectedLibraryId"] = "does-not-exist"
            status, body = request(
                api,
                "/api/resource-libraries/does-not-exist",
                method="DELETE",
                body=confirmation,
            )
            self.assertEqual(status, 404, body)
            self.assertEqual(body["error"]["code"], "resource_library_not_found")

    def test_stale_active_revision_refuses_removal(self) -> None:
        """A confirmation previewed against an older Active cannot remove."""

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(
                root,
                document_overrides=_unreference_source,
            )
            self._save_library(api, "second")
            self._save_library(api, "third")
            _status, preview = request(
                api,
                "/api/resource-libraries/third/removal-preview",
            )
            stale_confirmation = _removal_confirmation(preview)
            # The Active revision advances after the operator previewed.
            self._save_library(api, "fourth")
            status, body = request(
                api,
                "/api/resource-libraries/third",
                method="DELETE",
                body=stale_confirmation,
            )
            self.assertEqual(status, 409, body)
            self.assertEqual(body["error"]["code"], "resource_library_removal_stale")
            self.assertEqual(body["error"]["details"]["durableState"], "active_preserved")
            status, libraries = request(api, "/api/resource-libraries/files")
            self.assertEqual(status, 200)
            self.assertEqual(
                sorted(item["id"] for item in libraries["items"]),
                ["fourth", "second", "source", "third"],
            )

    def test_mismatched_library_identity_refuses_removal(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(
                root,
                document_overrides=_unreference_source,
            )
            self._save_library(api, "second")
            _status, preview = request(
                api,
                "/api/resource-libraries/second/removal-preview",
            )
            confirmation = _removal_confirmation(preview)
            confirmation["expectedLibraryId"] = "source"
            status, body = request(
                api,
                "/api/resource-libraries/second",
                method="DELETE",
                body=confirmation,
            )
            self.assertEqual(status, 409, body)
            self.assertEqual(body["error"]["code"], "resource_library_removal_stale")
            status, libraries = request(api, "/api/resource-libraries/files")
            self.assertEqual(status, 200)
            self.assertEqual(
                sorted(item["id"] for item in libraries["items"]),
                ["second", "source"],
            )

    def test_disabled_library_cannot_be_removed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(
                root,
                document_overrides=lambda doc: (
                    _unreference_source(doc),
                    doc["resourceLibraries"].append(
                        {
                            "id": "disabled-lib",
                            "name": "Disabled library",
                            "enabled": False,
                            "storageId": "source-storage",
                            "storagePath": "incoming/disabled",
                        }
                    ),
                ),
            )
            status, preview = request(
                api,
                "/api/resource-libraries/disabled-lib/removal-preview",
            )
            self.assertEqual(status, 200, preview)
            self.assertEqual(preview["resourceLibrary"]["enabled"], False)
            status, body = request(
                api,
                "/api/resource-libraries/disabled-lib",
                method="DELETE",
                body=_removal_confirmation(preview),
            )
            self.assertEqual(status, 409, body)
            self.assertEqual(body["error"]["code"], "resource_library_disabled")
            self.assertEqual(body["error"]["details"]["durableState"], "active_preserved")
            # The disabled library stays configured: the preview still resolves
            # it and still refuses removal.
            status, preview_again = request(
                api,
                "/api/resource-libraries/disabled-lib/removal-preview",
            )
            self.assertEqual(status, 200, preview_again)
            self.assertEqual(preview_again["resourceLibrary"]["enabled"], False)

    def test_removal_confirmation_requires_the_previewed_identity(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api, _objects, _active, _tasks = self._activate(
                root,
                document_overrides=_unreference_source,
            )
            self._save_library(api, "second")
            for incomplete in (
                {},
                {"expectedRevisionId": "r"},
                {
                    "expectedRevisionId": "r",
                    "expectedVersion": 1,
                    "expectedDigest": "d",
                },
            ):
                status, body = request(
                    api,
                    "/api/resource-libraries/second",
                    method="DELETE",
                    body=incomplete,
                )
                self.assertEqual(status, 400, body)
            status, libraries = request(api, "/api/resource-libraries/files")
            self.assertEqual(status, 200)
            self.assertEqual(
                sorted(item["id"] for item in libraries["items"]),
                ["second", "source"],
            )

    @staticmethod
    def _tree_bytes(base: Path) -> dict[str, bytes]:
        snapshot: dict[str, bytes] = {}
        for path in sorted(base.rglob("*")):
            relative = str(path.relative_to(base))
            snapshot[relative] = path.read_bytes() if path.is_file() else b"<dir>"
        return snapshot


if __name__ == "__main__":
    unittest.main()
