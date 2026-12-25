"""SQLite notification outbox persistence on the runtime repository's connection."""

from __future__ import annotations

import sqlite3
from _thread import RLock
from collections.abc import Mapping
from datetime import datetime

from mediaflow.domain.notification import (
    NotificationDelivery,
    NotificationDeliveryStatus,
    NotificationEventType,
    accepted_notification_event_type,
)


def _validated_webhook_id_filter(
    webhook_ids: tuple[str, ...] | None,
) -> tuple[str, ...] | None:
    """Validate an optional durable-target filter for a delivery claim.

    ``None`` means "no filter" and keeps the historical claim behaviour.  An
    empty tuple is rejected rather than silently treated as "match nothing",
    because a caller that resolved zero targets must not be able to look like
    it successfully claimed work.  Values are deduplicated while preserving
    order so the generated SQL parameters stay bounded and deterministic.
    """

    if webhook_ids is None:
        return None
    if not isinstance(webhook_ids, tuple):
        raise ValueError("webhook claim filter must be a tuple of Webhook IDs")
    if not webhook_ids:
        raise ValueError("webhook claim filter requires at least one Webhook ID")
    if len(webhook_ids) > 64:
        raise ValueError("webhook claim filter supports at most 64 Webhook IDs")
    values: list[str] = []
    for value in webhook_ids:
        if not isinstance(value, str) or not value.strip():
            raise ValueError("webhook claim filter IDs must be non-empty strings")
        if len(value) > 64 or any(character in value for character in "/\\\x00"):
            raise ValueError("webhook claim filter IDs must be bounded without slashes or NUL")
        if value not in values:
            values.append(value)
    return tuple(values)


def _historical_notification_event_type(value: str) -> NotificationEventType:
    """Read a persisted delivery row whose durable name predates Task event names.

    New configuration and new deliveries only use the current event literals.
    An already persisted delivery keeps its original row and payload; the
    shared read-time mapping is not accepted as new configuration input.
    """

    return accepted_notification_event_type(value)


