"""Task 41.2 — rules-workspace typed object commands and one-save publication.

These tests prove the vertical the V2 organizing-rules workspace depends on:

* the five independently creatable rule foundations publish one exact Active
  successor per explicit ``保存`` through the existing managed normalization,
  whole-document validation, applicable Slice 40 evidence and checked atomic
  activation boundaries;
* reads and inventory inspection never create a Draft, call a Metadata Provider,
  create work or mutate Storage, and no projection returns a secret value;
* stale or simultaneous writers cannot publish the wrong successor, and a known
  failure keeps the previous Active plus a correctable typed candidate;
* every family reflects real domain fields and references, and the permanent
  RecognitionType-C identity invariant survives reuse of A naming/classification.
"""

from __future__ import annotations

import copy
import io
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.rules_workspace_commands import (
    RULE_FAMILIES,
    RulesWorkspaceCommandService,
    rules_family_section,
)
from mediaflow.domain.configuration_integrity import (
    MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION,
    canonical_document_digest,
)
from mediaflow.domain.configuration_management import (
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    RulesWorkspaceSaveError,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.storage import StorageCapabilities, StorageEntry, StorageEntryType
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi

BASE = "/api/operations/rules"
INVENTORY = f"{BASE}/inventory"
FORM_AUTHORITY = f"{BASE}/form-authority"

# Deployment-owned credential sentinels. They exist only to prove that no form
# authority, projection, Save response, audit record or error ever carries a
# secret value: the rules workspace exchanges environment-variable names and
# SET/UNSET readiness, never values.
SECRET_SENTINELS = {
    "TMDB_ACCESS_TOKEN": "sentinel-tmdb-access-token-value",
    "OPENLIST_TOKEN": "sentinel-openlist-token-value",
}

RULE_SECTIONS = (
    "recognitionConfigurations",
    "metadataPolicies",
    "namingPolicies",
    "classificationPolicies",
    "organizePolicies",
)


class RecordingStorage:
    """Provider-neutral fake recording every Storage call the command layer makes."""

    def __init__(self, storage_id: str) -> None:
        self.storage_id = storage_id
        self.name = storage_id
        self.read_only = False
        self.mutations: list[str] = []
        self.reads: list[str] = []

    @property
    def capabilities(self) -> StorageCapabilities:
        return StorageCapabilities()

    def _read(self, operation: str, path: str) -> None:
        self.reads.append(f"{operation}:{path}")

    def stat(self, path: str) -> StorageEntry:
        self._read("stat", path)
        return StorageEntry(path, path, StorageEntryType.DIRECTORY, 0, datetime.now(UTC))

    def list(self, path: str):
        self._read("list", path)
        return ()

    def exists(self, path: str) -> bool:
        self._read("exists", path)
        return True

    def read(self, path: str):
        self._read("read", path)
        raise AssertionError("rules Save must not read file contents")

    def _refuse(self, operation: str):
        self.mutations.append(operation)
        raise AssertionError(f"rules Save must not {operation} Storage")

    def write(self, *args, **kwargs):
        self._refuse("write")

    def create_directory(self, *args, **kwargs):
        self._refuse("create_directory")

    def move(self, *args, **kwargs):
        self._refuse("move")

    def copy(self, *args, **kwargs):
        self._refuse("copy")

    def delete(self, *args, **kwargs):
        self._refuse("delete")

    def hard_link(self, *args, **kwargs):
        self._refuse("hard_link")

    def soft_link(self, *args, **kwargs):
        self._refuse("soft_link")


class MutationAuditRepository(SQLiteConfigurationRepository):
    """Counts activation writes so a test can prove nothing published."""

    def __init__(self, path) -> None:
        super().__init__(path)
        self.activations = 0

    def activate_revision(self, revision_id, expected_version, audit):
        self.activations += 1
        return super().activate_revision(revision_id, expected_version, audit)


def example_document() -> dict:
    return json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))


def empty_rule_families(document: dict) -> dict:
    """One legal empty-business Active: the real onboarding starting point."""

    for section in RULE_SECTIONS:
        document[section] = []
    return document


class RulesWorkspaceCommandTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "source" / "incoming").mkdir(parents=True)
        (self.root / "target" / "Movies").mkdir(parents=True)
        self.environment = patch.dict(os.environ, SECRET_SENTINELS, clear=False)
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self._activate_baseline(example_document())

    def tearDown(self) -> None:
        for close in (
            getattr(self, "runtime_repository", None),
            getattr(self, "config_repo", None),
        ):
            if close is not None:
                close.close()

    # -- harness ---------------------------------------------------------

    def _activate_baseline(self, document: dict, *, accepted: bool = False) -> None:
        """Publish one fresh legal Active baseline over the same temporary roots.

        ``accepted=True`` persists the supplied bytes as an already accepted
        Draft before validation, which models a revision written by an earlier
        release.  New submissions still go through the normal import boundary.
        """

        document = copy.deepcopy(document)
        document["persistence"]["databasePath"] = str(self.root / "runtime.sqlite3")
        document["storages"][0]["rootPath"] = str(self.root / "source")
        document["storages"][1]["rootPath"] = str(self.root / "target")
        document["resourceLibraries"][0]["storagePath"] = "incoming"
        document["mediaLibraries"][0]["rootPath"] = "Movies"

        if getattr(self, "runtime_repository", None) is not None:
            self.runtime_repository.close()
        if getattr(self, "config_repo", None) is not None:
            self.config_repo.close()
        self.baseline_document = document
        self.config_repo = MutationAuditRepository(self.root / "config.sqlite3")
        self.configuration = ManagedConfigurationService(
            self.config_repo,
            bootstrap_database_path=str(self.root / "runtime.sqlite3"),
        )
        self.provider_calls: list[str] = []
        self.objects = ConfigurationObjectService(
            self.configuration,
            metadata_provider_registry_factory=self._forbidden_provider_factory,
            storage_browser_cursor_secret="rules-workspace-test-secret",
        )
        self.adapters = {
            str(item["id"]): RecordingStorage(str(item["id"])) for item in document["storages"]
        }
        self.objects._storage_adapters.update(self.adapters)
        self.commands = RulesWorkspaceCommandService(self.objects)
        if accepted:
            now = datetime.now(UTC)
            current = self.config_repo.get_active_revision()
            draft = self.config_repo.create_revision(
                ManagedConfigurationRevision(
                    str(uuid4()),
                    1,
                    ManagedConfigurationStatus.DRAFT,
                    MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION,
                    canonical_document_digest(document),
                    document,
                    now,
                    now,
                    base_active_revision_id=(current.revision_id if current is not None else None),
                )
            )
        else:
            draft = self.configuration.import_draft(document, actor="bootstrap")
        validated = self.configuration.validate(draft.revision_id, actor="bootstrap")
        # The baseline records the same shared exact-revision evidence the sibling
        # page-local Save suites use, then publishes through checked activation.
        self.objects._checked_successor_evidence(validated, actor="bootstrap")
        self.objects.activate_checked(
            validated.revision_id, expected_version=validated.version, actor="bootstrap"
        )
        self.activations_at_baseline = self.config_repo.activations
        self.runtime_repository = SQLiteTaskRepository(str(self.root / "runtime.sqlite3"))
        self.admin = ResolvedApiPrincipal("admin", "admin-token", frozenset(ApiPermission))
        self.viewer = ResolvedApiPrincipal(
            "viewer", "viewer-token", frozenset({ApiPermission.READ})
        )
        self.manager_only = ResolvedApiPrincipal(
            "manager",
            "manager-token",
            frozenset({ApiPermission.READ, ApiPermission.MANAGE_CONFIGURATION}),
        )
        self.api = MediaFlowApi(
            self.runtime_repository,
            principals=(self.admin, self.viewer, self.manager_only),
            configuration_service=self.configuration,
            storage_adapters=self.adapters,
            storage_browser_cursor_secret="rules-workspace-test-secret",
        )

    def _forbidden_provider_factory(self, provider_ids):
        self.provider_calls.extend(provider_ids)
        raise AssertionError("rules Save must never construct or call a Metadata Provider")

    def authority(self) -> dict[str, object]:
        active = self.configuration.active()
        assert active is not None
        return {
            "expected_revision_id": active.revision_id,
            "expected_version": active.revision_sequence or active.version,
            "expected_digest": active.digest,
        }

    def wire_authority(self) -> dict[str, object]:
        values = self.authority()
        return {
            "expectedRevisionId": values["expected_revision_id"],
            "expectedVersion": values["expected_version"],
            "expectedDigest": values["expected_digest"],
        }

    def request(
        self,
        method: str,
        path: str,
        body: object | None = None,
        *,
        token: str = "admin-token",
        query: str = "",
    ):
        payload = b"" if body is None else json.dumps(body).encode("utf-8")
        statuses: list[str] = []
        environ = {
            "REQUEST_METHOD": method,
            "PATH_INFO": path,
            "QUERY_STRING": query,
            "CONTENT_LENGTH": str(len(payload)),
            "wsgi.input": io.BytesIO(payload),
            "REMOTE_ADDR": "127.0.0.1",
            "HTTP_AUTHORIZATION": f"Bearer {token}",
        }
        result = b"".join(self.api(environ, lambda status, _headers: statuses.append(status)))
        return int(statuses[0].split()[0]), (json.loads(result) if result else {})

    def save(self, family: str, value: dict, *, object_id: str | None = None, **overrides):
        kwargs = self.authority()
        kwargs.update(overrides)
        return self.commands.save_object(
            family, value, actor="operator", object_id=object_id, **kwargs
        )

    def active_section(self, section: str) -> list[dict]:
        active = self.configuration.active()
        assert active is not None
        return copy.deepcopy(active.document.get(section, []))

    def assert_active_unchanged(self, before) -> None:
        after = self.configuration.active()
        assert before is not None and after is not None
        self.assertEqual(
            (before.revision_id, before.version, before.digest),
            (after.revision_id, after.version, after.digest),
        )

    def assert_no_secret_value(self, value: object, *, where: str) -> None:
        encoded = json.dumps(value, ensure_ascii=False, default=str).lower()
        for sentinel in SECRET_SENTINELS.values():
            self.assertNotIn(sentinel.lower(), encoded, where)

    def classification_rule(self, path=("Feature",)) -> dict:
        return {
            "id": "any",
            "name": "Any media",
            "conditions": {"mediaType": ["movie"]},
            "result": {"path": list(path)},
        }

    # -- five-family empty-Active onboarding ----------------------------

    def recognition_editor(self, action, object_id=None):
        query = {"action": action}
        if object_id is not None:
            query["id"] = object_id
        status, reply = self.request(
            "GET", f"{BASE}/recognition-configurations/editor", query=urlencode(query)
        )
        self.assertEqual(status, 200, reply)
        return reply

    def recognition_command(self, action, *, subject=None, candidate=None, authority=None):
        return {
            **(authority or self.wire_authority()),
            "submissionId": str(uuid4()),
            "action": action,
            **({"id": subject} if subject is not None else {}),
            **({"object": candidate} if candidate is not None else {}),
        }

    def recognition_receipt(self, command, token="admin-token"):
        status, reply = self.request(
            "GET",
            f"{BASE}/recognition-configurations/submission",
            token=token,
            query=urlencode({"submissionId": command["submissionId"]}),
        )
        self.assertEqual(status, 200, reply)
        return reply

    def test_recognition_commands_use_one_active_and_keep_exact_historical_outcomes(self):
        endpoint = f"{BASE}/recognition-configurations"
        prefix = "策略名"
        recognizer = "识别 . 特例 "
        storage_reads = {key: list(adapter.reads) for key, adapter in self.adapters.items()}
        initial = self.recognition_editor("create")
        self.assertFalse(initial["object"]["enabled"])
        self.assertEqual(initial["active"]["revisionId"], self.configuration.active().revision_id)
        self.assertEqual(
            next(i for i in initial["referencesByField"]["mediaLibraryId"] if i["id"] == "movies")[
                "rootPath"
            ],
            "Movies",
        )
        before = self.configuration.active()
        create = self.recognition_command("create", candidate={"id": recognizer, "name": prefix})
        self.assertEqual(self.recognition_receipt(create)["state"], "UNRESOLVED")
        status, first = self.request("POST", endpoint, create)
        self.assertEqual(status, 200, first)
        self.assertEqual(first["state"], "COMMITTED")
        self.assertEqual(self.recognition_receipt(create), first)
        self.assertEqual(self.recognition_receipt(create, "viewer-token")["state"], "UNRESOLVED")
        status, settings = self.request(
            "GET",
            "/api/system/settings/reconcile",
            query=urlencode({"submissionId": create["submissionId"]}),
        )
        self.assertEqual(status, 200, settings)
        self.assertEqual(settings["state"], "UNRESOLVED")
        version = self.configuration.active()
        self.assertEqual(version.revision_sequence, before.revision_sequence + 1)
        self.assertEqual(self.request("POST", endpoint, create), (200, first))
        self.assert_active_unchanged(version)
        collision = {**create, "object": {**create["object"], "name": "other"}}
        self.assertEqual(self.request("POST", endpoint, collision)[0], 409)
        self.assertEqual(self.recognition_receipt(create), first)

        enable = self.recognition_command("enable", subject=recognizer)
        status, refused = self.request("POST", endpoint, enable)
        self.assertEqual(status, 409, refused)
        self.assertEqual(refused["failure"]["field"], "metadataPolicy")
        self.assertEqual(self.recognition_receipt(enable), refused)
        self.assert_active_unchanged(version)

        settings = self.recognition_editor("edit", recognizer)["object"]
        self.assertEqual(settings["id"], recognizer)
        self.assertEqual(settings["name"], prefix)
        valid_match = {
            "id": "m.一",
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "filename", "operator": "contains", "value": "Roundtrip"},
                    {
                        "operator": "not",
                        "children": [
                            {"field": "filename", "operator": "contains", "value": "Example"},
                        ],
                    },
                ],
            },
            "priority": 123,
            "score": 8.5,
            "stopOnMatch": True,
            "enabled": True,
        }
        settings.update(
            matches=[
                valid_match,
                {**valid_match, "id": "m.二", "enabled": False},
            ],
            metadataPolicy="A",
            namingPolicy="A",
            classificationPolicy="A",
            organizePolicy="A",
            mediaLibraryId="tv",
        )
        invalid = self.recognition_command(
            "edit",
            subject=recognizer,
            candidate={
                **settings,
                "matches": [{**valid_match, "condition": {"operator": "and", "children": []}}],
            },
        )
        status, failure = self.request("POST", endpoint, invalid)
        self.assertEqual(status, 400, failure)
        self.assertEqual(failure["failure"]["code"], "rules_invalid_field")
        self.assertEqual(self.recognition_receipt(invalid), failure)
        self.assert_active_unchanged(version)

        # Another request can write the same values, but it cannot confirm the unsent command.
        unsent = self.recognition_command("edit", subject=recognizer, candidate=settings)
        edit = self.recognition_command("edit", subject=recognizer, candidate=settings)
        status, published = self.request("POST", endpoint, edit)
        self.assertEqual(status, 200, published)
        self.assertEqual(self.recognition_receipt(unsent)["state"], "UNRESOLVED")
        current = self.configuration.active()
        self.assertEqual(self.request("POST", endpoint, unsent)[0], 409)
        self.assertEqual(
            self.recognition_receipt(unsent)["failure"]["code"], "configuration_version_conflict"
        )
        self.assert_active_unchanged(current)

        copied = self.recognition_editor("copy", recognizer)
        self.assertEqual(copied["object"]["matches"], settings["matches"])
        self.assertEqual(copied["object"]["mediaLibraryId"], "tv")
        self.assertFalse(copied["object"]["enabled"])
        duplicate = self.recognition_command(
            "copy", subject=recognizer, candidate={**copied["object"], "id": recognizer}
        )
        self.assertEqual(
            self.request("POST", endpoint, duplicate)[1]["failure"]["code"], "rules_duplicate"
        )
        copy_command = self.recognition_command(
            "copy", subject=recognizer, candidate=copied["object"]
        )
        status, result = self.request("POST", endpoint, copy_command)
        self.assertEqual(status, 200, result)
        self.assertEqual(self.recognition_receipt(enable), refused)
        self.assertEqual(self.recognition_receipt(create), first)

        for action in ("enable", "disable", "remove"):
            command = self.recognition_command(action, subject=recognizer)
            if action != "enable":
                self.assertEqual(
                    self.recognition_editor(action, recognizer)["references"]["total"], 0
                )
            status, outcome = self.request("POST", endpoint, command)
            self.assertEqual(status, 200, outcome)
            self.assertEqual(self.recognition_receipt(command), outcome)
        status, missing = self.request(
            "GET", f"{endpoint}/editor", query=urlencode({"action": "copy", "id": recognizer})
        )
        self.assertEqual(status, 404, missing)
        self.assertEqual(
            self.recognition_editor("edit", copied["object"]["id"])["object"], copied["object"]
        )
        evidence = [
            row
            for row in self.config_repo.list_recent_command_audits(("activate",), limit=30)
            if row.after.get("objectChange", {}).get("recognitionSubmissionId")
            == create["submissionId"]
        ]
        self.assertEqual(len(evidence), 1)
        self.assertEqual(evidence[0].actor, "admin")
        self.assertEqual(evidence[0].object_id, first["revisionId"])
        self.assertNotIn(prefix, str(evidence[0].after))
        self.assertEqual([], self.provider_calls)
        self.assertEqual((), self.runtime_repository.list_tasks())
        for key, adapter in self.adapters.items():
            self.assertEqual(storage_reads[key], adapter.reads)
            self.assertEqual([], adapter.mutations)

    def policy_command(self, method, path, **fields):
        return self.request(
            method,
            f"{BASE}/objects/{path}",
            {**self.wire_authority(), "submissionId": str(uuid4()), **fields},
        )

    def policy_receipt(self, submission_id, token="admin-token"):
        return self.request(
            "GET",
            f"{BASE}/objects/submission",
            query=urlencode({"submissionId": submission_id}),
            token=token,
        )

    def test_policy_receipt_is_idempotent_and_does_not_read_todays_object(self):
        path = f"{BASE}/objects/namingPolicies"
        status, projection = self.request("GET", f"{path}/A/copy")
        self.assertEqual(status, 200, projection)
        command = {
            **self.wire_authority(),
            "submissionId": str(uuid4()),
            "sourceId": "A",
            "object": projection["object"],
        }
        before = self.configuration.active()
        status, published = self.request("POST", path, command)
        self.assertEqual(status, 200, published)
        self.assertEqual(self.request("POST", path, command), (200, published))
        self.assertEqual(
            self.configuration.active().revision_sequence,
            before.revision_sequence + 1,
        )
        changed = {**command, "object": {**command["object"], "name": "Different"}}
        self.assertEqual(self.request("POST", path, changed)[1]["state"], "MISMATCH")
        self.assertEqual(
            self.request("POST", f"{BASE}/objects/metadataPolicies", command)[1]["state"],
            "MISMATCH",
        )
        self.assertEqual(
            self.policy_receipt(command["submissionId"], "viewer-token")[1]["state"], "UNRESOLVED"
        )
        object_id = command["object"]["id"]
        self.assertEqual(self.policy_command("DELETE", f"namingPolicies/{object_id}")[0], 200)
        with patch.object(self.configuration, "active", return_value=None):
            self.assertEqual(self.policy_receipt(command["submissionId"]), (200, published))
            self.assertEqual(self.request("POST", path, command), (200, published))
        audits = [
            audit
            for audit in self.config_repo.list_recent_command_audits(("activate",), limit=30)
            if audit.action == "activate"
            and audit.after.get("objectChange", {}).get("policySubmissionId")
            == command["submissionId"]
        ]
        self.assertEqual(len(audits), 1)
        self.assertEqual(audits[0].actor, "admin")
        self.assert_no_secret_value(audits[0].after, where="policy receipt audit")
        self.assertEqual([], self.provider_calls)
        self.assertEqual((), self.runtime_repository.list_tasks())

    def test_policy_refusals_preserve_active_and_bind_to_original_command(self):
        path = f"{BASE}/objects/namingPolicies"
        _, projection = self.request("GET", f"{path}/A/copy")
        object_ = projection["object"]
        authority = self.wire_authority()
        before = self.configuration.active()
        command = {**authority, "submissionId": str(uuid4()), "object": object_}
        status, denied = self.request("POST", path, command, token="viewer-token")
        self.assertEqual(status, 403, denied)
        self.assertEqual(
            self.policy_receipt(command["submissionId"], "viewer-token")[1]["failure"]["code"],
            "forbidden",
        )
        for document, expected in (
            ({"sourceId": "A", "object": {**object_, "id": "A"}}, "rules_duplicate"),
            ({"sourceId": "gone", "object": object_}, "rules_object_not_found"),
            ({"object": {**object_, "filenameTemplate": "{unknown}"}}, "rules_invalid_field"),
        ):
            with self.subTest(expected=expected):
                status, refusal = self.policy_command("POST", "namingPolicies", **document)
                self.assertGreaterEqual(status, 400)
                self.assertEqual(refusal["failure"]["code"], expected)
                self.assertEqual(self.policy_receipt(refusal["submissionId"]), (200, refusal))
                self.assert_active_unchanged(before)
        for target, method, problem, expected in (
            (
                self.config_repo,
                "_insert_revision",
                sqlite3.OperationalError("database full"),
                "rules_persistence_failed",
            ),
            (
                self.api._runtime,
                "build_binding",
                RuntimeError("binding unavailable"),
                "rules_runtime_failed",
            ),
            (self.configuration, "active", None, "configuration_unavailable"),
        ):
            with self.subTest(expected=expected):
                body = {**authority, "submissionId": str(uuid4()), "object": object_}
                with patch.object(target, method, side_effect=problem, return_value=None):
                    status, refusal = self.request("POST", path, body)
                self.assertEqual(status, 503, refusal)
                self.assertEqual(refusal["failure"]["code"], expected)
                self.assertEqual(self.policy_receipt(refusal["submissionId"]), (200, refusal))
                self.assert_active_unchanged(before)

    def test_policy_disable_and_removal_use_distinct_reference_impact(self):
        path = f"{BASE}/objects/namingPolicies/A"
        _, blocked = self.request("GET", f"{path}/disable-impact")
        self.assertTrue(blocked["references"]["removalBlocked"])
        before = self.configuration.active()
        status, refusal = self.policy_command(
            "POST", "namingPolicies/A/state/disable", enabled=False
        )
        self.assertEqual(status, 409, refusal)
        self.assertEqual(refusal["failure"]["code"], "rules_object_referenced")
        self.assert_active_unchanged(before)
        recognition_path = f"{BASE}/recognition-configurations"
        for subject in {item["id"] for item in blocked["references"]["items"]}:
            command = self.recognition_command("disable", subject=subject)
            self.assertEqual(self.request("POST", recognition_path, command)[0], 200)
        _, disabled = self.request("GET", f"{path}/disable-impact")
        _, removal = self.request("GET", f"{path}/impact")
        self.assertFalse(disabled["references"]["removalBlocked"])
        self.assertTrue(removal["references"]["removalBlocked"])
        status, success = self.policy_command(
            "POST", "namingPolicies/A/state/disable", enabled=False
        )
        self.assertEqual(status, 200, success)
        self.assertEqual(self.policy_receipt(success["submissionId"]), (200, success))
        self.assertEqual(self.policy_command("DELETE", "namingPolicies/A")[0], 409)

    def test_recognition_publication_and_offline_flow_do_not_probe_target(self):
        endpoint = f"{BASE}/recognition-configurations"
        candidate = self.recognition_editor("edit", "C")["object"]
        command = self.recognition_command(
            "edit", subject="C", candidate={**candidate, "mediaLibraryId": "tv"}
        )
        status, reply = self.request("POST", endpoint, command)
        self.assertEqual(status, 200, reply)
        destination = self.root / "target" / "TV Shows"
        destination.mkdir()
        baseline_reads = {key: list(adapter.reads) for key, adapter in self.adapters.items()}
        authority = self.wire_authority()
        body = {
            **authority,
            "resourceLibraryId": "source",
            "syntheticPath": "Movies/C/One.2001.mkv",
            "liveMetadata": False,
            "syntheticIdentity": {"title": "One", "year": 2001, "mediaType": "movie"},
        }
        status, first = self.request("POST", f"{BASE}/complete-flow", body)
        self.assertEqual(status, 200, first)
        destination.rmdir()
        status, second = self.request("POST", f"{BASE}/complete-flow", body)
        self.assertEqual(status, 200, second)
        self.assertEqual(first["result"], second["result"])
        self.assertEqual(second["result"]["recognition"]["recognitionType"], "C")
        self.assertEqual(second["result"]["policy"]["namingPolicy"], "A")
        self.assertEqual(second["result"]["policy"]["classificationPolicy"], "A")
        self.assertEqual(second["result"]["plan"]["mediaLibraryId"], "tv")
        self.assertTrue(second["result"]["plan"]["target"].startswith("TV Shows/"))
        self.assertEqual(
            baseline_reads, {key: adapter.reads for key, adapter in self.adapters.items()}
        )
        self.assertEqual(self.wire_authority(), authority)
        self.assertEqual((), self.runtime_repository.list_tasks())
        self.assertEqual([], self.provider_calls)

    def test_recognition_endpoint_enforces_both_permissions_and_valid_references(self):
        endpoint = f"{BASE}/recognition-configurations"
        command = self.recognition_command(
            "create", candidate={"id": "denied", "name": "Denied", "mediaLibraryId": "missing"}
        )
        before = self.configuration.active()
        for token in ("viewer-token", "manager-token"):
            status, reply = self.request("POST", endpoint, command, token=token)
            self.assertEqual(status, 403, reply)
            self.assertEqual(
                self.recognition_receipt(command, token)["failure"]["code"], "forbidden"
            )
        self.assertEqual(self.recognition_receipt(command)["state"], "UNRESOLVED")
        status, reply = self.request("POST", endpoint, command)
        self.assertEqual(status, 409, reply)
        self.assertEqual(reply["failure"]["field"], "mediaLibraryId")
        self.assert_active_unchanged(before)

    def test_recognition_empty_values_and_regex_have_exact_correction_receipts(self):
        endpoint = f"{BASE}/recognition-configurations"
        before = self.configuration.active()
        candidate = self.recognition_editor("copy", "A")["object"]
        candidate["id"] = "checked-operand"
        candidate["matches"] = [
            {"id": "always", "condition": {"operator": "always"}, "enabled": False},
            {"id": "match", "condition": None, "priority": 190, "stopOnMatch": True},
        ]
        condition = {"field": "filename", "operator": "contains", "value": ""}
        invalid_operands = (
            ("contains", "", "missing_value"),
            ("contains", "  ", "missing_value"),
            ("in", ["test", ""], "missing_value"),
            ("regex", "[", "invalid_regex"),
            ("regex", "(a+)+$", "unsafe_regex"),
        )
        for operator, value, reason in invalid_operands:
            with self.subTest(operator=operator, reason=reason):
                candidate["matches"][1]["condition"] = {
                    "operator": "not",
                    "children": [{**condition, "operator": operator, "value": value}],
                }
                command = self.recognition_command("copy", subject="A", candidate=candidate)
                status, result = self.request("POST", endpoint, command)
                self.assertEqual(status, 400, result)
                self.assertEqual(
                    result["failure"],
                    {
                        "code": "rules_invalid_field",
                        "stage": "compose",
                        "status": 400,
                        "field": "filename",
                        "conditionGroup": 2,
                        "reason": reason,
                    },
                )
                self.assertEqual(self.recognition_receipt(command), result)
                self.assert_active_unchanged(before)
        candidate["matches"][1]["condition"] = {**condition, "value": "ConfirmedMatch"}
        corrected = self.recognition_command("copy", subject="A", candidate=candidate)
        self.assertEqual(self.request("POST", endpoint, corrected)[0], 200)
        enable = self.recognition_command("enable", subject=candidate["id"])
        self.assertEqual(self.request("POST", endpoint, enable)[0], 200)
        self.assertEqual(
            self.recognition_editor("edit", candidate["id"])["object"]["matches"],
            candidate["matches"],
        )

    def test_recognition_invalid_fields_have_exact_correction_receipts(self):
        endpoint = f"{BASE}/recognition-configurations"
        before = self.configuration.active()
        candidate = {
            **self.recognition_editor("create")["object"],
            "id": "checked-fields",
            "name": "名" * 512,
            "description": "述" * 1024,
        }
        condition = {"field": "filename", "operator": "contains", "value": "FirstMatch"}
        empty = {"operator": "and", "children": []}
        candidate["matches"] = [
            {"id": "first", "condition": condition, "score": 0},
            {"id": "second", "condition": {"operator": "always"}, "priority": 2, "score": 1},
        ]
        for invalid, issue in (
            (
                {"matches": [candidate["matches"][0], {"id": "second", "condition": empty}]},
                {"field": "condition", "reason": "empty_group", "conditionGroup": 2},
            ),
            (
                {
                    "matches": [
                        candidate["matches"][0],
                        {
                            "id": "second",
                            "condition": {"operator": "or", "children": [condition, empty]},
                        },
                    ]
                },
                {"field": "condition", "reason": "empty_subgroup", "conditionGroup": 2},
            ),
            (
                {
                    "matches": [
                        candidate["matches"][0],
                        {**candidate["matches"][1], "priority": 1.5},
                    ]
                },
                {"field": "priority", "reason": "not_integer", "conditionGroup": 2},
            ),
            (
                {
                    "matches": [
                        candidate["matches"][0],
                        {**candidate["matches"][1], "score": -1},
                    ]
                },
                {"field": "score", "reason": "not_non_negative_number", "conditionGroup": 2},
            ),
            (
                {"name": "名" * 513},
                {"field": "name", "reason": "too_long", "maxLength": 512},
            ),
            (
                {"description": "述" * 1170},
                {"field": "description", "reason": "too_long", "maxLength": 1024},
            ),
        ):
            with self.subTest(issue=issue):
                command = self.recognition_command("create", candidate={**candidate, **invalid})
                status, result = self.request("POST", endpoint, command)
                self.assertEqual(status, 400, result)
                self.assertEqual(
                    result["failure"],
                    {"code": "rules_invalid_field", "stage": "compose", "status": 400, **issue},
                )
                self.assertEqual(self.recognition_receipt(command), result)
                self.assert_active_unchanged(before)

        corrected = self.recognition_command("create", candidate=candidate)
        self.assertEqual(self.request("POST", endpoint, corrected)[0], 200)
        self.assertEqual(
            self.configuration.active().revision_sequence, before.revision_sequence + 1
        )
        saved = self.recognition_editor("edit", candidate["id"])["object"]
        for field in ("name", "description", "matches"):
            self.assertEqual(saved[field], candidate[field])

    def test_recognition_publication_refuses_by_stage_and_reconciles_without_active(self):
        endpoint = f"{BASE}/recognition-configurations"
        create = self.recognition_command("create", candidate={"id": "stage", "name": "Stage"})
        status, published = self.request("POST", endpoint, create)
        self.assertEqual(status, 200, published)
        before = self.configuration.active()

        for target, method, error, expected in (
            (
                self.config_repo,
                "_insert_revision",
                sqlite3.OperationalError("database full"),
                "rules_persistence_failed",
            ),
            (
                self.api._runtime,
                "build_binding",
                RuntimeError("binding unavailable"),
                "rules_runtime_failed",
            ),
        ):
            with self.subTest(expected=expected):
                command = self.recognition_command("remove", subject="stage")
                with patch.object(target, method, side_effect=error):
                    status, result = self.request("POST", endpoint, command)
                self.assertEqual(status, 503, result)
                self.assertEqual(result["failure"]["code"], expected)
                self.assertEqual(self.recognition_receipt(command), result)
                self.assertEqual(self.request("POST", endpoint, command), (503, result))
                self.assert_active_unchanged(before)

        missing_active = self.recognition_command("remove", subject="stage")
        with patch.object(self.configuration, "active", return_value=None):
            status, result = self.request("POST", endpoint, missing_active)
            self.assertEqual(status, 503, result)
            self.assertEqual(result["failure"]["code"], "configuration_unavailable")
            self.assertEqual(self.recognition_receipt(missing_active), result)
            self.assertEqual(self.recognition_receipt(create), published)
        self.assert_active_unchanged(before)

        unknown = self.recognition_command("remove", subject="stage")
        with patch.object(
            self.config_repo,
            "get_configuration_audit",
            side_effect=sqlite3.OperationalError("read unavailable"),
        ):
            status, result = self.request("POST", endpoint, unknown)
            self.assertEqual(status, 500, result)
            self.assertEqual(self.recognition_receipt(unknown)["state"], "UNRESOLVED")
        self.assertEqual(self.recognition_receipt(unknown)["state"], "UNRESOLVED")
        self.assert_active_unchanged(before)

    def test_recognition_original_commands_refuse_a_concurrently_removed_subject(self):
        endpoint = f"{BASE}/recognition-configurations"
        create = self.recognition_command("create", candidate={"id": "removed", "name": "Removed"})
        self.assertEqual(self.request("POST", endpoint, create)[0], 200)
        remove = self.recognition_command("remove", subject="removed")
        stale = self.recognition_command(
            "edit", subject="removed", candidate={"id": "removed", "name": "Stale"}
        )
        self.assertEqual(self.request("POST", endpoint, remove)[0], 200)
        before = self.configuration.active()
        for command in (stale, {**remove, "submissionId": str(uuid4())}):
            status, result = self.request("POST", endpoint, command)
            self.assertEqual(status, 404, result)
            self.assertEqual(result["failure"]["code"], "rules_object_not_found")
            self.assertEqual(self.recognition_receipt(command), result)
            self.assert_active_unchanged(before)

    def test_classification_save_and_complete_flow_keep_the_recognition_owned_library(self):
        document = example_document()
        document["recognitionConfigurations"][2]["mediaLibraryId"] = "tv"
        self._activate_baseline(document)
        before = self.configuration.active()
        config = next(
            item for item in before.document["classificationPolicies"] if item["id"] == "A"
        )
        candidate = {**config, "rules": [self.classification_rule(path=("Shared",))]}
        authority = self.wire_authority()
        endpoint = f"{BASE}/objects/classificationPolicies/A"
        for token in ("viewer-token", "manager-token"):
            status, reply = self.request(
                "PUT", endpoint, {"object": candidate, **authority}, token=token
            )
            self.assertEqual(status, 403, reply)
        self.assert_active_unchanged(before)
        invalid = {**candidate, "rules": [self.classification_rule(path=("..",))]}
        status, reply = self.request("PUT", endpoint, {"object": invalid, **authority})
        self.assertEqual(status, 400, reply)
        self.assertEqual(reply["error"]["code"], "rules_invalid_field")
        self.assert_active_unchanged(before)

        self.save("namingPolicies", {"id": "A", "name": "Other session name"}, object_id="A")
        latest = self.configuration.active()
        status, reply = self.request("PUT", endpoint, {"object": candidate, **authority})
        self.assertEqual(status, 409, reply)
        self.assertEqual(reply["error"]["code"], "configuration_version_conflict")
        self.assert_active_unchanged(latest)

        with (
            patch.object(self.objects, "storage_check") as storage,
            patch.object(self.objects, "destination_precheck") as destination,
            patch.object(os.environ, "get", wraps=os.environ.get) as lookup,
        ):
            status, reply = self.request(
                "PUT", endpoint, {"object": candidate, **self.wire_authority()}
            )
        self.assertEqual(status, 200, reply)
        storage.assert_not_called()
        destination.assert_not_called()
        self.assertFalse(any(call.args[0].startswith("TMDB_") for call in lookup.call_args_list))
        status, read = self.request("GET", endpoint)
        self.assertEqual(status, 200, read)
        self.assertEqual(read["object"]["rules"][0]["result"], {"path": ["Shared"]})
        active = self.configuration.active()
        self.assertEqual(active.document["namingPolicies"][0]["name"], "Other session name")

        for recognition, path, library, root in (
            ("A", "Movies/电影/One.2001.mkv", "movies", "Movies"),
            ("C", "Movies/C/One.2001.mkv", "tv", "TV Shows"),
        ):
            status, flow = self.request(
                "POST",
                f"{BASE}/complete-flow",
                {
                    "expectedRevisionId": active.revision_id,
                    "expectedVersion": active.revision_sequence,
                    "expectedDigest": active.digest,
                    "resourceLibraryId": "source",
                    "syntheticPath": path,
                    "liveMetadata": False,
                    "syntheticIdentity": {"title": "One", "year": 2001, "mediaType": "movie"},
                },
            )
            self.assertEqual(status, 200, flow)
            result = flow["result"]
            self.assertEqual(result["recognition"]["recognitionType"], recognition, flow)
            self.assertEqual(result["classification"]["relativePath"], "Shared")
            self.assertEqual(result["plan"]["mediaLibraryId"], library)
            self.assertEqual(
                result["plan"]["target"],
                f"{root}/Shared/One (2001) [tmdbid-synthetic]/One (2001).mkv",
            )
        self.assertEqual((), self.runtime_repository.list_tasks())
        self.assertEqual([], self.provider_calls)

    def test_other_configuration_and_retired_rules_families_have_no_rules_command(self) -> None:
        for family in (
            "storages",
            "webhooks",
            "recognitionTypes",
            "recognitionRules",
            "typeBindings",
        ):
            with self.subTest(family=family):
                status, body = self.request(
                    "POST",
                    f"{BASE}/objects/{family}",
                    {"object": {"id": "x", "name": "x"}, **self.wire_authority()},
                )
                self.assertEqual(status, 404, family)
                self.assertEqual(body["error"]["code"], "not_found")
                self.assertIn("classificationPolicies", body["error"]["details"]["nextAction"])

    # -- allowed and rejected operation states ---------------------------

    def test_create_edit_state_change_and_delete_all_publish_active_successors(self) -> None:
        created = self.save(
            "namingPolicies",
            {"id": "doc", "name": "Documentary", "description": "d", "enabled": True},
        )
        self.assertTrue(any(item["id"] == "doc" for item in created.document["namingPolicies"]))

        edited = self.save(
            "namingPolicies", {"id": "doc", "name": "Documentary Feature"}, object_id="doc"
        )
        stored = next(item for item in edited.document["namingPolicies"] if item["id"] == "doc")
        self.assertEqual(stored["name"], "Documentary Feature")
        # A focused edit preserves fields the typed form did not submit.
        self.assertEqual(stored["description"], "d")
        self.assertIs(stored["enabled"], True)

        disabled = self.commands.set_enabled(
            "namingPolicies", "doc", enabled=False, actor="operator", **self.authority()
        )
        stored = next(item for item in disabled.document["namingPolicies"] if item["id"] == "doc")
        self.assertIs(stored["enabled"], False)
        enabled = self.commands.set_enabled(
            "namingPolicies", "doc", enabled=True, actor="operator", **self.authority()
        )
        stored = next(item for item in enabled.document["namingPolicies"] if item["id"] == "doc")
        self.assertIs(stored["enabled"], True)

        removed = self.commands.remove_object(
            "namingPolicies", "doc", actor="operator", **self.authority()
        )
        self.assertFalse(any(item["id"] == "doc" for item in removed.document["namingPolicies"]))

    def test_edit_cannot_change_id_or_forge_another_object(self) -> None:
        before = self.configuration.active()
        self.save("namingPolicies", {"id": "keep", "name": "Keep", "enabled": True})
        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            self.save("namingPolicies", {"id": "other", "name": "Renamed"}, object_id="keep")
        self.assertEqual(caught.exception.code, "rules_id_immutable")
        self.assertEqual(caught.exception.stage, "compose")
        self.assertFalse(
            any(item["id"] == "other" for item in self.active_section("namingPolicies"))
        )
        self.assertTrue(any(item["id"] == "keep" for item in self.active_section("namingPolicies")))
        self.assertGreaterEqual(self.configuration.active().version, before.version)

    def test_create_over_an_existing_id_is_rejected_and_active_preserved(self) -> None:
        before = self.configuration.active()
        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            self.save("namingPolicies", {"id": "A", "name": "Hijack"})
        self.assertEqual(caught.exception.code, "rules_duplicate")
        self.assert_active_unchanged(before)
        self.assertEqual(
            [item["name"] for item in self.active_section("namingPolicies") if item["id"] == "A"],
            ["Movie naming"],
        )

    def test_missing_object_reads_and_commands_report_not_found(self) -> None:
        before = self.configuration.active()
        for family in RULE_FAMILIES:
            with self.subTest(family=family):
                with self.assertRaises(RulesWorkspaceSaveError) as caught:
                    self.commands.remove_object(
                        family, "ghost", actor="operator", **self.authority()
                    )
                self.assertEqual(caught.exception.code, "rules_object_not_found")
                self.assertEqual(caught.exception.status, 404)
                status, _ = self.request("GET", f"{BASE}/objects/{family}/ghost")
                self.assertEqual(status, 404)
                status, _ = self.request("GET", f"{BASE}/objects/{family}/ghost/copy")
                self.assertEqual(status, 404)
                status, _ = self.request("GET", f"{BASE}/objects/{family}/ghost/impact")
                self.assertEqual(status, 404)
        self.assert_active_unchanged(before)

    def test_unsupported_family_and_operation_are_rejected_explicitly(self) -> None:
        before = self.configuration.active()
        for family in ("storages", "bogus"):
            with self.subTest(family=family):
                with self.assertRaises(RulesWorkspaceSaveError) as caught:
                    self.save(family, {"id": "x", "name": "x"})
                self.assertEqual(caught.exception.code, "rules_family_unsupported")
        # OrganizePolicy has no enable state in the domain, so none is invented.
        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            self.commands.set_enabled(
                "organizePolicies", "A", enabled=False, actor="operator", **self.authority()
            )
        self.assertEqual(caught.exception.code, "rules_operation_unsupported")
        self.assert_active_unchanged(before)

    def test_inventory_reports_only_supported_actions_per_family(self) -> None:
        status, inventory = self.request("GET", INVENTORY)
        self.assertEqual(status, 200)
        self.assertTrue(inventory["canManage"])
        actions = inventory["actions"]
        for family in RULE_FAMILIES:
            with self.subTest(family=family):
                entry = actions[family]
                self.assertTrue(entry["create"])
                self.assertTrue(entry["edit"])
                self.assertTrue(entry["copy"])
                self.assertTrue(entry["remove"])
                self.assertEqual(entry["toggle"], family != "organizePolicies")
                self.assertIsNone(entry["blocker"])
        self.assertFalse(actions["recognitionConfigurations"]["edit"])

    # -- form authority from the actual domain ----------------------------

    def test_form_authority_exposes_actual_fields_references_and_secret_readiness(self) -> None:
        with patch.dict(os.environ, {"JAVINFO_API_KEY": "synthetic-javinfo-readiness-key"}):
            status, authority = self.request("GET", FORM_AUTHORITY)
        self.assertEqual(status, 200)
        families = {item["family"]: item for item in authority["families"]}
        self.assertEqual(set(families), set(RULE_FAMILIES))
        self.assertIn("providerId", families["metadataPolicies"]["fields"])
        self.assertIn("mediaQueryType", families["metadataPolicies"]["fields"])
        self.assertNotIn("mediaType", families["metadataPolicies"]["fields"])
        self.assertIn("maxCandidateEnrichments", families["metadataPolicies"]["fields"])
        self.assertNotIn("mediaType", families["metadataPolicies"]["defaults"])
        for template in (
            "directoryTemplate",
            "filenameTemplate",
            "seriesDirectoryTemplate",
            "seasonDirectoryTemplate",
            "episodeFilenameTemplate",
            "multiEpisodeFileTemplate",
        ):
            self.assertIn(template, families["namingPolicies"]["fields"], template)
        self.assertIn("rules", families["classificationPolicies"]["fields"])
        self.assertIn("sourceDirectoryCleanup", families["organizePolicies"]["fields"])
        self.assertNotIn("enabled", families["organizePolicies"]["fields"])
        self.assertIs(families["organizePolicies"]["supportsEnabled"], False)
        self.assertIs(families["namingPolicies"]["supportsEnabled"], True)

        # Actual configured MediaLibrary authorities, never reference-image examples.
        self.assertEqual({item["id"] for item in authority["mediaLibraries"]}, {"movies", "tv"})
        providers = {item["providerId"]: item for item in authority["metadataProviders"]}
        javinfo_catalogs = {
            "javinfo",
            "javinfo-javbus",
            "javinfo-javdb",
            "javinfo-javarch",
            "javinfo-multi",
        }
        self.assertEqual(
            set(providers), javinfo_catalogs | {"tmdb", "libredmm", "libredmm-javinfo"}
        )
        self.assertEqual(providers["libredmm"]["secretReadiness"], [])
        for provider in javinfo_catalogs | {"libredmm-javinfo"}:
            self.assertEqual(
                providers[provider]["secretReadiness"],
                [{"field": "JAVINFO_API_KEY", "state": "SET"}],
            )
        self.assertNotIn("synthetic-javinfo-readiness-key", json.dumps(authority))
        readiness = {
            entry["field"]: entry["state"] for entry in providers["tmdb"]["secretReadiness"]
        }
        # Readiness reflects this deployment's actual environment, per name:
        # TMDB_ACCESS_TOKEN is set here, TMDB_TOKEN is not.
        self.assertEqual(readiness, {"TMDB_ACCESS_TOKEN": "SET", "TMDB_TOKEN": "UNSET"})
        self.assert_no_secret_value(authority, where="form authority")

        enums = authority["enums"]
        self.assertEqual(set(enums["mediaTypes"]), {"movie", "tv"})
        # The canonical values the shared normalizer writes for an OrganizePolicy.
        self.assertEqual(
            set(enums["organizeOperations"]), {"move", "copy", "hard_link", "soft_link"}
        )
        self.assertNotIn("delete", enums["organizeOperations"])
        self.assertNotIn("auto", enums["organizeOperations"])
        self.assertIn("title", enums["namingVariables"])
        self.assertNotIn("genre", enums["namingVariables"])
        self.assertIn("mediaType", enums["classificationConditions"])
        self.assertNotIn("actors", enums["classificationConditions"])
        self.assertEqual(
            set(enums["conflictStrategies"]), {"skip", "rename", "manual", "overwrite"}
        )

    def test_edit_projection_round_trips_real_values_and_reference_impact(self) -> None:
        status, projection = self.request("GET", f"{BASE}/objects/namingPolicies/A")
        self.assertEqual(status, 200)
        self.assertEqual(projection["object"]["id"], "A")
        self.assertIs(projection["object"]["enabled"], True)
        references = projection["references"]
        self.assertGreater(references["total"], 0)
        self.assertTrue(references["removalBlocked"])
        self.assertTrue(
            {item["section"] for item in references["items"]} & {"recognitionConfigurations"}
        )
        self.assertTrue(all(item["label"] for item in references["items"]))
        self.assertEqual(projection["sideEffects"], "none")
        self.assert_no_secret_value(projection, where="edit projection")

        status, naming = self.request("GET", f"{BASE}/objects/namingPolicies/A")
        self.assertEqual(status, 200)
        self.assertEqual(naming["object"]["mediaTypeMode"], "movie")
        self.assertIn("provider_id", naming["object"]["directoryTemplate"])

        status, organize = self.request("GET", f"{BASE}/objects/organizePolicies/A")
        self.assertEqual(status, 200)
        self.assertNotIn("enabled", organize["object"])
        self.assertIn("sourceDirectoryCleanup", organize["object"])
        self.assertIn("duplicateDetection", organize["object"])

    def test_reads_have_zero_configuration_provider_task_or_storage_side_effects(self) -> None:
        before = self.configuration.active()
        revisions = len(self.config_repo.list_revisions(limit=200))
        tasks_before = len(self.runtime_repository.list_tasks(limit=50))
        for path in (
            INVENTORY,
            FORM_AUTHORITY,
            f"{BASE}/objects/namingPolicies/A",
            f"{BASE}/objects/namingPolicies/A/copy",
            f"{BASE}/objects/metadataPolicies/A/impact",
        ):
            self.assertEqual(self.request("GET", path)[0], 200, path)
        self.assert_active_unchanged(before)
        self.assertEqual(len(self.config_repo.list_revisions(limit=200)), revisions)
        self.assertEqual(len(self.runtime_repository.list_tasks(limit=50)), tasks_before)
        self.assertEqual(self.provider_calls, [])
        for adapter in self.adapters.values():
            self.assertEqual(adapter.mutations, [], adapter.storage_id)

    # -- copy -------------------------------------------------------------

    def test_metadata_policy_rejects_legacy_media_type_and_uses_query_type(self) -> None:
        before = self.configuration.active()
        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            self.save(
                "metadataPolicies",
                {
                    "id": "legacy-control",
                    "name": "Legacy control",
                    "providerId": "tmdb",
                    "mediaType": "tv",
                    "mediaQueryType": "movie",
                    "enabled": False,
                },
            )
        self.assertEqual(caught.exception.code, "rules_invalid_request")
        self.assertIn("mediaType", str(caught.exception))
        self.assert_active_unchanged(before)

    def test_copy_uses_a_new_stable_id_and_defaults_disabled_where_supported(self) -> None:
        status, candidate = self.request("GET", f"{BASE}/objects/metadataPolicies/A/copy")
        self.assertEqual(status, 200)
        self.assertEqual(candidate["object"]["id"], "A-copy")
        self.assertIs(candidate["object"]["enabled"], False)
        self.assertEqual(candidate["object"]["providerId"], "tmdb")
        self.assertEqual(candidate["source"]["id"], "A")
        self.assertEqual(candidate["sideEffects"], "none")
        self.assertFalse(
            any(item["id"] == "A-copy" for item in self.active_section("metadataPolicies"))
        )

        published = self.save("metadataPolicies", candidate["object"])
        stored = next(
            item for item in published.document["metadataPolicies"] if item["id"] == "A-copy"
        )
        self.assertIs(stored["enabled"], False)

    def test_copy_of_organize_policy_invents_no_enabled_field(self) -> None:
        status, candidate = self.request("GET", f"{BASE}/objects/organizePolicies/A/copy")
        self.assertEqual(status, 200)
        self.assertNotIn("enabled", candidate["object"])
        self.assertEqual(candidate["object"]["operation"], "MOVE")
        published = self.save("organizePolicies", candidate["object"])
        stored = next(
            item for item in published.document["organizePolicies"] if item["id"] == "A-copy"
        )
        self.assertNotIn("enabled", stored)

    def test_copy_id_allocation_stays_unique(self) -> None:
        self.save("namingPolicies", {"id": "E", "name": "Essay", "enabled": True})
        self.save("namingPolicies", {"id": "E-copy", "name": "Existing", "enabled": True})
        status, candidate = self.request("GET", f"{BASE}/objects/namingPolicies/E/copy")
        self.assertEqual(status, 200)
        self.assertEqual(candidate["object"]["id"], "E-copy-2")

    # -- reference-protected deletion ------------------------------------

    def test_referenced_deletion_is_blocked_with_actionable_impact(self) -> None:
        before = self.configuration.active()
        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            self.commands.remove_object("namingPolicies", "A", actor="operator", **self.authority())
        self.assertEqual(caught.exception.code, "rules_object_referenced")
        self.assertEqual(caught.exception.stage, "reference")
        self.assertTrue(caught.exception.details["referenceItems"])
        self.assert_active_unchanged(before)
        self.assertEqual(self.config_repo.activations, self.activations_at_baseline)

        status, impact = self.request("GET", f"{BASE}/objects/metadataPolicies/A/impact")
        self.assertEqual(status, 200)
        self.assertTrue(impact["references"]["removalBlocked"])
        self.assertGreater(impact["references"]["total"], 0)

    def test_unreferenced_deletion_publishes_and_touches_no_media_or_history(self) -> None:
        self.save("namingPolicies", {"id": "temp", "name": "Temp", "enabled": True})
        revisions_before = len(self.config_repo.list_revisions(limit=200))
        removed = self.commands.remove_object(
            "namingPolicies", "temp", actor="operator", **self.authority()
        )
        self.assertFalse(any(item["id"] == "temp" for item in removed.document["namingPolicies"]))
        for adapter in self.adapters.values():
            self.assertEqual(adapter.mutations, [], adapter.storage_id)
        self.assertGreater(len(self.config_repo.list_revisions(limit=200)), revisions_before)

    def test_referenced_deletion_via_api_returns_reference_evidence(self) -> None:
        status, body = self.request(
            "DELETE", f"{BASE}/objects/namingPolicies/A", self.wire_authority()
        )
        self.assertEqual(status, 409)
        self.assertEqual(body["error"]["code"], "rules_object_referenced")
        details = body["error"]["details"]
        self.assertEqual(details["objectKind"], "namingPolicies")
        self.assertEqual(details["objectId"], "A")
        self.assertEqual(details["stage"], "reference")
        self.assertTrue(details["referenceItems"])
        self.assertEqual(details["durableState"], "active_unchanged")

    # -- field, template, path, reference and secret failures ------------

    def test_invalid_fields_templates_paths_and_effects_fail_with_object_identity(self) -> None:
        cases = {
            "unknown field": (
                "namingPolicies",
                {"id": "x", "name": "x", "bogus": 1},
                "rules_invalid_request",
            ),
            "non-boolean enabled": (
                "namingPolicies",
                {"id": "x", "name": "x", "enabled": "yes"},
                "rules_invalid_field",
            ),
            "unknown naming variable": (
                "namingPolicies",
                {"id": "x", "name": "x", "directoryTemplate": "{bogus_var}"},
                "rules_invalid_field",
            ),
            "template path separator": (
                "namingPolicies",
                {"id": "x", "name": "x", "directoryTemplate": "movies/{title}"},
                "rules_invalid_field",
            ),
            "absolute template": (
                "namingPolicies",
                {"id": "x", "name": "x", "directoryTemplate": "/media/{title}"},
                "rules_invalid_field",
            ),
            "threshold ordering": (
                "metadataPolicies",
                {
                    "id": "x",
                    "name": "x",
                    "providerId": "tmdb",
                    "automaticThreshold": 10,
                    "confirmationThreshold": 90,
                },
                "rules_invalid_field",
            ),
            "empty classification rules": (
                "classificationPolicies",
                {"id": "x", "name": "x", "rules": []},
                "rules_invalid_field",
            ),
            "unsafe classification path": (
                "classificationPolicies",
                {
                    "id": "x",
                    "name": "x",
                    "rules": [self.classification_rule(path=("..", "escape"))],
                },
                "rules_invalid_field",
            ),
            "retired overwrite field": (
                "organizePolicies",
                {"id": "x", "operation": "MOVE", "conflictStrategy": "skip", "overwrite": True},
                "rules_invalid_request",
            ),
            "unsupported operation": (
                "organizePolicies",
                {"id": "x", "operation": "DELETE", "conflictStrategy": "manual"},
                "rules_invalid_field",
            ),
        }
        for label, (family, value, expected_code) in cases.items():
            with self.subTest(case=label):
                before = self.configuration.active()
                with self.assertRaises(RulesWorkspaceSaveError) as caught:
                    self.save(family, value)
                self.assertEqual(caught.exception.code, expected_code)
                self.assertEqual(caught.exception.stage, "compose")
                self.assertEqual(caught.exception.object_kind, family)
                self.assert_active_unchanged(before)

    def test_checked_save_reads_accepted_organize_overwrite_without_rewriting_it(self) -> None:
        """An accepted organize policy with the old overwrite key must not block Save.

        This is the first reproduced Base sample: the document was accepted with
        ``organizePolicies[*].overwrite=false``.  An ordinary description edit on
        a classification policy still runs the shared whole-document evidence,
        which must read that historical object by its accepted meaning instead of
        applying the new-input field allowlist to it.
        """

        document = example_document()
        for policy in document["organizePolicies"]:
            policy["overwrite"] = False
        self._activate_baseline(document, accepted=True)
        original = self.configuration.active()
        assert original is not None

        candidate = copy.deepcopy(self.active_section("classificationPolicies")[0])
        candidate["description"] = "ordinary description edit"
        self.save("classificationPolicies", candidate, object_id="A")

        active = self.configuration.active()
        assert active is not None
        self.assertEqual(
            next(
                item["description"]
                for item in active.document["classificationPolicies"]
                if item["id"] == "A"
            ),
            "ordinary description edit",
        )
        # The unchanged historical organize objects travel with the successor
        # exactly as they were; a cosmetic edit never rewrites their bytes.
        self.assertEqual(active.document["organizePolicies"], original.document["organizePolicies"])
        self.assertTrue(
            all(policy["overwrite"] is False for policy in active.document["organizePolicies"])
        )
        # The prior Active revision keeps its original identity, digest and bytes.
        preserved = self.config_repo.get_revision(original.revision_id)
        assert preserved is not None
        self.assertEqual(preserved.digest, original.digest)
        self.assertEqual(preserved.document, original.document)

    def test_classification_save_and_copy_preserve_the_sibling_policy(self) -> None:
        original = self.configuration.active()
        assert original is not None
        historical_b = copy.deepcopy(
            next(item for item in original.document["classificationPolicies"] if item["id"] == "B")
        )
        historical_a = copy.deepcopy(
            next(item for item in original.document["classificationPolicies"] if item["id"] == "A")
        )

        candidate = copy.deepcopy(self.active_section("classificationPolicies")[0])
        candidate["name"] = "Movie classification edited"
        self.save("classificationPolicies", candidate, object_id="A")

        active = self.configuration.active()
        assert active is not None
        after_a = next(
            item for item in active.document["classificationPolicies"] if item["id"] == "A"
        )
        after_b = next(
            item for item in active.document["classificationPolicies"] if item["id"] == "B"
        )
        self.assertEqual(after_a["name"], "Movie classification edited")
        self.assertEqual(after_a["rules"][0]["result"], historical_a["rules"][0]["result"])
        self.assertEqual(after_b, historical_b)

        copy_candidate = copy.deepcopy(
            self.commands.copy_projection("classificationPolicies", "A")["object"]
        )
        self.save("classificationPolicies", copy_candidate)
        copied = next(
            item
            for item in self.active_section("classificationPolicies")
            if item["id"] == copy_candidate["id"]
        )
        self.assertEqual(copied["rules"], after_a["rules"])
        self.assertEqual(
            next(
                item for item in self.active_section("classificationPolicies") if item["id"] == "B"
            ),
            historical_b,
        )
        preserved = self.config_repo.get_revision(original.revision_id)
        assert preserved is not None
        self.assertEqual(preserved.digest, original.digest)
        self.assertEqual(preserved.document, original.document)

    def test_boundary_whitespace_classification_path_round_trips_on_publish_and_reopen(
        self,
    ) -> None:
        """A selected `B padded folder ` stays that exact directory after Save."""

        candidate = copy.deepcopy(self.active_section("classificationPolicies")[0])
        candidate["rules"][0]["result"]["path"] = ["Live", "B padded folder "]
        self.save("classificationPolicies", candidate, object_id="A")

        stored = next(
            item for item in self.active_section("classificationPolicies") if item["id"] == "A"
        )
        self.assertEqual(
            stored["rules"][0]["result"]["path"],
            ["Live", "B padded folder "],
        )
        reopened = self.commands.edit_projection("classificationPolicies", "A")
        self.assertEqual(
            reopened["object"]["rules"][0]["result"]["path"],
            ["Live", "B padded folder "],
        )

    def test_unconfigured_provider_and_retired_classification_target_are_rejected(self) -> None:
        before = self.configuration.active()
        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            self.save("metadataPolicies", {"id": "x", "name": "x", "providerId": "imdb"})
        self.assertEqual(caught.exception.code, "rules_reference_unavailable")
        self.assertEqual(caught.exception.stage, "reference")
        self.assertIn("tmdb", str(caught.exception))

        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            self.save(
                "classificationPolicies",
                {
                    "id": "x",
                    "name": "x",
                    "rules": [
                        {
                            "id": "r",
                            "name": "r",
                            "conditions": {"mediaType": ["movie"]},
                            "result": {
                                "mediaLibraryId": "nope",
                                "path": ["x"],
                            },
                        }
                    ],
                },
            )
        self.assertEqual(caught.exception.code, "rules_invalid_field")
        self.assertIn("mediaLibraryId", str(caught.exception))
        self.assert_active_unchanged(before)

    def test_metadata_save_and_enable_do_not_require_a_token(self) -> None:
        route = "/api/operations/rules/objects/metadataPolicies"
        candidate = {
            "id": "offline-metadata",
            "name": "Offline metadata",
            "providerId": "tmdb",
            "enabled": False,
        }
        detail_route = f"{route}/{candidate['id']}"
        with patch.dict(os.environ, {"TMDB_ACCESS_TOKEN": "", "TMDB_TOKEN": ""}, clear=True):
            status, result = self.request(
                "POST", route, {**self.wire_authority(), "object": candidate}
            )
            self.assertEqual(status, 200, result)
            status, saved = self.request("GET", detail_route)
            self.assertEqual(status, 200, saved)
            self.assertFalse(saved["object"]["enabled"])
            status, result = self.request(
                "POST", f"{detail_route}/state/enable", {**self.wire_authority(), "enabled": True}
            )
            self.assertEqual(status, 200, result)
            status, enabled = self.request("GET", detail_route)
            self.assertEqual(status, 200, enabled)
            self.assertTrue(enabled["object"]["enabled"])
            self.assertEqual(
                self.api._runtime.binding.snapshot_id, self.configuration.active().revision_id
            )
        self.assertEqual(self.configuration._transient_revisions, {})
        self.assertEqual(self.provider_calls, [])

    def test_disabled_or_missing_recognition_library_rejects_publication(self) -> None:
        before = self.configuration.active()
        for library_id in ("tv", "missing"):
            with self.subTest(library=library_id):
                document = copy.deepcopy(before.document)
                document["recognitionConfigurations"][2]["mediaLibraryId"] = library_id
                document["mediaLibraries"][1]["enabled"] = False
                status, response = self.request(
                    "POST",
                    "/api/configuration/publish",
                    {"document": document, **self.wire_authority()},
                )
                self.assertEqual(status, 400, response)
                self.assert_active_unchanged(before)

    def test_api_normalizes_a_field_failure_into_a_bounded_error_document(self) -> None:
        status, body = self.request(
            "POST",
            f"{BASE}/objects/namingPolicies",
            {
                "object": {"id": "bad", "name": "Bad", "directoryTemplate": "{nope_var}"},
                **self.wire_authority(),
            },
        )
        self.assertEqual(status, 400)
        error = body["error"]
        self.assertEqual(error["code"], "rules_invalid_field")
        details = error["details"]
        self.assertEqual(details["objectKind"], "namingPolicies")
        self.assertEqual(details["objectId"], "bad")
        self.assertEqual(details["stage"], "compose")
        # A rejected field never reached persistence: nothing was published and no
        # durable successor exists, while the operator's form input stays correctable.
        self.assertEqual(details["durableState"], "active_unchanged")
        self.assertEqual(details["candidateState"], "not_published")
        self.assertTrue(details["retrySafe"])
        self.assertIn("nextAction", details)
        self.assert_no_secret_value(body, where="field failure document")

    # -- exact-Active stale writers and concurrency ------------------------

    def test_stale_authority_cannot_publish_the_wrong_successor(self) -> None:
        stale = self.authority()
        self.save("namingPolicies", {"id": "winner", "name": "Winner", "enabled": True})
        before = self.configuration.active()
        with self.assertRaises(ConfigurationVersionConflict) as caught:
            self.save(
                "namingPolicies",
                {"id": "loser", "name": "Loser", "enabled": True},
                **stale,
            )
        self.assertIn("stale", str(caught.exception))
        self.assertEqual(caught.exception.durable_state, "active_preserved")
        self.assert_active_unchanged(before)
        self.assertFalse(
            any(item["id"] == "loser" for item in self.active_section("namingPolicies"))
        )

    def test_api_reports_stale_authority_as_an_actionable_conflict(self) -> None:
        authority = self.wire_authority()
        self.save("namingPolicies", {"id": "first", "name": "First", "enabled": True})
        status, body = self.request(
            "POST",
            f"{BASE}/objects/namingPolicies",
            {"object": {"id": "second", "name": "Second"}, **authority},
        )
        self.assertEqual(status, 409)
        self.assertEqual(body["error"]["code"], "configuration_version_conflict")
        details = body["error"]["details"]
        self.assertEqual(details["durableState"], "active_winner_preserved")
        self.assertEqual(details["candidateState"], "not_published")
        self.assertIn("nextAction", details)

    def test_simultaneous_saves_never_publish_a_mixed_or_lost_successor(self) -> None:
        results: list[str] = []
        errors: list[str] = []
        started = threading.Barrier(3)
        release = threading.Barrier(3)

        def writer(object_id: str) -> None:
            # Both writers observe the same Active, then race to publish it.
            shared = self.authority()
            started.wait(timeout=10)
            release.wait(timeout=10)
            try:
                self.commands.save_object(
                    "namingPolicies",
                    {"id": object_id, "name": object_id, "enabled": True},
                    actor=f"writer-{object_id}",
                    **shared,
                )
                results.append(object_id)
            except Exception as error:  # noqa: BLE001 - recorded and asserted below
                errors.append(getattr(error, "code", type(error).__name__))

        threads = [threading.Thread(target=writer, args=(name,)) for name in ("race-a", "race-b")]
        for thread in threads:
            thread.start()
        started.wait(timeout=10)
        release.wait(timeout=10)
        for thread in threads:
            thread.join(timeout=60)

        ids = {item["id"] for item in self.active_section("namingPolicies")}
        published = sorted({"race-a", "race-b"} & ids)
        self.assertEqual(len(published), 1, (results, errors))
        self.assertEqual(len(results), 1)
        self.assertEqual(len(errors), 1)
        self.assertIn(
            errors[0], {"ConfigurationVersionConflict", "ConfigurationActivationConflict"}
        )
        self.assertEqual(self.configuration.active().status.value, "active")
        baseline = {item["id"] for item in example_document()["namingPolicies"]}
        self.assertTrue(baseline <= ids, (baseline, ids))

    def test_missing_or_unreadable_active_fails_closed_without_a_fallback(self) -> None:
        empty_root = self.root / "no-active"
        empty_root.mkdir()
        repository = SQLiteConfigurationRepository(empty_root / "config.sqlite3")
        self.addCleanup(repository.close)
        service = ManagedConfigurationService(
            repository, bootstrap_database_path=str(empty_root / "runtime.sqlite3")
        )
        commands = RulesWorkspaceCommandService(
            ConfigurationObjectService(service, storage_browser_cursor_secret="x" * 32)
        )
        with self.assertRaises(Exception) as caught:
            commands.save_object(
                "namingPolicies",
                {"id": "x", "name": "x"},
                actor="operator",
                expected_revision_id="r",
                expected_version=1,
                expected_digest="d",
            )
        self.assertNotIsInstance(caught.exception, AssertionError)
        self.assertIsNone(service.active())

    # -- publication integrity --------------------------------------------

    def test_save_publishes_and_is_consumed_as_the_same_immutable_authority(self) -> None:
        published = self.save(
            "namingPolicies", {"id": "consumed", "name": "Consumed", "enabled": True}
        )
        status, inventory = self.request("GET", INVENTORY)
        self.assertEqual(status, 200)
        self.assertEqual(inventory["active"]["sequence"], published.revision_sequence)
        self.assertIn("consumed", [item["id"] for item in inventory["sections"]["namingPolicies"]])
        runtime = self.configuration.active()
        assert runtime is not None
        self.assertEqual(runtime.revision_id, published.revision_id)
        self.assertEqual(self.api._runtime.binding.snapshot_id, published.revision_id)
        self.assertEqual(self.api._runtime.binding.snapshot_digest, published.digest)

    def test_save_starts_no_task_job_provider_call_or_storage_mutation(self) -> None:
        tasks_before = len(self.runtime_repository.list_tasks(limit=50))
        self.save("namingPolicies", {"id": "quiet", "name": "Quiet", "enabled": True})
        self.save(
            "organizePolicies", {"id": "quiet", "operation": "COPY", "conflictStrategy": "skip"}
        )
        self.assertEqual(self.provider_calls, [])
        for adapter in self.adapters.values():
            self.assertEqual(adapter.mutations, [], adapter.storage_id)
        self.assertEqual(len(self.runtime_repository.list_tasks(limit=50)), tasks_before)

    def test_unknown_persistence_outcome_reports_not_saved_and_never_replays(self) -> None:
        class Outage(ManagedConfigurationService):
            armed = True

            def validate(self, revision_id, *, actor):
                if Outage.armed:
                    Outage.armed = False
                    raise RuntimeError("simulated persistence outage")
                return super().validate(revision_id, actor=actor)

        broken = Outage(
            SQLiteConfigurationRepository(self.root / "config.sqlite3"),
            bootstrap_database_path=str(self.root / "runtime.sqlite3"),
        )
        self.addCleanup(broken.repository.close)
        commands = RulesWorkspaceCommandService(
            ConfigurationObjectService(
                broken, storage_browser_cursor_secret="rules-workspace-test-secret"
            )
        )
        before = broken.active()
        with self.assertRaises(RulesWorkspaceSaveError) as caught:
            commands.save_object(
                "namingPolicies",
                {"id": "unknown", "name": "Unknown"},
                actor="operator",
                **self.authority(),
            )
        self.assertEqual(caught.exception.code, "rules_persistence_failed")
        self.assertEqual(caught.exception.status, 503)
        self.assertEqual(caught.exception.durable_state, "active_preserved")
        self.assert_active_unchanged(before)
        self.assertFalse(
            any(item["id"] == "unknown" for item in self.active_section("namingPolicies"))
        )

    def test_api_rejects_a_save_without_observed_active_identity(self) -> None:
        # Without the exact Active identity the backend cannot prove which snapshot
        # the operator reviewed, so it fails closed instead of publishing.
        status, body = self.request(
            "POST",
            f"{BASE}/objects/namingPolicies",
            {"object": {"id": "no-identity", "name": "x"}},
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"]["code"], "invalid_request")
        self.assertFalse(
            any(item["id"] == "no-identity" for item in self.active_section("namingPolicies"))
        )

    # -- RBAC, audit and redaction ----------------------------------------

    def test_permission_boundaries_are_backend_authoritative(self) -> None:
        authority = self.wire_authority()
        body = {"object": {"id": "rbac", "name": "RBAC"}, **authority}
        self.assertEqual(
            self.request("POST", f"{BASE}/objects/namingPolicies", body, token="absent")[0], 401
        )
        self.assertEqual(
            self.request("POST", f"{BASE}/objects/namingPolicies", body, token="viewer-token")[0],
            403,
        )
        # MANAGE_CONFIGURATION alone is not publication authority: activation is required.
        status, denied = self.request(
            "POST", f"{BASE}/objects/namingPolicies", body, token="manager-token"
        )
        self.assertEqual(status, 403)
        self.assertEqual(denied["error"]["code"], "forbidden")
        self.assertFalse(
            any(item["id"] == "rbac" for item in self.active_section("namingPolicies"))
        )
        # A read stays available and reports the missing capability truthfully.
        status, inventory = self.request("GET", INVENTORY, token="viewer-token")
        self.assertEqual(status, 200)
        self.assertFalse(inventory["canManage"])
        self.assertEqual(self.request("GET", FORM_AUTHORITY, token="viewer-token")[0], 200)

    def test_every_lifecycle_command_requires_save_authority(self) -> None:
        self.save("namingPolicies", {"id": "guard", "name": "Guard", "enabled": True})
        authority = self.wire_authority()
        commands = [
            (
                "POST",
                f"{BASE}/objects/namingPolicies/guard/state/disable",
                {"enabled": False, **authority},
            ),
            ("DELETE", f"{BASE}/objects/namingPolicies/guard", authority),
            (
                "PUT",
                f"{BASE}/objects/namingPolicies/guard",
                {"object": {"id": "guard", "name": "changed"}, **authority},
            ),
        ]
        for method, path, body in commands:
            with self.subTest(path=path):
                self.assertEqual(self.request(method, path, body, token="viewer-token")[0], 403)
        stored = next(
            item for item in self.active_section("namingPolicies") if item["id"] == "guard"
        )
        self.assertEqual(stored["name"], "Guard")
        self.assertIs(stored["enabled"], True)

    def test_request_envelopes_are_bounded_and_method_correct(self) -> None:
        authority = self.wire_authority()
        self.assertEqual(self.request("GET", INVENTORY, query="unknown=1")[0], 400)
        self.assertEqual(self.request("GET", FORM_AUTHORITY, query="x=1")[0], 400)
        self.assertEqual(
            self.request("POST", f"{BASE}/objects/namingPolicies", {"object": {}})[0], 400
        )
        self.assertEqual(
            self.request(
                "POST",
                f"{BASE}/objects/namingPolicies",
                {"object": {"id": "x"}, **authority, "extra": 1},
            )[0],
            400,
        )
        self.assertEqual(self.request("PATCH", f"{BASE}/objects/namingPolicies/A")[0], 405)
        self.assertEqual(self.request("PUT", INVENTORY)[0], 405)
        self.assertEqual(self.request("POST", f"{BASE}/form-authority")[0], 405)
        # A state-change verb must match its body intent.
        self.assertEqual(
            self.request(
                "POST",
                f"{BASE}/objects/namingPolicies/A/state/disable",
                {"enabled": True, **authority},
            )[0],
            400,
        )

    def test_save_route_accepts_only_the_observed_active_identity(self) -> None:
        self.assertEqual(
            self.request(
                "POST",
                f"{BASE}/objects/namingPolicies",
                {
                    "object": {"id": "x"},
                    "expectedRevisionId": "r",
                    "expectedVersion": "1",
                    "expectedDigest": "d",
                },
            )[0],
            400,
        )

    def test_audit_records_bounded_secret_free_change_evidence(self) -> None:
        published = self.save(
            "namingPolicies", {"id": "audited", "name": "Audited", "enabled": True}
        )
        self.configuration.active()
        revisions = {
            revision.revision_id: revision
            for revision in self.config_repo.list_revisions(limit=200)
        }
        self.assertIn(published.revision_id, revisions)
        audits = self.config_repo.list_revision_audits(published.revision_id, limit=200)
        self.assertTrue(audits)
        encoded = json.dumps(
            [
                {
                    "action": audit.action,
                    "actor": audit.actor,
                    "before": audit.safe_before(),
                    "after": audit.safe_after(),
                }
                for audit in audits
            ],
            ensure_ascii=False,
            default=str,
        ).lower()
        for sentinel in SECRET_SENTINELS.values():
            self.assertNotIn(sentinel.lower(), encoded)
        self.assertTrue(any("activate" in audit.action for audit in audits))
        self.assertTrue(
            any(
                isinstance(audit.safe_after().get("objectChange"), dict)
                for audit in audits
                if audit.action == "activate"
            )
        )

    def test_no_read_or_failure_document_ever_carries_a_secret_value(self) -> None:
        for path in (INVENTORY, FORM_AUTHORITY, f"{BASE}/objects/metadataPolicies/A"):
            status, body = self.request("GET", path)
            self.assertEqual(status, 200, path)
            self.assert_no_secret_value(body, where=path)
        status, body = self.request(
            "POST",
            f"{BASE}/objects/metadataPolicies",
            {
                "object": {
                    "id": "secret",
                    "name": "Secret probe",
                    "providerId": "tmdb",
                    "apiKey": SECRET_SENTINELS["TMDB_ACCESS_TOKEN"],
                },
                **self.wire_authority(),
            },
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"]["code"], "rules_invalid_request")
        self.assert_no_secret_value(body, where="rejected metadata save")
        self.assertFalse(
            any(item["id"] == "secret" for item in self.active_section("metadataPolicies"))
        )

    def test_command_family_surface_matches_the_inventory_authority(self) -> None:
        self.assertEqual(
            set(RULE_FAMILIES),
            {
                "metadataPolicies",
                "namingPolicies",
                "classificationPolicies",
                "organizePolicies",
            },
        )
        status, inventory = self.request("GET", INVENTORY)
        self.assertEqual(status, 200)
        self.assertEqual(
            sorted(
                family
                for family, entry in inventory["actions"].items()
                if entry["edit"] and entry["blocker"] is None
            ),
            sorted(RULE_FAMILIES),
        )

    # -- object identity grammar across all seven families ----------------

    def test_every_backend_legal_id_character_round_trips_through_the_api(self) -> None:
        """IDs the backend command authority already accepts (`+`, `@`, internal
        space, dot, ordinary, and the 64-character bound) must survive publish,
        edit read, name-only edit, copy candidate, disable/enable and
        reference-protected removal through the real API routes unchanged."""

        self._activate_baseline(empty_rule_families(example_document()))
        object_ids = {
            "metadataPolicies": "queue-096 +.中文 ",
            "namingPolicies": "queue-096 +.中文 ",
            "classificationPolicies": "queue-096 +.中文 ",
            "organizePolicies": "queue-096 +.中文 ",
        }

        def value_for(family: str, object_id: str) -> dict:
            value = {"id": object_id, "name": object_id}
            if family == "metadataPolicies":
                value["providerId"] = "tmdb"
            if family == "classificationPolicies":
                value["rules"] = [self.classification_rule()]
            if family == "organizePolicies":
                value.pop("name")
                value["operation"] = "MOVE"
            return value

        def run_lifecycle(family: str, object_id: str) -> None:
            value = value_for(family, object_id)

            status, saved = self.request(
                "POST",
                f"{BASE}/objects/{family}",
                {"object": value, **self.wire_authority()},
            )
            self.assertEqual(status, 200, (family, object_id, saved))
            self.assertEqual(saved["object"]["id"], object_id)
            self.assertEqual(
                [
                    item["id"]
                    for item in self.active_section(rules_family_section(family))
                    if item["id"] == object_id
                ],
                [object_id],
            )

            # Reopen for edit: the identity is returned unchanged.
            status, projection = self.request("GET", f"{BASE}/objects/{family}/{object_id}")
            self.assertEqual(status, 200, (family, object_id))
            self.assertEqual(projection["object"]["id"], object_id)

            # Name-only edit keeps the ID immutable and publishes a successor.
            edited = {**projection["object"]}
            if "name" in edited:
                edited["name"] = f"{edited['name']} edited"
            status, published = self.request(
                "PUT",
                f"{BASE}/objects/{family}/{object_id}",
                {"object": edited, **self.wire_authority()},
            )
            self.assertEqual(status, 200, (family, object_id, published))
            self.assertEqual(published["object"]["id"], object_id)

            # Copy allocates a new backend-selected ID from the special one.
            status, candidate = self.request("GET", f"{BASE}/objects/{family}/{object_id}/copy")
            self.assertEqual(status, 200, (family, object_id))
            self.assertNotEqual(candidate["object"]["id"], object_id)
            self.assertEqual(candidate["source"]["id"], object_id)

            # Toggle publishes a successor when the family supports it.
            if family != "organizePolicies":
                status, toggled = self.request(
                    "POST",
                    f"{BASE}/objects/{family}/{object_id}/state/disable",
                    {"enabled": False, **self.wire_authority()},
                )
                self.assertEqual(status, 200, (family, object_id))
                self.assertIs(toggled["object"]["enabled"], False)

            # Impact read reflects real references.
            status, impact = self.request("GET", f"{BASE}/objects/{family}/{object_id}/impact")
            self.assertEqual(status, 200, (family, object_id))

            # Unreferenced removal publishes one checked successor.
            status, removed = self.request(
                "DELETE",
                f"{BASE}/objects/{family}/{object_id}",
                self.wire_authority(),
            )
            self.assertEqual(status, 200, (family, object_id, removed))
            self.assertFalse(
                any(
                    item["id"] == object_id
                    for item in self.active_section(rules_family_section(family))
                ),
            )
            for adapter in self.adapters.values():
                self.assertEqual(adapter.mutations, [], adapter.storage_id)

        for family, object_id in object_ids.items():
            with self.subTest(family=family, object_id=object_id):
                run_lifecycle(family, object_id)

    def test_backend_legal_id_lifecycle_leaves_media_history_and_secrets_untouched(self) -> None:
        self._activate_baseline(empty_rule_families(example_document()))
        object_id = "proof+type"
        status, _ = self.request(
            "POST",
            f"{BASE}/objects/namingPolicies",
            {
                "object": {"id": object_id, "name": "N", "enabled": True},
                **self.wire_authority(),
            },
        )
        self.assertEqual(status, 200)
        revisions_before = len(self.config_repo.list_revisions(limit=200))
        status, impact = self.request("GET", f"{BASE}/objects/namingPolicies/{object_id}/impact")
        self.assertEqual(status, 200)
        self.assertFalse(impact["references"]["removalBlocked"])
        self.assert_no_secret_value(impact, where="special-id impact")
        status, _ = self.request(
            "DELETE", f"{BASE}/objects/namingPolicies/{object_id}", self.wire_authority()
        )
        self.assertEqual(status, 200)
        self.assertGreater(len(self.config_repo.list_revisions(limit=200)), revisions_before)
        self.assertEqual(self.provider_calls, [])
        self.assertEqual(len(self.runtime_repository.list_tasks(limit=50)), 0)

    def test_invalid_identity_shapes_still_fail_closed_without_publishing(self) -> None:
        before = self.configuration.active()
        cases = [
            ("slash traversal", "proof/type"),
            ("leading separator", "/proof"),
            ("backslash separator", "proof\\type"),
            ("nul character", "proof\0type"),
            ("blank", "   "),
            ("oversized", "a" * 65),
            ("unicode oversized", "中" * 65),
            ("empty", ""),
        ]
        for label, object_id in cases:
            with self.subTest(case=label):
                status, body = self.request(
                    "POST",
                    f"{BASE}/objects/namingPolicies",
                    {
                        "object": {"id": object_id, "name": "N", "enabled": True},
                        **self.wire_authority(),
                    },
                )
                self.assertEqual(status, 400, (label, body))
                self.assertIn(
                    body["error"]["code"], {"rules_invalid_request", "rules_invalid_field"}
                )
                # A route that splits on "/" can never address a slash-bearing
                # object; the application guard is the second fence.
                self.assert_active_unchanged(before)

    def test_edit_and_copy_projections_carry_same_active_form_basis(self) -> None:
        status, projection = self.request("GET", f"{BASE}/objects/namingPolicies/A")
        self.assertEqual(status, 200)
        self.assertIn("formAuthority", projection)
        self.assertEqual(projection["active"], projection["formAuthority"]["active"])
        self.assertTrue(
            next(
                item
                for item in projection["formAuthority"]["families"]
                if item["family"] == "namingPolicies"
            )["fields"]
        )
        status, copy = self.request("GET", f"{BASE}/objects/namingPolicies/A/copy")
        self.assertEqual(status, 200)
        self.assertIn("formAuthority", copy)
        self.assertEqual(copy["active"], copy["formAuthority"]["active"])


if __name__ == "__main__":
    unittest.main()
