"""Exercise issued Bearer credentials through the existing business endpoints."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import time
import unittest
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from mediaflow.application.accounts import AccountService
from mediaflow.application.automation_execution_intent import activation_evidence
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
from mediaflow.application.task_scheduling import TaskSchedulingService
from mediaflow.domain.security import ApiPermission
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi
from mediaflow.resident_entry import _files_transfer_worker_context
from tests.test_sqlite_restore import run_host
from tests.test_v2_automation_operations import _document, _provider_registry_factory
from tests.test_web_account_auth import ORIGIN, request, set_cookie

FILES = "/api/resource-libraries/source/files"
ORGANIZE = "/api/operations/organize"
TOKENS = "/api/auth/tokens"
CONFIG = "/api/configuration"
AUDIT = "/api/security-audit"
SOURCE_PATH = "Folder/C/One.2001.mkv"
MEDIA_BYTES = b"isolated synthetic media"
PASSWORD = "test-password-62"


class ApiTokenFixture(unittest.TestCase):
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

    def _issue(self, api, label):
        return self._call(api, "POST", TOKENS, 201, {"name": label, "scope": "admin"})

    def _set_token_state(self, api, runtime, token, state):
        token_id = token["tokenId"]
        if state == "revoked":
            self._call(api, "POST", f"{TOKENS}/{token_id}/revoke", 200, {})
        elif state == "expired":
            before_now = datetime.now(UTC) - timedelta(seconds=1)
            with runtime._connection:
                runtime._connection.execute(
                    "UPDATE api_tokens SET expires_at=? WHERE token_id=?",
                    (before_now.isoformat(), token_id),
                )
        else:
            permissions = (
                [p.value for p in ApiPermission if p is not state]
                if isinstance(state, ApiPermission)
                else [ApiPermission.READ.value]
            )
            with runtime._connection:
                runtime._connection.execute(
                    "UPDATE api_tokens SET permissions_json=? WHERE token_id=?",
                    (json.dumps(permissions), token_id),
                )

    def _check_recovery_requeue(
        self,
        api,
        runtime,
        task_id,
        original_token,
        *,
        requeue_method,
        work,
        change_first,
        files_entry=None,
    ):
        before = self._media()
        (item,) = runtime.list_items(task_id)
        self.assertEqual("waiting_recognition", item.status.value)
        recovery = f"/api/tasks/{task_id}/items/{item.item_id}/recovery"
        original_discovery = runtime.get_media_discovery_for_task(task_id)
        if files_entry is None:
            detail = self._call(api, "GET", recovery, 200, token=original_token)
            decided = self._call(
                api,
                "POST",
                f"{recovery}/decision",
                200,
                {
                    "kind": "recognition",
                    "expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"],
                    "recognitionTypeId": "C",
                },
                token=original_token,
            )
            command = {"expectedCheckpointVersion": decided["checkpoint"]["checkpoint_version"]}
            continuation, readback, accepted_status = f"{recovery}/continue", recovery, 202
        else:
            preparation = f"{ORGANIZE}/discoveries/{original_discovery.discovery_id}"
            detail = self._call(api, "GET", preparation, 200, token=original_token)
            readback = f"{ORGANIZE}/intents/{detail['intentId']}"
            intent = self._call(api, "GET", readback, 200, token=original_token)
            (intent_item,) = intent["items"]
            saved = self._call(
                api,
                "POST",
                f"{readback}/items/{intent_item['itemId']}/choice",
                200,
                {
                    "expectedVersion": intent["version"],
                    "expectedItemVersion": intent_item["version"],
                    "recognitionTypeId": "C",
                    "namingPolicyId": "A",
                    "classificationPolicyId": "A",
                    "organizePolicyId": "A",
                },
                token=original_token,
            )
            self.assertEqual("C", saved["items"][0]["choice"]["recognitionTypeId"])
            if files_entry == "analyze":
                continuation, accepted_status = f"{preparation}/analyze", 200
                command = {"expectedVersion": detail["version"]}
            else:
                continuation, accepted_status = f"{readback}/previews", 201
                command = {"expectedVersion": saved["version"]}
        original_task = runtime.get_task(task_id)
        original_state = runtime.get_task_scheduling(task_id)
        self.assertEqual("waiting_human", original_state.queue_state.value)
        self.assertEqual(original_token["tokenId"], original_state.admission_principal)
        original_results = runtime.list_results(task_id)
        original_discovery = runtime.get_media_discovery_for_task(task_id)

        if change_first:
            saved_detail = self._call(api, "GET", readback, 200)
            requeue = getattr(runtime, requeue_method)
            refusals = [
                ("revoked", 401, "unauthorized"),
                ("expired", 401, "unauthorized"),
                (ApiPermission.SUBMIT_DRY_RUN, 403, "forbidden"),
            ]
            if files_entry is not None:
                refusals.append((ApiPermission.MANAGE_MANUAL_ORGANIZE, 403, "forbidden"))
            with self._open(self.database) as (authority_api, authority_runtime, _, _):
                for state, status, code in refusals:
                    with self.subTest(state=state):
                        current = self._issue(authority_api, state)

                        def change_then_requeue(*args, **kwargs):
                            # HTTP already authenticated; commit through the other connection.
                            self._set_token_state(authority_api, authority_runtime, current, state)
                            return requeue(*args, **kwargs)

                        with patch.object(runtime, requeue_method, change_then_requeue):
                            refused = self._call(
                                api, "POST", continuation, status, command, token=current
                            )["error"]
                        self.assertEqual(code, refused["code"])
                        self.assertEqual("no_new_work_admitted", refused["details"]["durableState"])
                        self.assertEqual("none", refused["details"]["sideEffects"])
                        self.assertIn("use a current credential", refused["details"]["nextAction"])
                        self.assertIn(
                            "this same item"
                            if files_entry is None
                            else "this same organizing work",
                            refused["details"]["nextAction"],
                        )
                        self.assertEqual((original_task,), runtime.list_tasks())
                        self.assertEqual(original_state, runtime.get_task_scheduling(task_id))
                        self.assertEqual(original_results, runtime.list_results(task_id))
                        self.assertEqual(
                            original_discovery, runtime.get_media_discovery_for_task(task_id)
                        )
                        self.assertEqual(saved_detail, self._call(api, "GET", readback, 200))
                        self.assertEqual(before, self._media())
            admitted = self._call(api, "POST", continuation, accepted_status, command)
        else:
            current = self._issue(api, "recovery")
            self._set_token_state(api, runtime, original_token, "revoked")
            admitted = self._call(
                api, "POST", continuation, accepted_status, command, token=current
            )
            self._set_token_state(api, runtime, current, "revoked")

        if files_entry is None:
            self.assertEqual(task_id, admitted["taskId"])
            self.assertEqual("none", admitted["sideEffects"])
        elif files_entry == "analyze":
            self.assertEqual(task_id, admitted["organizeTaskId"])
            self.assertEqual("analyzing", admitted["status"])
        else:
            self.assertEqual(original_discovery.discovery_id, admitted["analysis"]["discoveryId"])
            self.assertEqual("analyzing", admitted["analysis"]["phase"])
        queued = runtime.get_task_scheduling(task_id)
        self.assertEqual(
            ("queued", "analysis"), (queued.queue_state.value, queued.machine_stage.value)
        )
        self.assertEqual(before, self._media())
        work()
        if files_entry is None:
            detail = self._call(api, "GET", recovery, 200)
            self.assertTrue(detail["manualRecoveryAnalysisReady"], detail)
            self.assertEqual("waiting_human", detail["native_analysis"]["queue_state"])
            summary = self._call(
                api,
                "POST",
                f"{recovery}/prepare-summary",
                201,
                {"expectedCheckpointVersion": detail["checkpoint"]["checkpoint_version"]},
            )
            self.assertFalse(summary["hasExecutionAuthority"])
            preview_id = summary["preview_id"]
        else:
            detail = self._call(api, "GET", preparation, 200)
            self.assertEqual(task_id, detail["organizeTaskId"])
            preview_id = detail["previewId"]
            self.assertIsNotNone(preview_id)
        if original_discovery is not None:
            self.assertNotEqual(original_discovery.preview_id, preview_id)
        preview = self._call(api, "GET", f"{ORGANIZE}/previews/{preview_id}", 200)
        self.assertTrue(preview["zeroMutation"])
        (ready,) = [entry for entry in preview["items"] if entry["status"] == "previewed"]
        self.assertEqual("C", ready["plan"]["recognitionType"])
        self.assertEqual((), runtime.list_manual_execution_authorizations_for_preview(preview_id))
        (task,) = runtime.list_tasks()
        self.assertEqual(
            (
                task_id,
                original_task.configuration_snapshot_id,
                original_task.configuration_snapshot_digest,
            ),
            (task.task_id, task.configuration_snapshot_id, task.configuration_snapshot_digest),
        )
        finished = runtime.get_task_scheduling(task_id)
        self.assertEqual("waiting_human", finished.queue_state.value)
        self.assertEqual(original_state.admission_principal, finished.admission_principal)
        self.assertEqual(original_state.admission_request_id, finished.admission_request_id)
        self.assertEqual(original_results, runtime.list_results(task_id))
        self.assertEqual(before, self._media())

    def _media(self):
        return {
            path.relative_to(self.root).as_posix(): path.read_bytes() if path.is_file() else None
            for folder in (self.root / "source", self.target)
            for path in folder.rglob("*")
        }


class ApiTokenBusinessAuthorityTests(ApiTokenFixture):
    def _run_files_recovery(self, *, change_first, files_entry=None):
        for configuration in self.document["recognitionConfigurations"]:
            configuration["matches"] = []
        with self._open(self.database) as (api, runtime, managed, accounts):
            _, admin = self._start(api, accounts)
            active = managed.active()
            worker_id = "token-files-recovery"
            api._worker_service.register_worker(
                worker_id,
                worker_id,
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
                worker_id=worker_id,
            )
            admitted = self._call(
                api,
                "POST",
                f"{FILES}/discoveries",
                202,
                {"paths": [SOURCE_PATH], "autoPrepare": True, "requestId": str(uuid4())},
                token=admin,
            )
            task_id = admitted["organizeTaskId"]

            def work():
                for _ in range(8):
                    self.assertIsNotNone(worker.run_next())
                    if runtime.get_task_scheduling(task_id).queue_state.value == "waiting_human":
                        return
                self.fail("the Files worker did not reach a human decision boundary")

            work()
            self._check_recovery_requeue(
                api,
                runtime,
                task_id,
                admin,
                requeue_method="requeue_scheduled_analysis",
                work=work,
                change_first=change_first,
                files_entry=files_entry,
            )

    def test_files_recovery_checks_current_token_at_requeue(self):
        self._run_files_recovery(change_first=True)

    def test_files_recovery_analysis_survives_revocation_after_requeue(self):
        self._run_files_recovery(change_first=False)

    def test_files_dialog_analysis_checks_current_token_at_requeue(self):
        self._run_files_recovery(change_first=True, files_entry="analyze")

    def test_files_dialog_analysis_survives_revocation_after_requeue(self):
        self._run_files_recovery(change_first=False, files_entry="analyze")

    def test_files_intent_analysis_checks_current_token_at_requeue(self):
        self._run_files_recovery(change_first=True, files_entry="previews")

    def test_files_intent_analysis_survives_revocation_after_requeue(self):
        self._run_files_recovery(change_first=False, files_entry="previews")

    def test_issued_bearers_keep_business_permissions_and_exact_execution_gates(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            before = self._media()
            files = self._call(api, "GET", f"{FILES}?path=Folder/C", 200, token=reader)
            self.assertIn("One.2001.mkv", json.dumps(files))
            self._call(api, "GET", "/api/tasks", 200, token=reader)
            self._call(api, "GET", AUDIT, 403, token=reader)
            first = managed.active()
            policy = {**first.document["classificationPolicies"][0], "name": "Published by script"}
            rule_path = "/api/operations/rules/objects/classificationPolicies/A"
            rule_body = {
                "object": policy,
                "expectedRevisionId": first.revision_id,
                "expectedVersion": first.revision_sequence,
                "expectedDigest": first.digest,
            }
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
            self.assertEqual(active.revision_id, published["configuration"]["revisionId"])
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

            # Remove permission after authentication but before the exact
            # authorization would be consumed. The preparation remains readable.
            admit = runtime.admit_manual_execution

            def remove_execution_permission(*args, **kwargs):
                with runtime._connection:
                    runtime._connection.execute(
                        "UPDATE api_tokens SET permissions_json=? WHERE token_id=?",
                        (
                            json.dumps(
                                [
                                    p.value
                                    for p in ApiPermission
                                    if p
                                    not in (
                                        ApiPermission.EXECUTE_MANUAL_ORGANIZE,
                                        ApiPermission.CANCEL_JOB,
                                    )
                                ]
                            ),
                            admin["tokenId"],
                        ),
                    )
                return admit(*args, **kwargs)

            with patch.object(runtime, "admit_manual_execution", remove_execution_permission):
                self._call(api, "POST", execute_path, 403, command, token=admin)
            self.assertEqual(before, self._media())
            self.assertEqual((), runtime.list_manual_executions_for_preview(preview["previewId"]))
            self._call(api, "POST", execute_path, 403, command, token=admin)
            self._call(
                api,
                "POST",
                f"/api/tasks/{task.task_id}/cancel",
                403,
                {"expectedUpdatedAt": control["lifecycle"]["version"]},
                token=admin,
            )
            self._call(api, "GET", f"{ORGANIZE}/previews/{preview['previewId']}", 200, token=reader)

            with runtime._connection:
                runtime._connection.execute(
                    "UPDATE api_tokens SET permissions_json=? WHERE token_id=?",
                    (json.dumps([p.value for p in ApiPermission]), admin["tokenId"]),
                )
            admitted = self._call(api, "POST", execute_path, 202, command, token=admin)
            self.assertEqual(
                admin["tokenId"],
                runtime.list_manual_executions_for_preview(preview["previewId"])[0].actor,
            )
            self.assertEqual(task.task_id, admitted["taskId"])
            audit = self._call(api, "GET", AUDIT, 200, token=admin)
            self._call(api, "POST", f"{TOKENS}/{admin['tokenId']}/revoke", 200, {})
            self._call(api, "POST", execute_path, 401, command, token=admin)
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

            for token in (admin, reader):
                self.assertNotIn(token["token"], json.dumps(audit))
                self.assertIn(token["tokenId"], {item["principal_id"] for item in audit["items"]})

    def test_files_transfer_and_delete_keep_admission_after_revocation(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            alternate = self._call(api, "POST", TOKENS, 201, {"name": "other", "scope": "admin"})
            source_dir = self.root / "source" / "Media"
            destination = source_dir / "Copied"
            destination.mkdir()
            trash = source_dir / "remove.txt"
            trash.write_text("confirmed for deletion", encoding="utf-8")
            active = managed.active()
            transfer = f"{FILES}/transfers"
            impact = self._call(
                api,
                "GET",
                f"{FILES}/transfer-impact?path={SOURCE_PATH}&to=source&toPath=Copied"
                "&operation=copy&conflict=fail",
                200,
                token=admin,
            )
            copy_id = str(uuid4())
            payload = {
                "operation": "copy",
                "paths": [SOURCE_PATH],
                "destinationResourceLibraryId": "source",
                "destinationDirectory": "Copied",
                "conflictMode": "fail",
                "manifestDigest": impact["manifestDigest"],
                "requestId": copy_id,
            }
            self._call(api, "POST", transfer, 403, payload, token=reader)
            # Revoke through the real HTTP command just before the normal write.
            doomed = self._call(api, "POST", TOKENS, 201, {"name": "doomed", "scope": "admin"})
            admit = runtime.admit_files_transfer

            def revoke_then_admit(*args, **kwargs):
                self._call(api, "POST", f"{TOKENS}/{doomed['tokenId']}/revoke", 200, {})
                return admit(*args, **kwargs)

            with patch.object(runtime, "admit_files_transfer", revoke_then_admit):
                self._call(api, "POST", transfer, 401, payload, token=doomed)
            self._call(api, "GET", f"{transfer}/{copy_id}", 404)
            self.assertEqual((), runtime.list_tasks())
            self._call(api, "POST", transfer, 202, payload, token=admin)
            copied = self._call(api, "GET", f"{transfer}/{copy_id}", 200)
            self.assertEqual(copy_id, copied["taskId"])
            self.assertEqual("QUEUED", copied["status"])

            delete_id = str(uuid4())
            impact = self._call(
                api, "GET", f"{FILES}/delete-impact?path=remove.txt", 200, token=admin
            )
            command = {
                "operation": "delete",
                "paths": ["remove.txt"],
                "confirmationDigest": impact["scopeDigest"],
                "requestId": delete_id,
            }
            self._call(api, "POST", f"{FILES}/commands", 202, command, token=admin)
            self._call(api, "POST", f"{FILES}/commands", 409, command, token=alternate)
            self.assertTrue(trash.exists())
            self.assertEqual([], list(destination.iterdir()))
            for task_id in (copy_id, delete_id):
                task = runtime.get_task(task_id)
                self.assertEqual(active.revision_id, task.configuration_snapshot_id)
                row = runtime.get_files_transfer_for_task(task_id)
                evidence = json.loads(row.authority_json)
                self.assertEqual(admin["tokenId"], evidence["apiTokenId"])
                self.assertEqual(task_id, evidence["requestId"])
                self.assertNotIn(admin["token"], row.authority_json)
            self._call(api, "POST", f"{TOKENS}/{admin['tokenId']}/revoke", 200, {})
            self._call(api, "POST", f"{FILES}/commands", 401, command, token=admin)

        bootstrap = self.root / "worker-bootstrap.json"
        bootstrap.write_text(json.dumps(self._bootstrap(self.database)), encoding="utf-8")
        with (
            self._open(self.database) as (api, runtime, managed, _),
            SQLiteTaskRepository(self.database) as worker_repository,
            _files_transfer_worker_context(
                managed.load_published_runtime(active.document), str(bootstrap), worker_repository
            ) as worker,
        ):
            finished = [worker.run_next(), worker.run_next()]
            self.assertEqual({copy_id, delete_id}, {transfer.task_id for transfer in finished})
            self.assertIsNone(worker.run_next())
            self.assertTrue(self.source.exists())
            self.assertEqual(MEDIA_BYTES, (destination / self.source.name).read_bytes())
            self.assertFalse(trash.exists())
            copied = self._call(api, "GET", f"{FILES}/transfers/{copy_id}", 200)
            deleted = self._call(api, "GET", f"{FILES}/deletes/{delete_id}", 200)
            self.assertEqual("SUCCESS", copied["status"])
            self.assertEqual("SUCCESS", deleted["status"])
            self.assertEqual(2, len(runtime.list_tasks()))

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
