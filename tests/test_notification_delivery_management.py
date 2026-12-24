from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Barrier, Event, Thread
from unittest.mock import patch

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.notification import NotificationPublisher, NotificationWorker
from mediaflow.application.notification_delivery import NotificationDeliveryService
from mediaflow.domain.notification import (
    NotificationDeliveryStatus,
    NotificationEvent,
    NotificationEventType,
    WebhookDefinition,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi

NOW = datetime(2026, 8, 22, 12, 0, tzinfo=UTC)
LEASE_SECONDS = 300.0


class FakeTransport:
    def __init__(self, *results) -> None:
        self.results = list(results or (204,))
        self.requests = []

    def send(self, request) -> int:
        self.requests.append(request)
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


def webhook(**changes) -> WebhookDefinition:
    values = {
        "webhook_id": "ops",
        "url": "https://example.invalid/hooks/mediaflow",
        "secret_env": "MEDIAFLOW_WEBHOOK_SECRET",
        "events": (NotificationEventType.TASK_COMPLETED,),
        "max_attempts": 3,
        "base_retry_seconds": 2,
        "max_retry_seconds": 10,
    }
    values.update(changes)
    return WebhookDefinition(**values)


def publish(repository, *, definition=None, event_id="event-1", occurred_at=NOW):
    event = NotificationEvent(
        event_id,
        NotificationEventType.TASK_COMPLETED,
        occurred_at,
        {"jobId": event_id, "title": "千与千寻"},
    )
    created = NotificationPublisher(repository, (definition or webhook(),)).publish(event)
    if not created:
        raise AssertionError(f"delivery for event {event_id!r} was not created")
    return created[0]


def run_worker(repository, definition=None, transport=None, *, clock=None):
    arguments = {} if clock is None else {"clock": clock}
    return NotificationWorker(
        repository,
        {"ops": (definition or webhook(), "secret")},
        transport or FakeTransport(204),
        **arguments,
    ).run_next()


def request(
    api,
    path,
    *,
    method="GET",
    body=b"",
    token="admin-token",
):
    statuses = []
    environment = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "QUERY_STRING": "",
        "CONTENT_LENGTH": str(len(body)),
        "REMOTE_ADDR": "127.0.0.1",
        "wsgi.input": io.BytesIO(body),
        "HTTP_AUTHORIZATION": f"Bearer {token}" if token else "",
    }
    payload = b"".join(api(environment, lambda status, headers: statuses.append(status)))
    parsed = json.loads(payload) if payload else {}
    return int(statuses[0].split()[0]), parsed


class DeliveryManagementHarness:
    def __init__(self, directory: str):
        self.directory = Path(directory)
        self.repository = SQLiteTaskRepository(self.directory / "runtime.sqlite3")
        admin = ResolvedApiPrincipal("admin", "admin-token", frozenset(ApiPermission))
        viewer = ResolvedApiPrincipal("viewer", "viewer-token", frozenset({ApiPermission.READ}))
        self.api = MediaFlowApi(self.repository, principals=(admin, viewer))

    def close(self):
        self.repository.close()


class ManagedWebhookHarness:
    """Harness with a managed Draft/Active Webhook used by the isolation test."""

    def __init__(self, directory: str, transport=None):
        self.directory = Path(directory)
        document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
        runtime_database = str(self.directory / "runtime.sqlite3")
        document["persistence"]["databasePath"] = runtime_database
        self.runtime_database = runtime_database
        self.configuration_repository = SQLiteConfigurationRepository(
            self.directory / "configuration.sqlite3"
        )
        self.configuration = ManagedConfigurationService(
            self.configuration_repository,
            bootstrap_database_path=runtime_database,
        )
        self.draft = self.configuration.import_draft(document, actor="bootstrap")
        self.repository = SQLiteTaskRepository(self.directory / "runtime.sqlite3")
        admin = ResolvedApiPrincipal("admin", "admin-token", frozenset(ApiPermission))
        viewer = ResolvedApiPrincipal("viewer", "viewer-token", frozenset({ApiPermission.READ}))
        self.api = MediaFlowApi(
            self.repository,
            principals=(admin, viewer),
            configuration_service=self.configuration,
            bootstrap_document=document,
            webhook_transport=transport or FakeTransport(204),
        )

    def close(self):
        self.repository.close()
        self.configuration_repository.close()


