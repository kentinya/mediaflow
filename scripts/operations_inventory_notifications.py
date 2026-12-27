"""Notification delivery fixtures and Worker controls for the browser harness."""

from __future__ import annotations

import os
import threading
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from uuid import uuid4

if TYPE_CHECKING:
    from scripts.operations_inventory_harness import AppState


def seed_dead_letter_delivery(state: AppState) -> dict[str, object]:
    """Produce one real dead-letter delivery through the notification chain.

    The production publisher writes the outbox row for one bounded event and
    the production Notification Worker claims it.  A transport that fails only
    this event's requests drives the ordinary attempt/backoff path until the
    delivery reaches its terminal dead-letter row, so the browser recovery
    journey requeues a delivery every prior transition really wrote.  Deliveries
    of earlier settled Tasks are attempted with a successful response, which is
    the progress a resident Notification Worker would make anyway.
    """

    from mediaflow.application.notification import NotificationPublisher, NotificationWorker
    from mediaflow.domain.notification import (
        NotificationDeliveryStatus,
        NotificationEvent,
        NotificationEventType,
    )

    definitions = tuple(item for item in state.managed.runtime.webhooks if item.enabled)
    if not definitions:
        raise RuntimeError("the harness Active configuration has no enabled Webhook")
    definition = definitions[0]
    secret = os.environ.get(definition.secret_env)
    if not secret:
        raise RuntimeError("the harness Webhook secret is unavailable")

    event_id = f"harness-dead-letter-{uuid4()}"
    event = NotificationEvent(
        event_id,
        NotificationEventType.TASK_COMPLETED,
        datetime.now(UTC),
        {"jobId": event_id},
    )
    created = NotificationPublisher(state.repository, (definition,)).publish(event)
    delivery = next((item for item in created if item.webhook_id == definition.webhook_id), None)
    if delivery is None:
        raise RuntimeError("the harness event created no delivery for its Webhook")

    class _EventFailTransport:
        """Fail exactly the seeded event; every other request succeeds."""

        def __init__(self) -> None:
            self.failed_attempts = 0

        def send(self, request) -> int:
            if request.headers.get("X-MediaFlow-Event-ID") == event_id:
                self.failed_attempts += 1
                return 400
            return 204

    transport = _EventFailTransport()
    # The retry backoff schedule is real; a monotonically advancing clock makes
    # each of the Webhook's bounded attempts due immediately in this fixture.
    ticks = iter(range(0, 10_000))
    worker = NotificationWorker(
        state.repository,
        {definition.webhook_id: (definition, secret)},
        transport,
        clock=lambda: datetime.now(UTC) + timedelta(minutes=10 * next(ticks)),
    )
    settled = None
    for _ in range(256):
        result = worker.run_next()
        if result is None:
            break
        if result.delivery_id == delivery.delivery_id:
            settled = result
            if result.status is NotificationDeliveryStatus.DEAD_LETTER:
                break
    if settled is None or settled.status is not NotificationDeliveryStatus.DEAD_LETTER:
        raise RuntimeError("the harness delivery did not reach dead-letter")
    return {
        "deliveryId": delivery.delivery_id,
        "webhookId": delivery.webhook_id,
        "eventId": event_id,
        "status": settled.status.value,
        "failedAttempts": transport.failed_attempts,
    }


def _notification_target(state: AppState):
    definitions = tuple(item for item in state.managed.runtime.webhooks if item.enabled)
    if not definitions:
        raise RuntimeError("the harness Active configuration has no enabled Webhook")
    definition = definitions[0]
    secret = os.environ.get(definition.secret_env)
    if not secret:
        raise RuntimeError("the harness Webhook secret is unavailable")
    return definition, secret


def _publish_harness_delivery(state: AppState, definition, event_id: str):
    from mediaflow.application.notification import NotificationPublisher
    from mediaflow.domain.notification import NotificationEvent, NotificationEventType

    claimed_at = datetime.now(UTC) - timedelta(
        seconds=state.managed.runtime.notification_delivery_lease_seconds + 60
    )
    occurred_at = claimed_at - timedelta(days=36500)
    event = NotificationEvent(
        event_id,
        NotificationEventType.TASK_COMPLETED,
        occurred_at,
        {"jobId": event_id},
    )
    created = NotificationPublisher(state.repository, (definition,)).publish(event)
    delivery = next(
        (item for item in created if item.webhook_id == definition.webhook_id),
        None,
    )
    if delivery is None:
        raise RuntimeError("the harness event created no delivery for its Webhook")
    return delivery, claimed_at


