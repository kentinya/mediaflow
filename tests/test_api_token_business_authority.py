"""Exercise issued Bearer credentials through the existing business endpoints."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import time
import unittest
from contextlib import contextmanager
from pathlib import Path

from mediaflow.application.accounts import AccountService
from mediaflow.application.automation_execution_intent import activation_evidence
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
from mediaflow.application.task_scheduling import TaskSchedulingService
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_configuration_package_exchange import canonical_digest
from tests.test_sqlite_restore import run_host
from tests.test_v2_automation_operations import _DEFINITION, _document, _provider_registry_factory
from tests.test_web_account_auth import ORIGIN, request, set_cookie

FILES = "/api/resource-libraries/source/files"
ORGANIZE = "/api/operations/organize"
TOKENS = "/api/auth/tokens"
CONFIG = "/api/configuration"
AUDIT = "/api/security-audit"
DEFINITIONS = "/api/automation/task-definitions"
SOURCE_PATH = "Folder/C/One.2001.mkv"
MEDIA_BYTES = b"isolated synthetic media"
PASSWORD = "test-password-62"


class ApiTokenBusinessAuthorityTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.database = self.root / "runtime.sqlite3"
        self.source = self.root / "source" / "Media" / SOURCE_PATH
        self.source.parent.mkdir(parents=True)
        self.source.write_bytes(MEDIA_BYTES)
        old = time.time() - 86400
        os.utime(self.source, (old, old))
        self.target = self.root / "target"
        for directory in ("Movies", "TV Shows"):
            (self.target / directory).mkdir(parents=True)
        self.document = _document(self.root)
        self.document["resourceLibraries"][0]["displayRootPath"] = str(
            self.root / "source" / "Media"
        )
        self.cookie = None

    @staticmethod
    def _bootstrap(database):
        return {"version": 1, "persistence": {"databasePath": str(database)}}

    @contextmanager
    def _open(self, database):
        bootstrap = self._bootstrap(database)
        with (
            SQLiteTaskRepository(database) as runtime,
            SQLiteConfigurationRepository(database) as configuration,
        ):
            accounts = AccountService(runtime)
            managed = ManagedConfigurationService(
                configuration,
                bootstrap_database_path=str(database),
                bootstrap_document=bootstrap,
            )
            api = MediaFlowApi(
                runtime,
                account_service=accounts,
                configuration_service=managed,
                bootstrap_document=bootstrap,
                metadata_provider_registry_factory=_provider_registry_factory,
            )
            yield api, runtime, managed, accounts

    def _call(self, api, method, path, status, body=None, *, token=None, cookie=None):
        route, _, query = path.partition("?")
        if cookie is None and token is None:
            cookie = self.cookie
        actual, response, _ = request(
            api,
            method,
            route,
            query=query,
            document=body,
            cookie=cookie,
            origin=ORIGIN,
            authorization=None if token is None else f"Bearer {token['token']}",
        )
        self.assertEqual(status, actual, f"{method} {route}: {response}")
        return response

    def _start(self, api, accounts):
        code, _ = accounts.issue_first_admin_code()
        status, _, headers = request(
            api,
            "POST",
            "/api/auth/bootstrap",
            origin=ORIGIN,
            document={"code": code, "username": "admin", "password": PASSWORD},
        )
        self.assertEqual(201, status)
        self.cookie = set_cookie(headers).split(";", 1)[0]
        self._call(api, "POST", f"{CONFIG}/publish", 200, {"document": self.document})
        reader = self._call(api, "POST", TOKENS, 201, {"name": "monitor"})
        admin = self._call(api, "POST", TOKENS, 201, {"name": "manager", "scope": "admin"})
        return reader, admin

    def _active_id(self, api, *, token):
        status = self._call(api, "GET", f"{CONFIG}/status", 200, token=token)
        return status["active"]["revisionId"]

    def _media(self):
        return {
            path.relative_to(self.root).as_posix(): path.read_bytes() if path.is_file() else None
            for folder in (self.root / "source", self.target)
            for path in folder.rglob("*")
        }

    def test_issued_bearers_keep_business_permissions_and_exact_execution_gates(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            before = self._media()
            files = self._call(api, "GET", f"{FILES}?path=Folder/C", 200, token=reader)
            self.assertIn("One.2001.mkv", json.dumps(files))
            self._call(api, "GET", "/api/tasks", 200, token=reader)
            self._call(api, "GET", AUDIT, 403, token=reader)
            first = managed.active()
            rule = {**first.document["recognitionRules"][2], "name": "Published by script"}
            rule_path = (
                f"{CONFIG}/revisions/{first.revision_id}/objects/recognitionRules/{rule['id']}"
            )
            rule_body = {"object": rule, "expectedVersion": first.version}
            self._call(api, "PUT", rule_path, 403, rule_body, token=reader, cookie=self.cookie)
            self._call(
                api, "POST", f"{FILES}/organize", 403, {"paths": [SOURCE_PATH]}, token=reader
            )
            self.assertEqual(first, managed.active())
            self.assertEqual((), runtime.list_tasks())
            self.assertEqual((), runtime.list_manual_intents())
            self.assertEqual(before, self._media())

            published = self._call(api, "PUT", rule_path, 200, rule_body, token=admin)
            active = managed.active()
            self.assertNotEqual(first.revision_id, active.revision_id)
            self.assertEqual(active.revision_id, published["revisionId"])
            self.assertEqual(active.revision_id, self._active_id(api, token=reader))
            self.assertEqual(
                admin["tokenId"], activation_evidence(managed.repository, active).actor
            )
            revision = self._call(
                api, "GET", f"{CONFIG}/revisions/{active.revision_id}", 200, token=reader
            )
            self.assertIn("Published by script", json.dumps(revision))
            self._call(api, "PUT", rule_path, 409, rule_body, token=admin)
            self._call(
                api, "POST", f"{FILES}/organize", 400, {"paths": ["../One.2001.mkv"]}, token=admin
            )
            self.assertEqual(active, managed.active())
            self.assertEqual((), runtime.list_tasks())
            self.assertEqual((), runtime.list_manual_intents())

            api._worker_service.register_worker(
                "token-worker",
                "Token journey worker",
                10.0,
                ("organize", "manual_organize", "media_discovery"),
                configuration_snapshot_id=active.revision_id,
                configuration_snapshot_digest=active.digest,
            )
            worker = ManualTaskEngineWorker(
                runtime,
                TaskSchedulingService(runtime, capacity=100),
                api._media_discovery,
                api._manual_execution,
                worker_id="token-worker",
            )
            intent = self._call(
                api, "POST", f"{FILES}/organize", 201, {"paths": [SOURCE_PATH]}, token=admin
            )
            item = intent["items"][0]
            intent = self._call(
                api,
                "POST",
                f"{ORGANIZE}/intents/{intent['intentId']}/items/{item['itemId']}/choice",
                200,
                {
                    "expectedVersion": intent["version"],
                    "expectedItemVersion": item["version"],
                    "recognitionTypeId": "C",
                    "namingPolicyId": "A",
                    "classificationPolicyId": "A",
                    "organizePolicyId": "A",
                },
                token=admin,
            )
            analysis_path = f"{ORGANIZE}/intents/{intent['intentId']}/previews"
            analysis_body = {"expectedVersion": intent["version"]}
            self._call(api, "POST", analysis_path, 403, analysis_body, token=reader)
            self.assertEqual((), runtime.list_tasks())
            analysis = self._call(api, "POST", analysis_path, 201, analysis_body, token=admin)
            discovery = api._media_discovery.get(analysis["analysis"]["discoveryId"])
            self.assertEqual("analyzing", analysis["analysis"]["phase"])
            task = runtime.get_task(discovery.organize_task_id)
            self.assertEqual(active.revision_id, task.configuration_snapshot_id)

            control = self._call(api, "GET", f"/api/tasks/{task.task_id}", 200, token=reader)
            self._call(
                api,
                "POST",
                f"/api/tasks/{task.task_id}/cancel",
                403,
                {"expectedUpdatedAt": control["lifecycle"]["version"]},
                token=reader,
            )
            self.assertEqual(task, runtime.get_task(task.task_id))
            for _ in range(8):
                self.assertIsNotNone(worker.run_next())
                discovery = api._media_discovery.get(discovery.discovery_id)
                if discovery.preview_id is not None:
                    break
            self.assertIsNotNone(discovery.preview_id)
            preview = self._call(
                api, "GET", f"{ORGANIZE}/previews/{discovery.preview_id}", 200, token=admin
            )
            self.assertTrue(preview["zeroMutation"])
            self.assertTrue(preview["actions"]["execute"]["available"], preview["items"])
            plan = preview["items"][0]["plan"]
            self.assertEqual("C", plan["recognitionType"])
            self.assertEqual(before, self._media())

            execute_path = f"{ORGANIZE}/previews/{preview['previewId']}/execute"
            command = {
                "confirmation": True,
                "itemIds": preview["executionCandidateItemIds"],
                "expectedIntentVersion": intent["version"],
            }
            original_tasks = runtime.list_tasks()
            for token, payload, status, code in (
                (reader, command, 403, "forbidden"),
                (admin, {**command, "confirmation": False}, 400, "invalid_request"),
                (admin, {**command, "allowOverwrite": True}, 409, "scope_changed"),
                (admin, {**command, "allowSourceCleanup": True}, 409, "scope_changed"),
            ):
                refused = self._call(api, "POST", execute_path, status, payload, token=token)
                self.assertEqual(code, refused["error"]["code"])
                self.assertEqual(original_tasks, runtime.list_tasks())
                self.assertEqual(before, self._media())
                self.assertEqual(
                    (), runtime.list_manual_executions_for_preview(preview["previewId"])
                )

            self._call(api, "POST", execute_path, 202, command, token=admin)
            self.assertEqual(before, self._media())
            self.assertIsNotNone(worker.run_next())
            outcome = self._call(
                api,
                "GET",
                f"{CONFIG}/packages/export/results?taskId={task.task_id}",
                200,
                token=reader,
            )
            self.assertEqual(1, len(outcome["results"]))
            result = runtime.list_results(task.task_id)[0]
            self.assertEqual(
                ("C", "A", "A"),
                (result.recognition_type, result.naming_policy_id, result.classification_policy_id),
            )
            self.assertEqual("verified_complete", result.effect_certainty)
            self.assertFalse(self.source.exists())
            self.assertEqual(
                [MEDIA_BYTES], [path.read_bytes() for path in self.target.rglob("*.mkv")]
            )
            self.assertIsNone(worker.run_next())

            audit = self._call(api, "GET", AUDIT, 200, token=admin)
            for token in (admin, reader):
                self.assertNotIn(token["token"], json.dumps(audit))
                self.assertIn(token["tokenId"], {item["principal_id"] for item in audit["items"]})

    def test_automation_entry_rejects_token_grants_and_keeps_existing_authority(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            first = managed.active()
            definition = {**_DEFINITION, "enabled": True}
            create = {
                "revisionId": first.revision_id,
                "expectedVersion": first.version,
                "object": definition,
            }
            candidate = {**first.document, "automationTaskDefinitions": [definition]}
            publish = {
                "document": candidate,
                "expectedActiveRevisionId": first.revision_id,
                "expectedActiveVersion": first.version,
                "expectedActiveDigest": first.digest,
            }
            package = self._call(
                api, "GET", f"{CONFIG}/packages/export/configuration", 200, token=admin
            )
            package["payload"]["document"]["automationTaskDefinitions"] = [definition]
            package["payload"]["documentDigest"] = canonical_digest(package["payload"]["document"])
            package["packageDigest"] = canonical_digest(package["payload"])
            for path, body in (
                (DEFINITIONS, create),
                (f"{CONFIG}/publish", publish),
                (f"{CONFIG}/packages", {"package": package}),
            ):
                refused = self._call(api, "POST", path, 403, body, token=admin)
                self.assertEqual(
                    "automation_execution_permission_required", refused["error"]["code"]
                )
                self.assertEqual(first, managed.active())
                self.assertEqual((), runtime.list_tasks())

            self._call(api, "POST", DEFINITIONS, 200, create)
            active = managed.active()
            previous_intents = activation_evidence(managed.repository, active).after[
                "automationExecutionIntents"
            ]
            self.assertEqual(1, len(previous_intents))
            update = {
                "revisionId": active.revision_id,
                "expectedVersion": active.version,
                "object": {**definition, "itemLimit": definition["itemLimit"] + 1},
            }
            self._call(api, "PUT", f"{DEFINITIONS}/{definition['id']}", 403, update, token=admin)
            detail_path = f"/api/operations/automation/task-definitions/{definition['id']}"
            token_detail = self._call(api, "GET", detail_path, 200, token=admin)
            action = token_detail["definition"]["actions"]["runOnce"]
            self.assertFalse(action["available"])
            self.assertEqual("Run once requires an administrator Web session", action["reason"])
            once = action["path"]
            command = {"admissionRequestId": "token-run-once"}
            for token in (reader, admin):
                self._call(api, "POST", once, 403, command, token=token, cookie=self.cookie)
            self.assertEqual((), runtime.list_tasks())
            self.assertEqual(active, managed.active())

            self._call(api, "POST", once, 202, {"admissionRequestId": "web-run-once"})
            original_tasks = runtime.list_tasks()
            self.assertEqual(1, len(original_tasks))
            self.assertEqual(active.revision_id, original_tasks[0].configuration_snapshot_id)
            unchanged = self._call(
                api, "GET", f"{CONFIG}/packages/export/configuration", 200, token=admin
            )
            self._call(api, "POST", f"{CONFIG}/packages", 200, {"package": unchanged}, token=admin)
            successor = managed.active()
            self.assertNotEqual(successor.revision_id, active.revision_id)
            self.assertEqual(
                previous_intents,
                activation_evidence(managed.repository, successor).after[
                    "automationExecutionIntents"
                ],
            )
            self.assertEqual(original_tasks, runtime.list_tasks())
            task_path = f"/api/tasks/{original_tasks[0].task_id}"
            detail = self._call(api, "GET", task_path, 200, token=admin)
            cancelled = self._call(
                api,
                "POST",
                f"{task_path}/cancel",
                200,
                {"expectedUpdatedAt": detail["lifecycle"]["version"]},
                token=admin,
            )
            self.assertEqual("cancelled", cancelled["lifecycle"]["state"])
            self.assertEqual(MEDIA_BYTES, self.source.read_bytes())
            self.assertEqual([], list(self.target.rglob("*.mkv")))

    def test_reopen_and_host_restore_preserve_token_permissions_active_and_audit(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            revoked = self._call(api, "POST", TOKENS, 201, {"name": "retired", "scope": "admin"})
            self._call(api, "POST", f"{TOKENS}/{revoked['tokenId']}/revoke", 200, {})
            active_id = managed.active().revision_id
            self.assertEqual(active_id, self._active_id(api, token=reader))
            package = self._call(
                api, "GET", f"{CONFIG}/packages/export/configuration", 200, token=admin
            )
            for credential in (reader, admin, revoked):
                self.assertNotIn(credential["token"], json.dumps(package))
                self.assertNotIn(credential["tokenId"], json.dumps(package))
            self.assertNotIn(self.cookie.split("=", 1)[1], json.dumps(package))
            self._call(api, "POST", f"{CONFIG}/packages", 200, {"package": package}, token=admin)
            active = managed.active()
            self.assertEqual(3, len(self._call(api, "GET", TOKENS, 200)["items"]))

        backup = self.root / "backup.sqlite3"
        restored = self.root / "restored.sqlite3"
        source_digest = hashlib.sha256(self.database.read_bytes()).hexdigest()
        for database, arguments in (
            (self.database, ("backup", "--output", str(backup))),
            (restored, ("restore", str(backup), "--confirm-empty-destination")),
        ):
            config = self.root / f"{database.stem}.json"
            config.write_text(json.dumps(self._bootstrap(database)), encoding="utf-8")
            code, _, error = run_host(config, *arguments)
            self.assertEqual(0, code, error)
        self.assertEqual(source_digest, hashlib.sha256(self.database.read_bytes()).hexdigest())

        for database in (self.database, restored):
            with self._open(database) as (api, runtime, managed, _):
                self.assertEqual(
                    (active.revision_id, active.digest),
                    (managed.active().revision_id, managed.active().digest),
                )
                self.assertEqual(active.revision_id, self._active_id(api, token=reader))
                self._call(api, "GET", AUDIT, 403, token=reader)
                audit = self._call(api, "GET", AUDIT, 200, token=admin)
                self.assertIn(reader["tokenId"], {item["principal_id"] for item in audit["items"]})
                self._call(api, "GET", "/api/tasks", 401, token=revoked)
                listed = {
                    item["tokenId"]: item for item in self._call(api, "GET", TOKENS, 200)["items"]
                }
                self.assertEqual(3, len(listed))
                for token in (reader, admin, revoked):
                    item = listed[token["tokenId"]]
                    self.assertEqual(token["scope"], item["scope"])
                    self.assertEqual(token["permissions"], item["permissions"])
                    self.assertNotIn(token["token"], json.dumps(listed))
                    self.assertNotIn(token["token"], json.dumps(audit))
                self.assertEqual("revoked", listed[revoked["tokenId"]]["status"])
                self.assertEqual(
                    ["api_token_issued", "api_token_revoked"],
                    sorted(
                        row.action
                        for row in runtime.list_account_auth_audit()
                        if revoked["tokenId"] in (row.detail or "")
                    ),
                )