class SQLiteNotificationDeliveryRepository:
    """Store and fence delivery attempts using the host repository's lock."""

    def __init__(self, connection: sqlite3.Connection, lock: RLock) -> None:
        self._connection = connection
        self._lock = lock

    def create_delivery(self, delivery: NotificationDelivery) -> bool:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "INSERT OR IGNORE INTO notification_deliveries VALUES "
                "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                self._delivery_values(delivery),
            )
        return cursor.rowcount == 1

    def get_delivery(self, delivery_id: str) -> NotificationDelivery | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM notification_deliveries WHERE delivery_id=?", (delivery_id,)
            ).fetchone()
        return self._delivery(row) if row else None

    def list_deliveries(
        self,
        *,
        status: NotificationDeliveryStatus | None = None,
        limit: int | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[NotificationDelivery, ...]:
        if limit is not None and limit < 1:
            raise ValueError("notification limit must be positive")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        query = "SELECT * FROM notification_deliveries"
        parameters: list[object] = []
        predicates: list[str] = []
        reverse = before is not None
        if status is not None:
            predicates.append("status=?")
            parameters.append(status.value)
        if after is not None:
            timestamp = after[0].isoformat()
            predicates.append("(created_at < ? OR (created_at = ? AND delivery_id < ?))")
            parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            predicates.append("(created_at > ? OR (created_at = ? AND delivery_id > ?))")
            parameters.extend((timestamp, timestamp, before[1]))
        if predicates:
            query += " WHERE " + " AND ".join(predicates)
        query += (
            " ORDER BY created_at ASC, delivery_id ASC"
            if reverse
            else " ORDER BY created_at DESC, delivery_id DESC"
        )
        if limit is not None:
            query += " LIMIT ?"
            parameters.append(limit)
        with self._lock:
            rows = self._connection.execute(query, tuple(parameters)).fetchall()
        values = tuple(self._delivery(row) for row in rows)
        return tuple(reversed(values)) if reverse else values

    def claim_next_delivery(
        self,
        now: datetime,
        stale_before: datetime,
        *,
        webhook_ids: tuple[str, ...] | None = None,
        target_digests: Mapping[str, str] | None = None,
    ) -> NotificationDelivery | None:
        """Claim the next due delivery, optionally restricted to real targets.

        A resident Notification Worker resolves its current deliverable
        targets before claiming, so it must be able to restrict the claim to
        those targets.  Without the filter, one delivery naming a removed or
        disabled webhook would be claimed, burn an attempt and block the queue
        behind a target that can never succeed.  The filter is applied to both
        the selection and the guarded update so the CAS still guards exactly
        the row that was selected.
        """

        normalized_ids = _validated_webhook_id_filter(webhook_ids)
        due_sql = "((status IN (?, ?) AND next_attempt_at<=?) OR (status=? AND updated_at<=?))"
        scope_sql = (
            ""
            if normalized_ids is None
            else " AND webhook_id IN ({})".format(",".join("?" for _ in normalized_ids))
        )
        parameters: list[object] = [
            NotificationDeliveryStatus.PENDING.value,
            NotificationDeliveryStatus.RETRY.value,
            now.isoformat(),
            NotificationDeliveryStatus.DELIVERING.value,
            stale_before.isoformat(),
        ]
        if normalized_ids is not None:
            parameters.extend(normalized_ids)
        target_parameters: list[object] = []
        if target_digests is not None:
            identities = _validated_webhook_id_filter(tuple(target_digests))
            if any(
                not isinstance(value, str)
                or len(value) != 64
                or any(c not in "0123456789abcdef" for c in value)
                for value in target_digests.values()
            ):
                raise ValueError("notification target digest must be SHA-256")
            scope_sql += (
                " AND ("
                + (" OR ".join("(webhook_id=? AND target_digest=?)" for _ in identities) or "0")
                + ")"
            )
            for identifier in identities:
                target_parameters.extend((identifier, target_digests[identifier]))
            parameters.extend(target_parameters)
        with self._lock, self._connection:
            row = self._connection.execute(
                "SELECT delivery_id FROM notification_deliveries "
                f"WHERE {due_sql}{scope_sql} "
                "ORDER BY next_attempt_at, created_at, delivery_id LIMIT 1",
                tuple(parameters),
            ).fetchone()
            if row is None:
                return None
            guard_parameters: list[object] = [
                NotificationDeliveryStatus.DELIVERING.value,
                now.isoformat(),
                row["delivery_id"],
                NotificationDeliveryStatus.PENDING.value,
                NotificationDeliveryStatus.RETRY.value,
                now.isoformat(),
                NotificationDeliveryStatus.DELIVERING.value,
                stale_before.isoformat(),
            ]
            guard_scope = scope_sql
            if normalized_ids is not None:
                guard_parameters.extend(normalized_ids)
            guard_parameters.extend(target_parameters)
            cursor = self._connection.execute(
                "UPDATE notification_deliveries SET status=?, attempts=attempts+1, "
                f"updated_at=? WHERE delivery_id=? AND {due_sql}{guard_scope}",
                tuple(guard_parameters),
            )
            if cursor.rowcount != 1:
                return None
            claimed = self._connection.execute(
                "SELECT * FROM notification_deliveries WHERE delivery_id=?",
                (row["delivery_id"],),
            ).fetchone()
        return self._delivery(claimed)

    def list_stale_deliveries(
        self, stale_before: datetime, *, limit: int | None = None
    ) -> tuple[NotificationDelivery, ...]:
        if limit is not None and limit < 1:
            raise ValueError("notification limit must be positive")
        query = (
            "SELECT * FROM notification_deliveries WHERE status=? AND updated_at<=? "
            "ORDER BY updated_at, delivery_id"
        )
        parameters: list[object] = [
            NotificationDeliveryStatus.DELIVERING.value,
            stale_before.isoformat(),
        ]
        if limit is not None:
            query += " LIMIT ?"
            parameters.append(limit)
        with self._lock:
            rows = self._connection.execute(query, tuple(parameters)).fetchall()
        return tuple(self._delivery(row) for row in rows)

    def update_claimed_delivery(
        self,
        delivery: NotificationDelivery,
        *,
        claimed_updated_at: datetime,
        claimed_attempts: int,
    ) -> bool:
        """Write one Worker result only while it still owns the claim.

        A recipient response can arrive after the operator resolved the stale
        lease or another Worker reclaimed the delivery.  The ownership guard is
        the exact delivering status, claim update time and attempt number in the
        same statement as the result, so such a late result changes nothing.
        """

        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE notification_deliveries SET webhook_id=?, event_id=?, event_type=?, "
                "body=?, status=?, attempts=?, next_attempt_at=?, created_at=?, updated_at=?, "
                "delivered_at=?, failure_category=?, response_status=?, target_digest=? "
                "WHERE delivery_id=? AND status=? AND updated_at=? AND attempts=?",
                (
                    *self._delivery_values(delivery)[1:],
                    delivery.delivery_id,
                    NotificationDeliveryStatus.DELIVERING.value,
                    claimed_updated_at.isoformat(),
                    claimed_attempts,
                ),
            )
            return cursor.rowcount == 1

    def requeue_dead_letter(
        self,
        delivery_id: str,
        now: datetime,
        *,
        expected_updated_at: datetime | None = None,
    ) -> NotificationDelivery:
        updated_guard = ""
        parameters: list[object] = [
            NotificationDeliveryStatus.PENDING.value,
            now.isoformat(),
            now.isoformat(),
            delivery_id,
            NotificationDeliveryStatus.DEAD_LETTER.value,
        ]
        if expected_updated_at is not None:
            updated_guard = " AND updated_at=?"
            parameters.append(expected_updated_at.isoformat())
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE notification_deliveries SET status=?, attempts=0, next_attempt_at=?, "
                "updated_at=?, delivered_at=NULL, failure_category=NULL, response_status=NULL "
                "WHERE delivery_id=? AND status=?" + updated_guard,
                tuple(parameters),
            )
            if cursor.rowcount != 1:
                existing = self.get_delivery(delivery_id)
                if existing is None:
                    raise LookupError(f"notification delivery {delivery_id!r} was not found")
                raise ValueError("only a dead-letter notification can be requeued")
            row = self._connection.execute(
                "SELECT * FROM notification_deliveries WHERE delivery_id=?", (delivery_id,)
            ).fetchone()
        return self._delivery(row)

    def resolve_stale_delivery(
        self,
        delivery_id: str,
        *,
        stale_before: datetime,
        now: datetime,
        expected_updated_at: datetime,
    ) -> NotificationDelivery:
        """Explicitly return one expired-lease delivery to the pending queue.

        The transition is guarded atomically on the durable delivering status,
        the stale lease boundary and the exact ``updated_at`` the operator
        observed, so a concurrent worker reclaim or operator action fails
        closed instead of stealing or duplicating an active lease.  Attempts
        are deliberately preserved (never silently reset) and the delivery
        identity/body stay unchanged; only the durable queue state moves.
        """

        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE notification_deliveries SET status=?, next_attempt_at=?, updated_at=? "
                "WHERE delivery_id=? AND status=? AND updated_at<=? AND updated_at=?",
                (
                    NotificationDeliveryStatus.PENDING.value,
                    now.isoformat(),
                    now.isoformat(),
                    delivery_id,
                    NotificationDeliveryStatus.DELIVERING.value,
                    stale_before.isoformat(),
                    expected_updated_at.isoformat(),
                ),
            )
            if cursor.rowcount != 1:
                existing = self.get_delivery(delivery_id)
                if existing is None:
                    raise LookupError(f"notification delivery {delivery_id!r} was not found")
                raise ValueError("only an expired-lease delivering notification can be resolved")
            row = self._connection.execute(
                "SELECT * FROM notification_deliveries WHERE delivery_id=?", (delivery_id,)
            ).fetchone()
        return self._delivery(row)

    @staticmethod
    def _delivery_values(value: NotificationDelivery) -> tuple[object, ...]:
        return (
            value.delivery_id,
            value.webhook_id,
            value.event_id,
            value.event_type.value,
            value.body,
            value.status.value,
            value.attempts,
            value.next_attempt_at.isoformat(),
            value.created_at.isoformat(),
            value.updated_at.isoformat(),
            value.delivered_at.isoformat() if value.delivered_at else None,
            value.failure_category,
            value.response_status,
            value.target_digest,
        )

    @staticmethod
    def _delivery(row: sqlite3.Row) -> NotificationDelivery:
        return NotificationDelivery(
            row["delivery_id"],
            row["webhook_id"],
            row["event_id"],
            _historical_notification_event_type(row["event_type"]),
            row["body"],
            NotificationDeliveryStatus(row["status"]),
            row["attempts"],
            datetime.fromisoformat(row["next_attempt_at"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            datetime.fromisoformat(row["delivered_at"]) if row["delivered_at"] else None,
            row["failure_category"],
            row["response_status"],
            row["target_digest"],
        )
