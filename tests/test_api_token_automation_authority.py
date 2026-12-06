"""Issued Bearer authority through checked publication, Scheduler and resident Worker."""

from __future__ import annotations

import copy
import json
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import uuid4

from mediaflow.application.automation import IntervalScheduler
from mediaflow.application.automation_execution_intent import activation_evidence
from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
from mediaflow.application.organizer import OrganizerExecutor
from mediaflow.application.task_scheduling import TaskSchedulingService
from mediaflow.domain.automation import AutomationTaskDefinition, SchedulerConfigurationSnapshot
from mediaflow.domain.security import ApiPermission
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION, SQLiteTaskRepository
from mediaflow.resident_entry import _automatic_task_runner, _scheduler_execution_authority
from tests import test_api_token_business_authority as business
from tests.test_configuration_package_exchange import canonical_digest
from tests.test_sqlite_restore import run_host
from tests.test_v2_automation_operations import _DEFINITION, _provider_registry_factory

WORKSPACE = "/api/operations/automation"
DETAIL = f"{WORKSPACE}/task-definitions/{_DEFINITION['id']}"
ONCE = f"{DETAIL}/run-once"
CONFIG = business.CONFIG
RECORDS = f"{WORKSPACE}/records?definition={_DEFINITION['id']}"


class ApiTokenAutomationAuthorityTests(business.ApiTokenFixture):
    def _create(self, api, managed, token, *, enabled, status=200):
        active = managed.active()
        return self._call(
            api,
            "POST",
            f"{WORKSPACE}/definitions",
            status,
            {
                "expectedRevisionId": active.revision_id,
                "expectedVersion": active.revision_sequence or active.version,
                "expectedDigest": active.digest,
                "object": dict(_DEFINITION),
                "enabled": enabled,
            },
            token=token,
        )

    def _evidence(self, managed, runtime, token):
        active = managed.active()
        audit = activation_evidence(managed.repository, active)
        self.assertEqual(token["tokenId"], audit.actor)
        evidence = audit.after["automationExecutionIntents"][_DEFINITION["id"]]
        self.assertEqual(token["tokenId"], evidence["principalId"])
        self.assertEqual(
            runtime.get_api_token(token["tokenId"]).account_id, evidence["administratorAccountId"]
        )
        self.assertNotIn(token["token"], json.dumps(audit.after))
        return evidence

    def _publish(self, api, managed, token, document, status=200):
        active = managed.active()
        return self._call(
            api,
            "POST",
            f"{CONFIG}/publish",
            status,
            {
                "document": document,
                "expectedActiveRevisionId": active.revision_id,
                "expectedActiveVersion": active.revision_sequence or active.version,
                "expectedActiveDigest": active.digest,
            },
            token=token,
        )

    def _tick(self, managed, now, *, database=None):
        active = managed.active()
        definition = AutomationTaskDefinition.from_document(
            active.document["automationTaskDefinitions"][0]
        )
        snapshot = SchedulerConfigurationSnapshot(
            active.revision_id,
            active.digest,
            100,
            (definition,),
            active.revision_sequence or active.version,
            ("source",),
            ("source",),
        )
        with SQLiteTaskRepository(database or self.database) as scheduler_repository:
            configuration = managed.load_published_runtime(active.document)
            scheduler = IntervalScheduler(
                scheduler_repository,
                configuration_snapshot_resolver=lambda: snapshot,
                execution_authority=_scheduler_execution_authority(
                    configuration, scheduler_repository
                ),
            )
            return scheduler.tick(now)

    def _work(self, task, database=None):
        database = database or self.database
        bootstrap = database.with_suffix(".json")
        bootstrap.write_text(json.dumps(self._bootstrap(database)), encoding="utf-8")
        with SQLiteTaskRepository(database) as repository:
            scheduling = TaskSchedulingService(repository, capacity=100)
            worker_id = "token-automation-worker"
            repository.register_worker(
                worker_id,
                worker_id,
                5.0,
                ("organize",),
                task.configuration_snapshot_id,
                task.configuration_snapshot_digest,
                SCHEMA_VERSION,
                datetime.now(UTC),
            )
            worker = ManualTaskEngineWorker(
                repository,
                scheduling,
                None,
                None,
                worker_id=worker_id,
                automatic_runner=_automatic_task_runner(repository, str(bootstrap), scheduling),
                notice=lambda _: None,
            )
            with patch(
                "mediaflow.resident_entry.metadata_provider_registry_from_environment",
                _provider_registry_factory,
            ):
                return worker.run_next()

    def _restore(self):
        backup = self.root / "offline-backup.sqlite3"
        restored = self.root / "restored.sqlite3"
        for database, command in (
            (self.database, ("backup", "--output", str(backup))),
            (restored, ("restore", str(backup), "--confirm-empty-destination")),
        ):
            bootstrap = database.with_suffix(".json")
            bootstrap.write_text(json.dumps(self._bootstrap(database)), encoding="utf-8")
            code, _, error = run_host(bootstrap, *command)
            self.assertEqual(0, code, error)
        return restored

    def _assert_completed(self, runtime, task, database=None):
        finished = self._work(task, database)
        self.assertIsNotNone(finished)
        self.assertEqual(task.task_id, finished.task_id)
        self.assertEqual("completed", finished.status.value, finished.error)
        self.assertEqual(task.configuration_snapshot_id, finished.configuration_snapshot_id)
        (result,) = runtime.list_results(task.task_id)
        self.assertEqual("verified_complete", result.effect_certainty, result)
        self.assertFalse(self.source.exists())
        self.assertEqual(
            [business.MEDIA_BYTES], [path.read_bytes() for path in self.target.rglob("*.mkv")]
        )

    def test_all_checked_publications_use_live_authority_and_retain_unchanged_intent(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            before = managed.active()
            self._create(api, managed, reader, enabled=True, status=403)
            self.assertEqual(before, managed.active())

            # The API's normal runtime preparation returns before the final SQLite publish.
            prepare = api._prepare_runtime_binding_for_revision
            stale = self._issue(api, "revoked before final publish")

            def prepare_then_revoke(candidate):
                binding = prepare(candidate)
                self._set_token_state(api, runtime, stale, "revoked")
                return binding

            with patch.object(api, "_prepare_runtime_binding_for_revision", prepare_then_revoke):
                self._create(api, managed, stale, enabled=True, status=401)
            self.assertEqual(before, managed.active())
            self.assertEqual((), runtime.list_tasks())

            self._create(api, managed, admin, enabled=True)
            first = self._evidence(managed, runtime, admin)
            successor = copy.deepcopy(managed.active().document)
            successor["automationTaskDefinitions"][0]["itemLimit"] += 1
            self._publish(api, managed, stale, successor, status=401)
            self._publish(api, managed, admin, successor)
            second = self._evidence(managed, runtime, admin)
            self.assertNotEqual(first["context"], second["context"])

            package = self._call(
                api, "GET", f"{CONFIG}/packages/export/configuration", 200, token=admin
            )
            self.assertNotIn(admin["tokenId"], json.dumps(package))
            self.assertNotIn("automationExecutionIntents", json.dumps(package))
            package["payload"]["document"]["automationTaskDefinitions"][0]["itemLimit"] += 1
            package["payload"]["documentDigest"] = canonical_digest(package["payload"]["document"])
            package["packageDigest"] = canonical_digest(package["payload"])
            # Stored permissions stay the authority; an older admin scope does not get promoted.
            limited = self._issue(api, "no scheduled grant")
            with runtime._connection:
                runtime._connection.execute(
                    "UPDATE api_tokens SET permissions_json=? WHERE token_id=?",
                    (
                        json.dumps(
                            [
                                p.value
                                for p in ApiPermission
                                if p is not ApiPermission.GRANT_UNATTENDED_EXECUTION
                            ]
                        ),
                        limited["tokenId"],
                    ),
                )
            active = managed.active()
            rejected = self._call(
                api, "POST", f"{CONFIG}/packages", 403, {"package": package}, token=limited
            )
            self.assertEqual("automation_execution_permission_required", rejected["error"]["code"])
            self.assertEqual(active, managed.active())
            self._call(api, "POST", f"{CONFIG}/packages", 200, {"package": package}, token=admin)
            third = self._evidence(managed, runtime, admin)
            self.assertNotEqual(second["context"], third["context"])

            self._set_token_state(api, runtime, admin, "revoked")
            document = copy.deepcopy(managed.active().document)
            document["automation"]["workerPollSeconds"] = 2
            self._publish(api, managed, limited, document)
            self.assertEqual(
                third,
                activation_evidence(managed.repository, managed.active()).after[
                    "automationExecutionIntents"
                ][_DEFINITION["id"]],
            )
            self.assertEqual((), runtime.list_tasks())

    def test_scheduled_work_outlives_publisher_revocation_and_reopens_with_same_due_time(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            self._create(api, managed, admin, enabled=True)
            active = managed.active()
            now = datetime.now(UTC)
            (queued,) = self._tick(managed, now)
            before = self._call(api, "GET", DETAIL, 200, token=reader)["definition"]
            self._set_token_state(api, runtime, admin, "revoked")
            self._call(api, "POST", ONCE, 401, {"admissionRequestId": "blocked"}, token=admin)
            self.assertTrue(self.source.exists())
        with self._open(self.database) as (api, runtime, managed, _):
            after = self._call(api, "GET", DETAIL, 200, token=reader)["definition"]
            for field in ("enabled", "executionReadiness", "nextRunAt"):
                self.assertEqual(before[field], after[field])
            self.assertTrue(after["enabled"])
            self.assertIsNotNone(after["nextRunAt"])
        restored = self._restore()
        with self._open(restored) as (api, runtime, managed, _):
            self.assertEqual(after, self._call(api, "GET", DETAIL, 200, token=reader)["definition"])
            self._assert_completed(runtime, queued, restored)
            (later,) = self._tick(managed, now + timedelta(hours=2), database=restored)
            self.assertEqual(active.revision_id, later.configuration_snapshot_id)
            rows = self._call(api, "GET", RECORDS, 200, token=reader)["items"]
            self.assertTrue(any(row["recordOutcome"]["successItems"] == 1 for row in rows), rows)

    def _run_once_recovery(self, *, change_first):
        for configuration in self.document["recognitionConfigurations"]:
            configuration["matches"] = []
        with self._open(self.database) as (api, runtime, managed, accounts):
            _, admin = self._start(api, accounts)
            self._create(api, managed, admin, enabled=False)
            admitted = self._call(
                api, "POST", ONCE, 202, {"admissionRequestId": str(uuid4())}, token=admin
            )
            task_id = admitted["taskId"]

            def work():
                finished = self._work(runtime.get_task(task_id))
                self.assertIsNotNone(finished)
                self.assertEqual(task_id, finished.task_id)

            work()
            self._check_recovery_requeue(
                api,
                runtime,
                task_id,
                admin,
                requeue_method="requeue_scheduled_task",
                work=work,
                change_first=change_first,
            )

    def test_run_once_recovery_checks_current_token_at_requeue(self):
        self._run_once_recovery(change_first=True)

    def test_run_once_recovery_analysis_survives_revocation_after_requeue(self):
        self._run_once_recovery(change_first=False)

    def test_disabled_run_once_keeps_the_original_request_after_expiry_and_restore(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            self._create(api, managed, admin, enabled=False)
            self._call(api, "POST", ONCE, 403, {"admissionRequestId": "reader"}, token=reader)
            self.assertTrue(
                self._call(api, "GET", DETAIL, 200, token=admin)["definition"]["actions"][
                    "runOnce"
                ]["available"]
            )
            request_id = str(uuid4())
            command = {"admissionRequestId": request_id}
            self._call(api, "POST", ONCE, 202, command, token=admin)
            # The caller does not need to repeat the command after losing the response.
            request_path = f"{ONCE}?admissionRequestId={request_id}"
            found = self._call(api, "GET", request_path, 200, token=admin)
            task = runtime.get_task(found["taskId"])
            state = runtime.get_task_scheduling(task.task_id)
            self.assertEqual(admin["tokenId"], state.admission_principal)
            self.assertEqual(request_id, state.admission_request_id)
            replacement = self._issue(api, "replacement")
            self._set_token_state(api, runtime, admin, "expired")
            self._call(api, "GET", request_path, 404, token=replacement)
            self._call(api, "POST", ONCE, 401, command, token=admin, cookie=self.cookie)
            self.assertEqual((task,), runtime.list_tasks())
            self.assertFalse(managed.active().document["automationTaskDefinitions"][0]["enabled"])
            self.assertIsNone(runtime.get_automation_definition_due_state(_DEFINITION["id"]))
        restored = self._restore()
        with self._open(restored) as (api, runtime, managed, _):
            self._call(api, "GET", f"/api/tasks/{task.task_id}", 200)
            self._call(api, "GET", request_path, 401, token=admin)
            self._assert_completed(runtime, task, restored)
            self.assertIsNone(self._work(task, restored))
            self.assertIsNone(runtime.get_automation_definition_due_state(_DEFINITION["id"]))
            self.assertEqual(
                admin["tokenId"], runtime.get_task_scheduling(task.task_id).admission_principal
            )

    def test_run_once_checks_permission_at_durable_admission_then_preserves_admitted_work(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            self._create(api, managed, admin, enabled=False)
            stale = self._issue(api, "revoked just before admission")
            admit = runtime.admit_scheduled_task

            def revoke_then_admit(*args, **kwargs):
                self._set_token_state(api, runtime, stale, "revoked")
                return admit(*args, **kwargs)

            with patch.object(runtime, "admit_scheduled_task", revoke_then_admit):
                self._call(api, "POST", ONCE, 401, {"admissionRequestId": "refused"}, token=stale)
            self.assertEqual((), runtime.list_tasks())
            self.assertTrue(self.source.exists())
            admitted = self._call(
                api, "POST", ONCE, 202, {"admissionRequestId": "granted"}, token=admin
            )
            task = runtime.get_task(admitted["taskId"])
            execute = OrganizerExecutor.execute
            observed = []

            def remove_permission_while_running(executor, *args, **kwargs):
                observed.append(runtime.get_task(task.task_id).status.value)
                self.assertTrue(self.source.exists())
                self._set_token_state(api, runtime, admin, "permission")
                return execute(executor, *args, **kwargs)

            with patch.object(OrganizerExecutor, "execute", remove_permission_while_running):
                self._assert_completed(runtime, task)
            self.assertEqual(["running"], observed)
            self._call(api, "POST", ONCE, 403, {"admissionRequestId": "blocked"}, token=admin)

    def test_another_authorized_principal_can_cancel_the_original_run_once(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            self._create(api, managed, admin, enabled=False)
            admitted = self._call(
                api, "POST", ONCE, 202, {"admissionRequestId": str(uuid4())}, token=admin
            )
            path = f"/api/tasks/{admitted['taskId']}"
            detail = self._call(api, "GET", path, 200, token=reader)
            control = {"expectedUpdatedAt": detail["lifecycle"]["version"]}
            self._set_token_state(api, runtime, admin, "revoked")
            self._call(api, "POST", f"{path}/cancel", 401, control, token=admin)
            self._call(api, "POST", f"{path}/cancel", 403, control, token=reader)
            cancelled = self._call(api, "POST", f"{path}/cancel", 200, control)
            self.assertEqual("cancelled", cancelled["lifecycle"]["state"])
            (task,) = runtime.list_tasks()
            self.assertEqual(admitted["taskId"], task.task_id)
            self.assertEqual(
                admin["tokenId"], runtime.get_task_scheduling(task.task_id).admission_principal
            )
            self.assertIsNone(self._work(task))
            self.assertTrue(self.source.exists())
            self.assertEqual([], list(self.target.rglob("*.mkv")))

    def test_scheduled_worker_checks_current_administrator_authority_not_token_permissions(self):
        with self._open(self.database) as (api, runtime, managed, accounts):
            reader, admin = self._start(api, accounts)
            self._create(api, managed, admin, enabled=True)
            now = datetime.now(UTC)
            self._set_token_state(api, runtime, admin, "permission")
            (queued,) = self._tick(managed, now)
            account = runtime.get_api_token(admin["tokenId"]).account_id
            with runtime._connection:
                runtime._connection.execute(
                    "UPDATE accounts SET roles_json=? WHERE account_id=?", ('["viewer"]', account)
                )
            self.assertEqual((), self._tick(managed, now + timedelta(hours=2)))
            stopped = self._work(queued)
            self.assertEqual("failed", stopped.status.value)
            self.assertIn("unattended_permission_invalid", stopped.error)
            self.assertTrue(self.source.exists())
            self.assertEqual([], list(self.target.rglob("*.mkv")))


if __name__ == "__main__":
    unittest.main()