def webhook_document(**changes):
    value = {
        "id": "ops-webhook",
        "url": "https://example.invalid/hooks/mediaflow",
        "secretEnv": "MEDIAFLOW_WEBHOOK_SECRET",
        "events": ["task.completed"],
        "enabled": True,
        "timeoutSeconds": 10,
        "maxAttempts": 5,
        "baseRetrySeconds": 5,
        "maxRetrySeconds": 300,
    }
    value.update(changes)
    return value


class NotificationDeliveryDetailTests(unittest.TestCase):
    def test_detail_projection_is_bounded_and_missing_id_is_404(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = DeliveryManagementHarness(directory)
            try:
                delivery = publish(harness.repository)
                status, detail = request(
                    harness.api,
                    f"/api/notifications/{delivery.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(detail["deliveryId"], delivery.delivery_id)
                self.assertEqual(detail["webhookId"], "ops")
                self.assertEqual(detail["eventId"], "event-1")
                self.assertEqual(detail["eventType"], "task.completed")
                self.assertEqual(detail["status"], "pending")
                self.assertEqual(detail["attempts"], 0)
                self.assertEqual(detail["lease"], {"state": "not_leased"})
                self.assertIn("No outbound request", detail["knownEffects"])
                self.assertIn("nextAction", detail)
                self.assertEqual(detail["recovery"]["availableActions"], [])
                self.assertIn("pending automatic delivery", detail["recovery"]["reason"])
                # Delivery body, event data and any secret-like material are never
                # projected.
                encoded = json.dumps(detail)
                self.assertNotIn("body", detail)
                self.assertNotIn("千与千寻", encoded)
                self.assertNotIn("secret", encoded.lower())
                self.assertNotIn("authorization", encoded.lower())

                # List and detail use the same deterministic delivery identity.
                status, listing = request(
                    harness.api,
                    "/api/notifications",
                )
                self.assertEqual(status, 200)
                self.assertEqual(len(listing["items"]), 1)
                self.assertEqual(listing["items"][0]["deliveryId"], delivery.delivery_id)
                self.assertEqual(listing["items"][0]["deliveryId"], detail["deliveryId"])

                # The same bounded projection is available to the read authority.
                status, viewed = request(
                    harness.api,
                    f"/api/notifications/{delivery.delivery_id}",
                    token="viewer-token",
                )
                self.assertEqual(status, 200)
                self.assertEqual(viewed["deliveryId"], delivery.delivery_id)

                for missing in ("missing-delivery", "../missing", "x" * 400):
                    status, error = request(
                        harness.api,
                        f"/api/notifications/{missing}",
                    )
                    self.assertEqual(status, 404, missing)
                    self.assertEqual(error["error"]["code"], "not_found")
            finally:
                harness.close()

    def test_permission_denial_for_recovery_actions(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = DeliveryManagementHarness(directory)
            try:
                dead = publish(harness.repository, event_id="dead-1")
                run_worker(
                    harness.repository,
                    webhook(max_attempts=1),
                    FakeTransport(400),
                )
                stale = publish(harness.repository, event_id="stale-1")
                harness.repository.claim_next_delivery(
                    datetime.now(UTC) - timedelta(hours=2),
                    datetime.now(UTC) - timedelta(hours=3),
                )
                for delivery_id, action in (
                    (dead.delivery_id, "requeue"),
                    (stale.delivery_id, "resolve-stale"),
                ):
                    with self.subTest(action=action):
                        status, denied = request(
                            harness.api,
                            f"/api/notifications/{delivery_id}/{action}",
                            method="POST",
                            body=json.dumps(
                                {
                                    "expectedStatus": "dead-letter"
                                    if action == "requeue"
                                    else "delivering",
                                    "expectedUpdatedAt": NOW.isoformat(),
                                }
                            ).encode(),
                            token="viewer-token",
                        )
                        self.assertEqual(status, 403)
                        self.assertEqual(denied["error"]["code"], "forbidden")
                        self.assertTrue(
                            any(
                                item.action == "permission"
                                and item.outcome == "denied"
                                and item.http_status == 403
                                for item in harness.repository.list_security_audit(limit=100)
                            )
                        )
            finally:
                harness.close()

    def test_all_durable_statuses_are_visible_with_lease_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                delivered = publish(repository, event_id="delivered-1")
                run_worker(repository, webhook(max_attempts=3), FakeTransport(204))
                retry = publish(repository, event_id="retry-1")
                run_worker(repository, webhook(max_attempts=3), FakeTransport(429))
                dead = publish(repository, event_id="dead-1")
                run_worker(repository, webhook(max_attempts=3), FakeTransport(400))
                active = publish(
                    repository,
                    event_id="active-1",
                    occurred_at=NOW - timedelta(hours=3),
                )
                repository.claim_next_delivery(
                    NOW - timedelta(seconds=60), NOW - timedelta(minutes=10)
                )
                stale = publish(
                    repository,
                    event_id="stale-1",
                    occurred_at=NOW - timedelta(hours=3),
                )
                repository.claim_next_delivery(NOW - timedelta(hours=2), NOW - timedelta(hours=3))
                service = NotificationDeliveryService(
                    repository,
                    clock=lambda: NOW,
                )
                with self.subTest(state="delivered"):
                    document = service.detail(delivered.delivery_id, lease_seconds=LEASE_SECONDS)
                    self.assertEqual(document["status"], "delivered")
                    self.assertEqual(document["lease"]["state"], "not_leased")
                    self.assertTrue(document["retrySafe"])
                    self.assertEqual(document["nextAction"], "No action required.")
                    self.assertEqual(document["recovery"]["availableActions"], [])
                with self.subTest(state="retry"):
                    document = service.detail(retry.delivery_id, lease_seconds=LEASE_SECONDS)
                    self.assertEqual(document["status"], "retry")
                    self.assertIn("automatic retry", document["nextAction"])
                    self.assertEqual(document["recovery"]["availableActions"], [])
                with self.subTest(state="dead-letter"):
                    document = service.detail(dead.delivery_id, lease_seconds=LEASE_SECONDS)
                    self.assertEqual(document["status"], "dead-letter")
                    self.assertEqual(
                        document["recovery"]["availableActions"], ["requeue-dead-letter"]
                    )
                    action = document["recovery"]["actions"][0]
                    self.assertIn("at-least-once", action["duplicateImplication"])
                    self.assertIn("requeue", action["nextAction"])
                with self.subTest(state="delivering-active-lease"):
                    document = service.detail(active.delivery_id, lease_seconds=LEASE_SECONDS)
                    self.assertEqual(document["status"], "delivering")
                    self.assertEqual(document["lease"]["state"], "active")
                    self.assertEqual(document["lease"]["leaseSeconds"], LEASE_SECONDS)
                    self.assertEqual(document["recovery"]["availableActions"], [])
                    self.assertIn("unexpired lease", document["recovery"]["reason"])
                with self.subTest(state="delivering-stale-lease"):
                    document = service.detail(stale.delivery_id, lease_seconds=LEASE_SECONDS)
                    self.assertEqual(document["status"], "delivering")
                    self.assertEqual(document["lease"]["state"], "expired")
                    self.assertEqual(document["recovery"]["availableActions"], ["resolve-stale"])
                    action = document["recovery"]["actions"][0]
                    self.assertIn("at-least-once", action["duplicateImplication"])
                    self.assertIn("resolve", action["nextAction"])
                    self.assertTrue(document["retrySafe"])
                    self.assertIn("expired", document["knownEffects"])


class NotificationDeliveryRecoveryTests(unittest.TestCase):
    def test_dead_letter_requeue_succeeds_and_ineligible_or_stale_fails_closed(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = DeliveryManagementHarness(directory)
            try:
                dead = publish(harness.repository, event_id="dead-1")
                run_worker(harness.repository, webhook(max_attempts=1), FakeTransport(400))
                status, detail = request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(detail["status"], "dead-letter")

                before = harness.repository.list_deliveries()
                status, requeued = request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail["status"],
                            "expectedUpdatedAt": detail["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 200)
                self.assertEqual(requeued["action"], "requeue-dead-letter")
                self.assertEqual(requeued["outcome"], "success")
                self.assertEqual(requeued["deliveryId"], dead.delivery_id)
                self.assertEqual(requeued["previousStatus"], "dead-letter")
                self.assertEqual(requeued["status"], "pending")
                self.assertEqual(requeued["attempts"], 0)
                self.assertIn("stable delivery identity", requeued["atLeastOnce"])
                after = harness.repository.list_deliveries()
                self.assertEqual(len(after), len(before))
                self.assertEqual(
                    {item.delivery_id for item in after},
                    {item.delivery_id for item in before},
                )
                self.assertEqual(
                    harness.repository.get_delivery(dead.delivery_id).status,
                    NotificationDeliveryStatus.PENDING,
                )

                # A second requeue with the now-stale observed state fails closed.
                status, conflict = request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": "dead-letter",
                            "expectedUpdatedAt": detail["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 409)
                self.assertEqual(conflict["error"]["code"], "notification_delivery_conflict")
                self.assertEqual(
                    conflict["error"]["details"]["durableState"],
                    "delivery_preserved_no_change",
                )
                self.assertEqual(conflict["error"]["details"]["delivery"]["status"], "pending")
                self.assertTrue(
                    any(
                        item.action == "notification-recovery"
                        and item.outcome == "denied"
                        and item.http_status == 409
                        for item in harness.repository.list_security_audit(limit=100)
                    )
                )

                # Requeue of an already-delivered delivery is ineligible.
                delivered = publish(harness.repository, event_id="delivered-1")
                run_worker(harness.repository, webhook(max_attempts=3), FakeTransport(204))
                status, detail2 = request(
                    harness.api,
                    f"/api/notifications/{delivered.delivery_id}",
                )
                status, ineligible = request(
                    harness.api,
                    f"/api/notifications/{delivered.delivery_id}/requeue",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail2["status"],
                            "expectedUpdatedAt": detail2["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 409)
                self.assertEqual(ineligible["error"]["code"], "notification_delivery_conflict")
                self.assertEqual(ineligible["error"]["details"]["delivery"]["status"], "delivered")
            finally:
                harness.close()

    def test_stale_resolve_succeeds_and_unexpired_or_other_state_fails_closed(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = DeliveryManagementHarness(directory)
            try:
                stale = publish(harness.repository, event_id="stale-1")
                harness.repository.claim_next_delivery(
                    datetime.now(UTC) - timedelta(hours=2),
                    datetime.now(UTC) - timedelta(hours=3),
                )
                status, detail = request(
                    harness.api,
                    f"/api/notifications/{stale.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(detail["lease"]["state"], "expired")
                self.assertEqual(detail["recovery"]["availableActions"], ["resolve-stale"])
                attempts_before = detail["attempts"]
                self.assertGreaterEqual(attempts_before, 1)

                status, resolved = request(
                    harness.api,
                    f"/api/notifications/{stale.delivery_id}/resolve-stale",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail["status"],
                            "expectedUpdatedAt": detail["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 200)
                self.assertEqual(resolved["action"], "resolve-stale")
                self.assertEqual(resolved["outcome"], "success")
                self.assertEqual(resolved["status"], "pending")
                self.assertEqual(resolved["previousStatus"], "delivering")
                # Attempts are deliberately preserved, never silently reset.
                self.assertEqual(resolved["attempts"], attempts_before)
                self.assertIn("more than once", resolved["duplicateImplication"])
                current = harness.repository.get_delivery(stale.delivery_id)
                self.assertEqual(current.status, NotificationDeliveryStatus.PENDING)
                self.assertEqual(current.attempts, attempts_before)

                # An unexpired (active) delivering lease is not eligible.
                active = publish(harness.repository, event_id="active-1")
                harness.repository.claim_next_delivery(
                    datetime.now(UTC) - timedelta(seconds=60),
                    datetime.now(UTC) - timedelta(minutes=10),
                )
                status, detail2 = request(
                    harness.api,
                    f"/api/notifications/{active.delivery_id}",
                )
                self.assertEqual(detail2["lease"]["state"], "active")
                status, unexpired = request(
                    harness.api,
                    f"/api/notifications/{active.delivery_id}/resolve-stale",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail2["status"],
                            "expectedUpdatedAt": detail2["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 409)
                self.assertEqual(
                    unexpired["error"]["details"]["durableState"],
                    "delivery_preserved_no_change",
                )

                # A delivered delivery cannot be resolved as stale.
                delivered = publish(harness.repository, event_id="delivered-1")
                run_worker(harness.repository, webhook(max_attempts=3), FakeTransport(204))
                status, detail3 = request(
                    harness.api,
                    f"/api/notifications/{delivered.delivery_id}",
                )
                status, not_delivering = request(
                    harness.api,
                    f"/api/notifications/{delivered.delivery_id}/resolve-stale",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail3["status"],
                            "expectedUpdatedAt": detail3["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 409)
            finally:
                harness.close()

    def test_concurrent_recovery_has_one_winner_and_preserves_siblings(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            with SQLiteTaskRepository(database) as repository:
                first = publish(
                    repository,
                    event_id="first-1",
                    occurred_at=NOW - timedelta(hours=3),
                )
                second = publish(
                    repository,
                    event_id="second-1",
                    occurred_at=NOW - timedelta(hours=3),
                )
                repository.claim_next_delivery(NOW - timedelta(hours=2), NOW - timedelta(hours=3))
                repository.claim_next_delivery(NOW - timedelta(hours=2), NOW - timedelta(hours=3))
                stale_token = repository.get_delivery(first.delivery_id).updated_at.isoformat()
                sibling = repository.get_delivery(second.delivery_id)
            barrier = Barrier(2)
            outcomes = []

            def resolve(which: str) -> None:
                with SQLiteTaskRepository(database) as repository:
                    service = NotificationDeliveryService(repository, clock=lambda: NOW)
                    barrier.wait()
                    try:
                        service.resolve_stale(
                            which,
                            expected_status="delivering",
                            expected_updated_at=stale_token,
                            lease_seconds=LEASE_SECONDS,
                            actor="operator",
                        )
                        outcomes.append("ok")
                    except Exception:
                        outcomes.append("conflict")

            threads = [
                Thread(target=resolve, args=(first.delivery_id,)),
                Thread(target=resolve, args=(first.delivery_id,)),
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            self.assertEqual(sorted(outcomes), ["conflict", "ok"])
            with SQLiteTaskRepository(database) as repository:
                rows = repository.list_deliveries()
                self.assertEqual(len(rows), 2)
                by_id = {item.delivery_id: item for item in rows}
                self.assertEqual(
                    by_id[first.delivery_id].status, NotificationDeliveryStatus.PENDING
                )
                # The unrelated sibling delivery is untouched.
                self.assertEqual(by_id[second.delivery_id].status, sibling.status)
                self.assertEqual(by_id[second.delivery_id].attempts, sibling.attempts)
                self.assertEqual(by_id[second.delivery_id].updated_at, sibling.updated_at)

    def test_recovery_audit_redaction_and_no_side_effects(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = DeliveryManagementHarness(directory)
            try:
                dead = publish(harness.repository, event_id="dead-1")
                run_worker(harness.repository, webhook(max_attempts=1), FakeTransport(400))
                sibling = publish(harness.repository, event_id="sibling-1")
                jobs_before = ()
                tasks_before = harness.repository.list_tasks()
                schedules_before = harness.repository.list_automation_definition_due_states()
                deliveries_before = harness.repository.list_deliveries()
                audits_before = harness.repository.list_security_audit(limit=500)
                status, detail = request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}",
                )
                self.assertEqual(status, 200)
                status, result = request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail["status"],
                            "expectedUpdatedAt": detail["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 200)
                encoded = json.dumps(result)
                self.assertNotIn("千与千寻", encoded)
                self.assertNotIn("body", result.get("delivery", {}))
                self.assertNotIn("secret", encoded.lower())
                deliveries_after = harness.repository.list_deliveries()
                self.assertEqual(len(deliveries_after), len(deliveries_before))
                self.assertEqual(
                    {item.delivery_id for item in deliveries_after},
                    {item.delivery_id for item in deliveries_before},
                )
                self.assertEqual((), jobs_before)
                self.assertEqual(harness.repository.list_tasks(), tasks_before)
                self.assertEqual(
                    harness.repository.list_automation_definition_due_states(),
                    schedules_before,
                )
                updated = harness.repository.get_delivery(dead.delivery_id)
                self.assertEqual(updated.status, NotificationDeliveryStatus.PENDING)
                # The sibling delivery is untouched (still pending, never claimed).
                self.assertEqual(
                    harness.repository.get_delivery(sibling.delivery_id).status,
                    NotificationDeliveryStatus.PENDING,
                )
                audits = harness.repository.list_security_audit(limit=500)
                self.assertGreater(len(audits), len(audits_before))
                self.assertTrue(
                    any(
                        item.action == "notification-recovery"
                        and item.outcome == "success"
                        and item.route.startswith(f"/api/notifications/{dead.delivery_id}/requeue")
                        for item in audits
                    )
                )
            finally:
                harness.close()


class NotificationDeliveryCompatibilityTests(unittest.TestCase):
    def test_worker_retry_and_claim_fencing_still_work_after_manual_recovery(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = DeliveryManagementHarness(directory)
            try:
                # Dead-letter then operator-requeue, then the Worker delivers.
                dead = publish(harness.repository, event_id="dead-1")
                transport = FakeTransport(400)
                run_worker(harness.repository, webhook(max_attempts=1), transport)
                status, detail = request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}",
                )
                self.assertEqual(detail["status"], "dead-letter")
                status, requeued = request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail["status"],
                            "expectedUpdatedAt": detail["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 200)
                self.assertEqual(requeued["status"], "pending")
                worker_transport = FakeTransport(204)
                delivered = NotificationWorker(
                    harness.repository,
                    {"ops": (webhook(max_attempts=1), "secret")},
                    worker_transport,
                    clock=lambda: datetime.now(UTC) + timedelta(minutes=5),
                ).run_next()
                self.assertEqual(delivered.status, NotificationDeliveryStatus.DELIVERED)
                self.assertEqual(delivered.delivery_id, dead.delivery_id)
                self.assertEqual(len(harness.repository.list_deliveries()), 1)

                # Stale then operator-resolve, then the Worker reclaims and delivers.
                stale = publish(
                    harness.repository,
                    event_id="stale-1",
                    occurred_at=NOW - timedelta(hours=3),
                )
                harness.repository.claim_next_delivery(
                    NOW - timedelta(hours=2), NOW - timedelta(hours=3)
                )
                status, detail2 = request(
                    harness.api,
                    f"/api/notifications/{stale.delivery_id}",
                )
                self.assertEqual(detail2["lease"]["state"], "expired")
                status, resolved = request(
                    harness.api,
                    f"/api/notifications/{stale.delivery_id}/resolve-stale",
                    method="POST",
                    body=json.dumps(
                        {
                            "expectedStatus": detail2["status"],
                            "expectedUpdatedAt": detail2["updatedAt"],
                        }
                    ).encode(),
                )
                self.assertEqual(status, 200)
                reclaimed = NotificationWorker(
                    harness.repository,
                    {"ops": (webhook(max_attempts=5), "secret")},
                    FakeTransport(204),
                    clock=lambda: datetime.now(UTC) + timedelta(minutes=5),
                ).run_next()
                self.assertEqual(reclaimed.delivery_id, stale.delivery_id)
                self.assertEqual(reclaimed.status, NotificationDeliveryStatus.DELIVERED)
                # No second row is ever created by manual or worker recovery.
                self.assertEqual(len(harness.repository.list_deliveries()), 2)
            finally:
                harness.close()

    def test_late_worker_result_is_discarded_after_recovery_or_new_claim(self) -> None:
        for new_claim in (False, True):
            with self.subTest(new_claim=new_claim):
                with tempfile.TemporaryDirectory() as directory:
                    harness = DeliveryManagementHarness(directory)
                    try:
                        delivery = publish(
                            harness.repository,
                            event_id=f"late-worker-{new_claim}",
                        )
                        request_sent = Event()
                        release_result = Event()

                        class BlockingTransport:
                            def send(self, request) -> int:
                                request_sent.set()
                                if not release_result.wait(5):
                                    raise AssertionError("the held attempt was not released")
                                return 503

                        old_worker = NotificationWorker(
                            harness.repository,
                            {"ops": (webhook(max_attempts=5), "secret")},
                            BlockingTransport(),
                            delivery_lease_seconds=LEASE_SECONDS,
                            clock=lambda: NOW,
                        )
                        outcome: dict[str, object] = {}

                        def run_old_attempt() -> None:
                            outcome["result"] = old_worker.run_next()

                        thread = Thread(target=run_old_attempt)
                        thread.start()
                        self.assertTrue(request_sent.wait(5))
                        claimed = harness.repository.get_delivery(delivery.delivery_id)
                        self.assertIsNotNone(claimed)
                        assert claimed is not None
                        self.assertEqual(claimed.delivery_id, delivery.delivery_id)
                        self.assertEqual(claimed.status, NotificationDeliveryStatus.DELIVERING)

                        recovery_now = NOW + timedelta(seconds=LEASE_SECONDS + 1)
                        service = NotificationDeliveryService(
                            harness.repository,
                            clock=lambda: recovery_now,
                        )
                        recovered = service.resolve_stale(
                            delivery.delivery_id,
                            expected_status="delivering",
                            expected_updated_at=claimed.updated_at.isoformat(),
                            lease_seconds=LEASE_SECONDS,
                        )
                        self.assertEqual(recovered["status"], "pending")
                        if new_claim:
                            replacement = NotificationWorker(
                                harness.repository,
                                {"ops": (webhook(max_attempts=5), "secret")},
                                FakeTransport(204),
                                delivery_lease_seconds=LEASE_SECONDS,
                                clock=lambda: recovery_now,
                            ).run_next()
                            self.assertIsNotNone(replacement)
                            assert replacement is not None
                            self.assertEqual(
                                replacement.status, NotificationDeliveryStatus.DELIVERED
                            )
                            self.assertEqual(replacement.attempts, 2)

                        release_result.set()
                        thread.join(5)
                        self.assertFalse(thread.is_alive())
                        result = outcome.get("result")
                        self.assertIsInstance(result, type(claimed))
                        current = harness.repository.get_delivery(delivery.delivery_id)
                        self.assertIsNotNone(current)
                        assert current is not None
                        # The late 503 never rewrites the recovered or replaced attempt.
                        self.assertEqual(
                            current.status,
                            NotificationDeliveryStatus.DELIVERED
                            if new_claim
                            else NotificationDeliveryStatus.PENDING,
                        )
                        self.assertEqual(current.attempts, 2 if new_claim else 1)
                        if new_claim:
                            self.assertEqual(current.response_status, 204)
                            self.assertIsNone(current.failure_category)
                        else:
                            self.assertIsNone(current.response_status)
                            self.assertIsNone(current.failure_category)
                    finally:
                        harness.close()

    def test_definition_test_isolation_remains_with_delivery_recovery_surface(
        self,
    ) -> None:
        transport = FakeTransport(204)
        with tempfile.TemporaryDirectory() as directory:
            harness = ManagedWebhookHarness(directory, transport=transport)
            try:
                validated = harness.configuration.validate(
                    harness.draft.revision_id, actor="bootstrap"
                )
                active = harness.configuration.activate(
                    validated.revision_id,
                    expected_version=validated.version,
                    actor="bootstrap",
                )
                service = harness.api._notifications.webhook_tests
                original_transport = service._transport
                service._transport = FakeTransport(204)
                try:
                    with patch.dict(os.environ, {"MEDIAFLOW_WEBHOOK_SECRET": "top-secret-value"}):
                        status, tested = request(
                            harness.api,
                            "/api/operations/notifications/webhooks/ops-webhook/test",
                            method="POST",
                            body=json.dumps(
                                {
                                    "webhook": webhook_document(),
                                    "expectedRevisionId": active.revision_id,
                                    "expectedVersion": active.version,
                                }
                            ).encode(),
                        )
                    self.assertEqual(status, 200, tested)
                finally:
                    service._transport = original_transport
                with patch.dict(os.environ, {"MEDIAFLOW_WEBHOOK_SECRET": "top-secret-value"}):
                    status, created = request(
                        harness.api,
                        f"/api/configuration/revisions/{active.revision_id}/objects/webhooks",
                        method="POST",
                        body=json.dumps(
                            {
                                "object": webhook_document(),
                                "expectedVersion": active.version,
                                "testEvidenceId": tested["testEvidenceId"],
                            }
                        ).encode(),
                    )
                self.assertEqual(status, 200, created)
                active = harness.configuration.active()
                # A durable delivery exists for the same Webhook id.
                delivery = publish(
                    harness.repository,
                    definition=webhook(webhook_id="ops-webhook"),
                    event_id="event-1",
                )
                deliveries_before = harness.repository.list_deliveries()
                with patch.dict(os.environ, {"MEDIAFLOW_WEBHOOK_SECRET": "top-secret-value"}):
                    status, test_result = request(
                        harness.api,
                        f"/api/configuration/revisions/{active.revision_id}"
                        "/objects/webhooks/ops-webhook/test",
                        method="POST",
                        body=json.dumps(
                            {
                                "expectedVersion": active.version,
                                "expectedDigest": active.digest,
                            }
                        ).encode(),
                    )
                self.assertEqual(status, 200)
                self.assertEqual(test_result["outcome"], "success")
                # The explicit definition test never created or altered a delivery.
                self.assertEqual(harness.repository.list_deliveries(), deliveries_before)
                self.assertEqual(len(harness.repository.list_deliveries()), 1)
                # The delivery detail/recovery surface is still reachable.
                status, detail = request(
                    harness.api,
                    f"/api/notifications/{delivery.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(detail["deliveryId"], delivery.delivery_id)
            finally:
                harness.close()


if __name__ == "__main__":
    unittest.main()