def seed_expired_lease_delivery(state: AppState) -> dict[str, object]:
    """Claim one real delivery at an already-stale time under the Active lease.

    The row reaches ``delivering`` through the production claim update; no SQL
    status is fabricated. The old claim time makes the configured lease expired
    for the browser-facing read without changing the lease setting itself.
    """

    definition, _secret = _notification_target(state)
    event_id = f"harness-expired-lease-{uuid4()}"
    delivery, claimed_at = _publish_harness_delivery(state, definition, event_id)
    lease = state.managed.runtime.notification_delivery_lease_seconds
    claimed = state.repository.claim_next_delivery(
        claimed_at,
        claimed_at - timedelta(seconds=lease),
        webhook_ids=(definition.webhook_id,),
        target_digests={definition.webhook_id: definition.target_digest},
    )
    if claimed is None or claimed.delivery_id != delivery.delivery_id:
        raise RuntimeError("the harness expired lease delivery was not claimed")
    return {
        "deliveryId": claimed.delivery_id,
        "webhookId": claimed.webhook_id,
        "eventId": event_id,
        "status": claimed.status.value,
        "attempts": claimed.attempts,
        "updatedAt": claimed.updated_at.isoformat(),
    }


def start_held_delivery_attempt(state: AppState) -> dict[str, object]:
    """Start one real Worker attempt and hold its receiver response.

    The Worker claims under the same configured lease at an old clock value, so
    the browser sees an expired lease while the transport is still waiting.
    Releasing the response exercises the real result-write ownership guard.
    """

    from mediaflow.application.notification import NotificationWorker

    if state.held_delivery_attempt is not None:
        raise RuntimeError("a held delivery attempt is already active")
    definition, secret = _notification_target(state)
    event_id = f"harness-held-attempt-{uuid4()}"
    delivery, claimed_at = _publish_harness_delivery(state, definition, event_id)
    request_sent = threading.Event()
    release = threading.Event()
    holder: dict[str, object] = {
        "eventId": event_id,
        "deliveryId": delivery.delivery_id,
        "requestSent": request_sent,
        "release": release,
    }

    class _HeldTransport:
        def send(self, request) -> int:
            holder["deliveryId"] = request.headers.get("X-MediaFlow-Delivery")
            request_sent.set()
            if not release.wait(30):
                raise RuntimeError("the held delivery attempt was never released")
            return 503

    worker = NotificationWorker(
        state.repository,
        {definition.webhook_id: (definition, secret)},
        _HeldTransport(),
        delivery_lease_seconds=state.managed.runtime.notification_delivery_lease_seconds,
        clock=lambda: claimed_at,
    )

    def run_attempt() -> None:
        holder["result"] = worker.run_next()

    thread = threading.Thread(target=run_attempt)
    holder["thread"] = thread
    state.held_delivery_attempt = holder
    thread.start()
    if not request_sent.wait(10):
        release.set()
        thread.join(10)
        state.held_delivery_attempt = None
        raise RuntimeError("the held delivery attempt did not reach its receiver")
    current = state.repository.get_delivery(delivery.delivery_id)
    if current is None:
        raise RuntimeError("the held delivery disappeared before its claim was read")
    return {
        "deliveryId": current.delivery_id,
        "webhookId": current.webhook_id,
        "eventId": event_id,
        "status": current.status.value,
        "attempts": current.attempts,
        "updatedAt": current.updated_at.isoformat(),
    }


def release_held_delivery_attempt(state: AppState) -> dict[str, object]:
    holder = state.held_delivery_attempt
    if holder is None:
        raise RuntimeError("no held delivery attempt is active")
    release = holder["release"]
    thread = holder["thread"]
    assert isinstance(release, threading.Event)
    assert isinstance(thread, threading.Thread)
    release.set()
    thread.join(15)
    current = state.repository.get_delivery(str(holder["deliveryId"]))
    state.held_delivery_attempt = None
    if current is None:
        raise RuntimeError("the held delivery disappeared before release")
    return {
        "deliveryId": current.delivery_id,
        "status": current.status.value,
        "attempts": current.attempts,
        "failureCategory": current.failure_category,
        "responseStatus": current.response_status,
        "threadAlive": thread.is_alive(),
    }


def run_delivery_worker_once(state: AppState, delivery_id: str | None = None) -> dict[str, object]:
    """Run the real Worker until the requested delivery has been processed."""

    from mediaflow.application.notification import NotificationWorker

    definition, secret = _notification_target(state)

    class _SuccessTransport:
        def send(self, request) -> int:
            return 204

    worker = NotificationWorker(
        state.repository,
        {definition.webhook_id: (definition, secret)},
        _SuccessTransport(),
        delivery_lease_seconds=state.managed.runtime.notification_delivery_lease_seconds,
    )
    last = None
    for _ in range(64):
        result = worker.run_next()
        if result is None:
            break
        last = result
        if delivery_id is None or result.delivery_id == delivery_id:
            break
    if last is None:
        return {"processed": False, "reason": "no due delivery"}
    return {
        "processed": last.delivery_id == delivery_id,
        "deliveryId": last.delivery_id,
        "status": last.status.value,
        "attempts": last.attempts,
        "failureCategory": last.failure_category,
        "responseStatus": last.response_status,
    }
