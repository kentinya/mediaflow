"""Organizing intents and durable reviewed plans."""

from __future__ import annotations

import json
import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from datetime import datetime
from typing import TYPE_CHECKING

from mediaflow.domain.manual_organize import (
    ManualChoice,
    ManualConfigurationSnapshot,
    ManualIntentAudit,
    ManualIntentConflict,
    ManualIntentItem,
    ManualIntentItemStatus,
    ManualIntentStatus,
    ManualIntentUnavailable,
    ManualOrganizeIntent,
    ManualSourceIdentity,
)
from mediaflow.domain.manual_organize_preview import (
    ManualOrganizePreview,
    ManualPreviewConflict,
    ManualPreviewItem,
    ManualPreviewItemStatus,
    ManualPreviewStatus,
    ManualPreviewUnavailable,
)
from mediaflow.domain.manual_safety import (
    redact_manual_text,
)
from mediaflow.domain.media_discovery import (
    DiscoveryConflict,
    MediaDiscovery,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories


class SQLiteManualPlanRepository:
    """Organizing intents and durable reviewed plans."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

    # Manual-organize intent persistence is intentionally kept on the existing
    # runtime repository.  It shares the same SQLite transaction and audit
    # boundary as Tasks, reviews and Results without creating a parallel
    # database authority.
    def create_manual_intent_with_audit(
        self,
        intent: ManualOrganizeIntent,
        items: tuple[ManualIntentItem, ...] | list[ManualIntentItem],
        audit: ManualIntentAudit,
    ) -> ManualOrganizeIntent:
        if intent.options is None:
            raise ValueError("manual intent configuration option projection is required")
        if intent.intent_id != audit.intent_id or audit.item_id is not None:
            raise ValueError("manual intent creation audit identity is invalid")
        values = tuple(items)
        if values != intent.items:
            raise ValueError("manual intent items do not match the intent projection")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                self._insert_manual_intent_locked(intent, values, audit)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return self.get_manual_intent(intent.intent_id)

    def _insert_manual_intent_locked(
        self,
        intent: ManualOrganizeIntent,
        values: tuple[ManualIntentItem, ...],
        audit: ManualIntentAudit,
    ) -> None:
        """Insert one intent, its items and its creation audit in the caller's transaction."""

        self._connection.execute(
            "INSERT INTO manual_intents "
            "(intent_id, actor, configuration_snapshot_id, configuration_snapshot_digest, "
            "status, version, created_at, updated_at, next_action, error, options_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                intent.intent_id,
                intent.actor,
                intent.snapshot_id,
                intent.snapshot_digest,
                intent.status.value,
                intent.version,
                intent.created_at.isoformat(),
                intent.updated_at.isoformat(),
                intent.next_action,
                intent.error,
                json.dumps(intent.options.document(), ensure_ascii=False, sort_keys=True),
            ),
        )
        for item in values:
            self._connection.execute(
                "INSERT INTO manual_intent_items "
                "(item_id, intent_id, position, file_id, storage_id, resource_library_id, "
                "source_path, filename, extension, source_size, source_modified_at, "
                "source_last_seen_at, source_updated_at, source_stable_since, "
                "source_scan_status, source_last_scan_id, source_identity_json, "
                "choice_json, status, error, "
                "version, created_at, updated_at) VALUES "
                "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                self._manual_item_values(item),
            )
        self._insert_manual_intent_audit(audit)

    def create_manual_intent_for_discovery(
        self,
        discovery: MediaDiscovery,
        *,
        expected_version: int,
        intent: ManualOrganizeIntent,
        items: tuple[ManualIntentItem, ...] | list[ManualIntentItem],
        audit: ManualIntentAudit,
    ) -> tuple[MediaDiscovery, ManualOrganizeIntent]:
        """Freeze one discovery and create its linked intent in one transaction.

        The discovery link and the intent are the same durable outcome: a
        concurrent, repeated or lost-response finalize must converge on one
        linked intent instead of leaving an orphan intent behind.  The
        discovery row is updated with its version CAS *and* a one-shot
        ``intent_id IS NULL`` guard before the intent is inserted, so only the
        request that actually wins the discovery transition ever creates an
        intent.  A losing or repeated request raises ``DiscoveryConflict`` with
        no side effect.  The claim columns are never written here: an operator
        freeze must not restore a claim field from its own earlier read snapshot.
        """

        if not isinstance(discovery, MediaDiscovery):
            raise ValueError("media discovery projection is required")
        if not isinstance(intent, ManualOrganizeIntent) or intent.options is None:
            raise ValueError("manual intent configuration option projection is required")
        if discovery.intent_id != intent.intent_id:
            raise ValueError("manual intent identity does not match the discovery link")
        if intent.intent_id != audit.intent_id or audit.item_id is not None:
            raise ValueError("manual intent creation audit identity is invalid")
        values = tuple(items)
        if values != intent.items:
            raise ValueError("manual intent items do not match the intent projection")
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise ValueError("media discovery expected version is invalid")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                cursor = self._connection.execute(
                    "UPDATE media_discoveries SET status=?, version=?, budgets_json=?, "
                    "progress_json=?, sources_json=?, intent_id=?, frozen_at=?, "
                    "claim_worker_id=NULL, claim_token=NULL, claim_expires_at=NULL, attempts=?, "
                    "cancel_requested=?, error=?, updated_at=? "
                    "WHERE discovery_id=? AND version=? AND intent_id IS NULL",
                    (
                        discovery.status.value,
                        discovery.version,
                        json.dumps(
                            discovery.budgets.document(), ensure_ascii=False, sort_keys=True
                        ),
                        json.dumps(
                            discovery.progress.document(), ensure_ascii=False, sort_keys=True
                        ),
                        json.dumps(list(discovery.sources), ensure_ascii=False, sort_keys=True),
                        discovery.intent_id,
                        (
                            discovery.frozen_at.isoformat()
                            if discovery.frozen_at is not None
                            else None
                        ),
                        discovery.attempts,
                        1 if discovery.cancel_requested else 0,
                        discovery.error,
                        discovery.updated_at.isoformat(),
                        discovery.discovery_id,
                        expected_version,
                    ),
                )
                if cursor.rowcount != 1:
                    current = self._repositories.discovery._load_media_discovery_locked(
                        discovery.discovery_id
                    )
                    raise DiscoveryConflict(
                        "the discovery changed before this transition was published",
                        details={
                            "discoveryId": discovery.discovery_id,
                            "currentVersion": current.version if current is not None else None,
                        },
                    )
                self._insert_manual_intent_locked(intent, values, audit)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return (
            self._repositories.discovery.get_media_discovery(discovery.discovery_id),
            self.get_manual_intent(intent.intent_id),
        )

    def create_manual_intent(
        self,
        intent: ManualOrganizeIntent,
        items: tuple[ManualIntentItem, ...] | list[ManualIntentItem],
        audit: ManualIntentAudit,
    ) -> ManualOrganizeIntent:
        return self.create_manual_intent_with_audit(intent, items, audit)

    def create_manual_preview(
        self,
        preview: ManualOrganizePreview,
        items: tuple[ManualPreviewItem, ...] | list[ManualPreviewItem] | None = None,
    ) -> ManualOrganizePreview:
        """Publish one complete Preview atomically.

        A new Preview supersedes only the selected item identities.  The old
        aggregate is retained as history and its unselected child rows remain
        independently inspectable, so a bounded batch cannot erase a sibling
        merely because another item was re-previewed.
        """
        self._validate_manual_preview_projection(preview, items)
        values = tuple(preview.items if items is None else items)
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                self._publish_manual_preview_rows(preview, values)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        value = self.get_manual_preview(preview.preview_id)
        if value is None:
            raise ManualPreviewUnavailable(
                "published manual Preview could not be reloaded",
                details={"previewId": preview.preview_id},
            )
        return value

    @staticmethod
    def _validate_manual_preview_projection(
        preview: ManualOrganizePreview,
        items: tuple[ManualPreviewItem, ...] | list[ManualPreviewItem] | None,
    ) -> None:
        """The shared shape/ownership check for every plan publication path."""

        if not isinstance(preview, ManualOrganizePreview):
            raise ValueError("manual Preview projection is required")
        values = tuple(preview.items if items is None else items)
        if values != preview.items:
            raise ValueError("manual Preview items do not match the projection")
        if any(
            not isinstance(value, ManualPreviewItem)
            or value.preview_id != preview.preview_id
            or value.intent_id != preview.intent_id
            for value in values
        ):
            raise ValueError("manual Preview item ownership is invalid")

    def _publish_manual_preview_rows(
        self,
        preview: ManualOrganizePreview,
        values: tuple[ManualPreviewItem, ...],
    ) -> None:
        """Write the plan rows inside the caller's open immediate transaction.

        The caller owns the transaction, the lock and any extra fenced write.
        A new Preview supersedes only the selected item identities; the old
        aggregate is retained as history and its unselected child rows remain
        independently inspectable, so a bounded batch cannot erase a sibling
        merely because another item was re-previewed.
        """

        item_ids = tuple(value.item_id for value in values)
        placeholders = ", ".join("?" for _ in item_ids)
        superseded_error = "superseded by a newer Preview for this item"
        superseded_action = "inspect the newer Preview or request a fresh Preview"
        intent_row = self._connection.execute(
            "SELECT status, version, configuration_snapshot_id, "
            "configuration_snapshot_digest FROM manual_intents WHERE intent_id=?",
            (preview.intent_id,),
        ).fetchone()
        if intent_row is None:
            raise LookupError(f"manual intent {preview.intent_id!r} was not found")
            active_continuation = None
            if active_continuation is not None:
                raise ManualPreviewConflict(
                    "the source Task already has a queued continuation; no recovery "
                    "Preview was published"
                )
        if (
            intent_row["status"] != ManualIntentStatus.OPEN.value
            or int(intent_row["version"]) != preview.intent_version
            or intent_row["configuration_snapshot_id"] != preview.configuration_snapshot_id
            or intent_row["configuration_snapshot_digest"] != preview.configuration_snapshot_digest
        ):
            raise ManualIntentConflict(
                "manual intent changed; no Preview was published",
                current_version=int(intent_row["version"]),
            )
        for item in values:
            current_row = self._connection.execute(
                "SELECT * FROM manual_intent_items WHERE intent_id=? AND item_id=?",
                (preview.intent_id, item.item_id),
            ).fetchone()
            if current_row is None:
                raise LookupError(f"manual intent item {item.item_id!r} was not found")
            current_item = self._manual_item(current_row)
            if (
                current_item.version != item.item_version
                or current_item.status is not ManualIntentItemStatus.READY
                or current_item.source.document() != item.source.document()
                or current_item.choice.document() != item.choice.document()
            ):
                raise ManualIntentConflict(
                    "manual intent item changed; no Preview was published",
                    current_version=int(intent_row["version"]),
                )
        old_rows = self._connection.execute(
            f"SELECT DISTINCT preview_id FROM manual_preview_items "
            f"WHERE intent_id=? AND current=1 AND item_id IN ({placeholders})",
            (preview.intent_id, *item_ids),
        ).fetchall()
        if old_rows:
            old_preview_ids = tuple(row["preview_id"] for row in old_rows)
            self._connection.execute(
                f"UPDATE manual_preview_items SET status=?, error=?, next_action=?, "
                f"current=0, updated_at=? WHERE intent_id=? AND current=1 "
                f"AND item_id IN ({placeholders})",
                (
                    ManualPreviewItemStatus.STALE.value,
                    superseded_error,
                    superseded_action,
                    preview.updated_at.isoformat(),
                    preview.intent_id,
                    *item_ids,
                ),
            )
            old_parent_placeholders = ", ".join("?" for _ in old_preview_ids)
            self._connection.execute(
                f"UPDATE manual_previews SET status=?, error=?, next_action=?, "
                f"current=0, updated_at=? WHERE current=1 AND preview_id IN "
                f"({old_parent_placeholders})",
                (
                    ManualPreviewStatus.STALE.value,
                    superseded_error,
                    superseded_action,
                    preview.updated_at.isoformat(),
                    *old_preview_ids,
                ),
            )
        self._connection.execute(
            "INSERT INTO manual_previews "
            "(preview_id, intent_id, actor, configuration_snapshot_id, "
            "configuration_snapshot_digest, status, intent_version, created_at, "
            "updated_at, next_action, error, zero_mutation, current, truncated, "
            "previous_preview_id, unselected_item_ids_json, source_scope, "
            "source_scope_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                preview.preview_id,
                preview.intent_id,
                preview.actor,
                preview.configuration_snapshot_id,
                preview.configuration_snapshot_digest,
                preview.status.value,
                preview.intent_version,
                preview.created_at.isoformat(),
                preview.updated_at.isoformat(),
                redact_manual_text(preview.next_action),
                redact_manual_text(preview.error) if preview.error is not None else None,
                int(preview.zero_mutation),
                int(preview.current),
                int(preview.truncated),
                preview.previous_preview_id,
                json.dumps(
                    list(preview.unselected_item_ids),
                    ensure_ascii=False,
                    sort_keys=True,
                ),
                preview.source_scope,
                preview.source_scope_id,
            ),
        )
        for item in values:
            self._connection.execute(
                "INSERT INTO manual_preview_items "
                "(preview_item_id, preview_id, intent_id, item_id, position, "
                "intent_version, item_version, source_json, choice_json, "
                "configuration_snapshot_id, configuration_snapshot_digest, "
                "source_fingerprint, source_evidence_versions_json, "
                "review_versions_json, conflict_versions_json, input_fingerprint, "
                "plan_fingerprint, status, plan_json, error, next_action, "
                "zero_mutation, execution_state, truncated, created_at, updated_at, "
                "current) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "
                "?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    item.preview_item_id,
                    item.preview_id,
                    item.intent_id,
                    item.item_id,
                    item.position,
                    item.intent_version,
                    item.item_version,
                    json.dumps(item.source.document(), ensure_ascii=False, sort_keys=True),
                    json.dumps(item.choice.document(), ensure_ascii=False, sort_keys=True),
                    item.configuration_snapshot_id,
                    item.configuration_snapshot_digest,
                    item.source_fingerprint,
                    json.dumps(
                        list(item.source_evidence_versions),
                        ensure_ascii=False,
                        sort_keys=True,
                    ),
                    json.dumps(
                        list(item.review_versions),
                        ensure_ascii=False,
                        sort_keys=True,
                    ),
                    json.dumps(
                        list(item.conflict_versions),
                        ensure_ascii=False,
                        sort_keys=True,
                    ),
                    item.input_fingerprint,
                    item.plan_fingerprint,
                    item.status.value,
                    json.dumps(item.plan, ensure_ascii=False, sort_keys=True)
                    if item.plan is not None
                    else None,
                    redact_manual_text(item.error) if item.error is not None else None,
                    redact_manual_text(item.next_action),
                    int(item.zero_mutation),
                    item.execution_state,
                    int(item.truncated),
                    item.created_at.isoformat(),
                    item.updated_at.isoformat(),
                    int(item.current),
                ),
            )

    def get_manual_preview(self, preview_id: str) -> ManualOrganizePreview | None:
        if not isinstance(preview_id, str) or not preview_id.strip():
            raise ValueError("manual Preview ID is required")
        with self._lock:
            return self._load_manual_preview_locked(preview_id)

    def list_manual_previews(
        self, intent_id: str, *, limit: int = 100
    ) -> tuple[ManualOrganizePreview, ...]:
        if not isinstance(intent_id, str) or not intent_id.strip():
            raise ValueError("manual intent ID is required")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("manual Preview limit must be between 1 and 500")
        with self._lock:
            rows = self._connection.execute(
                "SELECT preview_id FROM manual_previews WHERE intent_id=? "
                "ORDER BY created_at DESC, preview_id DESC LIMIT ?",
                (intent_id, limit),
            ).fetchall()
            return tuple(self._load_manual_preview_locked(row["preview_id"]) for row in rows)

    def list_manual_previews_by_source(
        self,
        storage_id: str,
        path: str,
        *,
        resource_library_id: str | None = None,
        source_fingerprint: str | None = None,
        occurrence_id: str | None = None,
        configuration_snapshot_id: str | None = None,
        configuration_snapshot_digest: str | None = None,
        limit: int = 10,
    ) -> tuple[ManualOrganizePreview, ...]:
        """Every exact Preview whose reviewed scope contains this exact source.

        Used only to ground a same-page identity correction in durable,
        source-linked evidence.  It reads the persisted Preview plan identity
        for the exact Storage source and never mutates or re-runs analysis.

        The exact source identity is matched *in the database before ordering
        and limiting*, so an unrelated preparation with the same filename in
        another directory or Storage can never displace this source's own
        records.  When the caller supplies the source occurrence/fingerprint,
        the pinned configuration snapshot, or the ResourceLibrary/Storage
        binding, only evidence from that exact source version and pin is
        returned; a replaced file or a different binding never inherits an old
        Preview's candidate authority.
        """

        if not isinstance(storage_id, str) or not storage_id.strip():
            raise ValueError("manual Preview source Storage ID is required")
        if not isinstance(path, str) or not path.strip() or "\x00" in path:
            raise ValueError("manual Preview source path is required")
        for name, value in (
            ("ResourceLibrary ID", resource_library_id),
            ("occurrence ID", occurrence_id),
            ("configuration snapshot ID", configuration_snapshot_id),
        ):
            if value is not None and (not isinstance(value, str) or not value.strip()):
                raise ValueError(f"manual Preview source {name} is invalid")
        if configuration_snapshot_digest is not None and (
            not isinstance(configuration_snapshot_digest, str)
            or not configuration_snapshot_digest.strip()
        ):
            raise ValueError("manual Preview source configuration digest is invalid")
        if source_fingerprint is not None and (
            not isinstance(source_fingerprint, str)
            or len(source_fingerprint) != 64
            or any(character not in "0123456789abcdef" for character in source_fingerprint)
        ):
            raise ValueError("manual Preview source fingerprint is invalid")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("manual Preview source limit must be between 1 and 100")
        # ``source_json`` is canonical JSON, so the exact Storage ID and full
        # path are matched with ``json_extract`` equality before ordering and
        # limiting.  A path that merely contains the requested text can never
        # be mistaken for the exact source, and unrelated rows cannot consume
        # the bounded result window.
        clauses = [
            "json_extract(i.source_json, '$.storageId') = ?",
            "json_extract(i.source_json, '$.path') = ?",
        ]
        parameters: list[object] = [storage_id, path]
        if resource_library_id is not None:
            clauses.append("json_extract(i.source_json, '$.resourceLibraryId') = ?")
            parameters.append(resource_library_id)
        if source_fingerprint is not None:
            clauses.append("i.source_fingerprint = ?")
            parameters.append(source_fingerprint)
        if occurrence_id is not None:
            clauses.append("json_extract(i.source_json, '$.occurrenceId') = ?")
            parameters.append(occurrence_id)
        if configuration_snapshot_id is not None:
            clauses.append("p.configuration_snapshot_id = ?")
            parameters.append(configuration_snapshot_id)
        if configuration_snapshot_digest is not None:
            clauses.append("p.configuration_snapshot_digest = ?")
            parameters.append(configuration_snapshot_digest)
        parameters.append(limit)
        query = (
            "SELECT DISTINCT p.preview_id FROM manual_previews p "
            "JOIN manual_preview_items i ON i.preview_id=p.preview_id "
            f"WHERE {' AND '.join(clauses)} "
            "ORDER BY p.created_at DESC, p.preview_id DESC LIMIT ?"
        )
        with self._lock:
            rows = self._connection.execute(query, tuple(parameters)).fetchall()
            previews = tuple(self._load_manual_preview_locked(row["preview_id"]) for row in rows)
        return tuple(
            preview
            for preview in previews
            if (
                configuration_snapshot_id is None
                or preview.configuration_snapshot_id == configuration_snapshot_id
            )
            and (
                configuration_snapshot_digest is None
                or preview.configuration_snapshot_digest == configuration_snapshot_digest
            )
            and any(
                getattr(item.source, "storage_id", None) == storage_id
                and getattr(item.source, "path", None) == path
                and (
                    resource_library_id is None
                    or getattr(item.source, "resource_library_id", None) == resource_library_id
                )
                and (
                    source_fingerprint is None
                    or getattr(item.source, "fingerprint", None) == source_fingerprint
                )
                and (
                    occurrence_id is None
                    or getattr(item.source, "occurrence_id", None) == occurrence_id
                )
                for item in preview.items
            )
        )

    def get_latest_manual_preview(self, intent_id: str) -> ManualOrganizePreview | None:
        values = self.list_manual_previews(intent_id, limit=1)
        return values[0] if values else None

    def list_manual_previews_by_scope(
        self, source_scope: str, source_scope_id: str, *, limit: int = 100
    ) -> tuple[ManualOrganizePreview, ...]:
        if source_scope not in {"file", "resource_library"}:
            raise ValueError("manual Preview source scope is invalid")
        if not isinstance(source_scope_id, str) or not source_scope_id.strip():
            raise ValueError("manual Preview source scope ID is required")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("manual Preview limit must be between 1 and 500")
        with self._lock:
            rows = self._connection.execute(
                "SELECT preview_id FROM manual_previews "
                "WHERE source_scope=? AND source_scope_id=? "
                "ORDER BY created_at DESC, preview_id DESC LIMIT ?",
                (source_scope, source_scope_id, limit),
            ).fetchall()
            return tuple(self._load_manual_preview_locked(row["preview_id"]) for row in rows)

    def mark_manual_preview_items_stale(
        self,
        intent_id: str,
        item_ids: tuple[str, ...] | list[str],
        reason: str,
        now: datetime,
    ) -> int:
        if not isinstance(intent_id, str) or not intent_id.strip():
            raise ValueError("manual intent ID is required")
        values = tuple(item_ids)
        if not values:
            return 0
        if not isinstance(reason, str) or not reason.strip() or len(reason) > 512:
            raise ValueError("manual Preview stale reason is invalid")
        if now.tzinfo is None:
            raise ValueError("manual Preview stale timestamp must include timezone")
        placeholders = ", ".join("?" for _ in values)
        action = "request a fresh Preview for the affected item(s)"
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                rows = self._connection.execute(
                    f"SELECT DISTINCT preview_id FROM manual_preview_items WHERE intent_id=? "
                    f"AND current=1 AND item_id IN ({placeholders})",
                    (intent_id, *values),
                ).fetchall()
                cursor = self._connection.execute(
                    f"UPDATE manual_preview_items SET status=?, error=?, next_action=?, "
                    f"current=0, updated_at=? WHERE intent_id=? AND current=1 "
                    f"AND item_id IN ({placeholders})",
                    (
                        ManualPreviewItemStatus.STALE.value,
                        reason,
                        "request a fresh Preview for this item",
                        now.isoformat(),
                        intent_id,
                        *values,
                    ),
                )
                preview_ids = tuple(row["preview_id"] for row in rows)
                for preview_id in preview_ids:
                    self._connection.execute(
                        "UPDATE manual_previews SET status=?, error=?, next_action=?, "
                        "current=0, updated_at=? WHERE preview_id=? AND current=1",
                        (
                            ManualPreviewStatus.STALE.value,
                            reason,
                            action,
                            now.isoformat(),
                            preview_id,
                        ),
                    )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return cursor.rowcount

    def discard_manual_preview(self, preview_id: str, reason: str, now: datetime) -> int:
        """Retire exactly one never-published Preview, and nothing else.

        A Worker may analyze a frozen manifest and then lose the plan
        publication race to an operator pause/cancel or a successor claim.  The
        analyzed plan was never linked to its run and never entered a
        confirmation, so it must stop being the intent's current summary.  The
        update is scoped to this exact ``preview_id`` and only to rows that are
        still ``current``: a newer plan (for example a successor's link, or a
        continued run's re-analysis) is never touched.  Everything stays durable
        as stale history; nothing is deleted.
        """

        if not isinstance(preview_id, str) or not preview_id.strip():
            raise ValueError("manual Preview ID is required")
        if not isinstance(reason, str) or not reason.strip() or len(reason) > 512:
            raise ValueError("manual Preview discard reason is invalid")
        if now.tzinfo is None:
            raise ValueError("manual Preview discard timestamp must include timezone")
        action = "request a fresh Preview for the same scope"
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                cursor = self._connection.execute(
                    "UPDATE manual_preview_items SET status=?, error=?, next_action=?, "
                    "current=0, updated_at=? WHERE preview_id=? AND current=1",
                    (
                        ManualPreviewItemStatus.STALE.value,
                        reason,
                        action,
                        now.isoformat(),
                        preview_id,
                    ),
                )
                self._connection.execute(
                    "UPDATE manual_previews SET status=?, error=?, next_action=?, "
                    "current=0, updated_at=? WHERE preview_id=? AND current=1",
                    (
                        ManualPreviewStatus.STALE.value,
                        reason,
                        action,
                        now.isoformat(),
                        preview_id,
                    ),
                )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return cursor.rowcount

    def get_manual_intent(self, intent_id: str) -> ManualOrganizeIntent | None:
        if not isinstance(intent_id, str) or not intent_id.strip():
            raise ValueError("manual intent ID is required")
        with self._lock:
            return self._load_manual_intent_locked(intent_id)

    def list_manual_intents(self, *, limit: int = 100) -> tuple[ManualOrganizeIntent, ...]:
        if isinstance(limit, bool) or not 1 <= limit <= 500:
            raise ValueError("manual intent limit must be between 1 and 500")
        with self._lock:
            rows = self._connection.execute(
                "SELECT intent_id FROM manual_intents "
                "ORDER BY created_at DESC, intent_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return tuple(self._load_manual_intent_locked(row["intent_id"]) for row in rows)

    def list_manual_intent_audit(
        self, intent_id: str, *, limit: int = 256
    ) -> tuple[ManualIntentAudit, ...]:
        if isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise ValueError("manual intent audit limit must be between 1 and 1000")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM manual_intent_audit WHERE intent_id=? "
                "ORDER BY occurred_at ASC, audit_id ASC LIMIT ?",
                (intent_id, limit),
            ).fetchall()
        return tuple(self._manual_audit(row) for row in rows)

    def update_manual_intent_choice_with_audit(
        self,
        intent: ManualOrganizeIntent,
        item: ManualIntentItem,
        expected_intent_version: int,
        expected_item_version: int,
        audit: ManualIntentAudit,
    ) -> ManualOrganizeIntent:
        if (
            intent.intent_id != item.intent_id
            or audit.intent_id != intent.intent_id
            or audit.item_id != item.item_id
        ):
            raise ValueError("manual intent choice audit identity is invalid")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                current = self._load_manual_intent_locked(intent.intent_id)
                if current is None:
                    raise LookupError(f"manual intent {intent.intent_id!r} was not found")
                if current.version != expected_intent_version:
                    raise ManualIntentConflict(
                        "manual intent version is stale; no choice was changed", intent=current
                    )
                current_item = next(
                    (value for value in current.items if value.item_id == item.item_id), None
                )
                if current_item is None:
                    raise LookupError(f"manual intent item {item.item_id!r} was not found")
                if current_item.version != expected_item_version:
                    raise ManualIntentConflict(
                        "manual intent item version is stale; no choice was changed", intent=current
                    )
                cursor = self._connection.execute(
                    "UPDATE manual_intents SET version=?, updated_at=?, next_action=?, error=? "
                    "WHERE intent_id=? AND version=?",
                    (
                        intent.version,
                        intent.updated_at.isoformat(),
                        intent.next_action,
                        intent.error,
                        intent.intent_id,
                        expected_intent_version,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ManualIntentConflict(
                        "manual intent version is stale; no choice was changed",
                        intent=self._load_manual_intent_locked(intent.intent_id),
                    )
                cursor = self._connection.execute(
                    "UPDATE manual_intent_items SET choice_json=?, status=?, error=?, "
                    "version=?, updated_at=? "
                    "WHERE item_id=? AND intent_id=? AND version=?",
                    (
                        json.dumps(item.choice.document(), ensure_ascii=False, sort_keys=True),
                        item.status.value,
                        item.error,
                        item.version,
                        item.updated_at.isoformat(),
                        item.item_id,
                        item.intent_id,
                        expected_item_version,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ManualIntentConflict(
                        "manual intent item version is stale; no choice was changed",
                        intent=self._load_manual_intent_locked(intent.intent_id),
                    )
                preview_stale_error = "manual choice changed after Preview"
                preview_stale_action = "request a fresh Preview for this item"
                self._connection.execute(
                    "UPDATE manual_preview_items SET status=?, error=?, next_action=?, "
                    "current=0, updated_at=? WHERE intent_id=? AND item_id=? AND current=1",
                    (
                        ManualPreviewItemStatus.STALE.value,
                        preview_stale_error,
                        preview_stale_action,
                        item.updated_at.isoformat(),
                        item.intent_id,
                        item.item_id,
                    ),
                )
                self._connection.execute(
                    "UPDATE manual_previews SET status=?, error=?, next_action=?, "
                    "current=0, updated_at=? WHERE current=1 AND preview_id IN "
                    "(SELECT preview_id FROM manual_preview_items WHERE intent_id=? "
                    "AND item_id=?)",
                    (
                        ManualPreviewStatus.STALE.value,
                        preview_stale_error,
                        preview_stale_action,
                        item.updated_at.isoformat(),
                        item.intent_id,
                        item.item_id,
                    ),
                )
                self._insert_manual_intent_audit(audit)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return self.get_manual_intent(intent.intent_id)

    def update_manual_intent_status_with_audit(
        self,
        intent: ManualOrganizeIntent,
        expected_version: int,
        audit: ManualIntentAudit,
    ) -> ManualOrganizeIntent:
        if audit.intent_id != intent.intent_id or audit.item_id is not None:
            raise ValueError("manual intent status audit identity is invalid")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                current = self._load_manual_intent_locked(intent.intent_id)
                if current is None:
                    raise LookupError(f"manual intent {intent.intent_id!r} was not found")
                if current.version != expected_version:
                    raise ManualIntentConflict(
                        "manual intent version is stale; no cancellation was recorded",
                        intent=current,
                    )
                cursor = self._connection.execute(
                    "UPDATE manual_intents SET status=?, version=?, updated_at=?, "
                    "next_action=?, error=? "
                    "WHERE intent_id=? AND version=?",
                    (
                        intent.status.value,
                        intent.version,
                        intent.updated_at.isoformat(),
                        intent.next_action,
                        intent.error,
                        intent.intent_id,
                        expected_version,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ManualIntentConflict(
                        "manual intent version is stale; no cancellation was recorded",
                        intent=self._load_manual_intent_locked(intent.intent_id),
                    )
                self._connection.execute(
                    "UPDATE manual_intent_items SET status=?, updated_at=? WHERE intent_id=?",
                    (
                        ManualIntentItemStatus.CANCELLED.value,
                        intent.updated_at.isoformat(),
                        intent.intent_id,
                    ),
                )
                preview_stale_error = "manual intent was cancelled after Preview"
                preview_stale_action = "create a new intent before requesting Preview"
                self._connection.execute(
                    "UPDATE manual_preview_items SET status=?, error=?, next_action=?, "
                    "current=0, updated_at=? WHERE intent_id=? AND current=1",
                    (
                        ManualPreviewItemStatus.STALE.value,
                        preview_stale_error,
                        preview_stale_action,
                        intent.updated_at.isoformat(),
                        intent.intent_id,
                    ),
                )
                self._connection.execute(
                    "UPDATE manual_previews SET status=?, error=?, next_action=?, "
                    "current=0, updated_at=? WHERE intent_id=? AND current=1",
                    (
                        ManualPreviewStatus.STALE.value,
                        preview_stale_error,
                        preview_stale_action,
                        intent.updated_at.isoformat(),
                        intent.intent_id,
                    ),
                )
                self._insert_manual_intent_audit(audit)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return self.get_manual_intent(intent.intent_id)

    def _load_manual_preview_locked(self, preview_id: str) -> ManualOrganizePreview | None:
        row = self._connection.execute(
            "SELECT * FROM manual_previews WHERE preview_id=?", (preview_id,)
        ).fetchone()
        if row is None:
            return None
        item_rows = self._connection.execute(
            "SELECT * FROM manual_preview_items WHERE preview_id=? "
            "ORDER BY position ASC, item_id ASC",
            (preview_id,),
        ).fetchall()
        try:
            items = tuple(self._manual_preview_item(value) for value in item_rows)
            return ManualOrganizePreview(
                preview_id=row["preview_id"],
                intent_id=row["intent_id"],
                actor=row["actor"],
                intent_version=int(row["intent_version"]),
                configuration_snapshot_id=row["configuration_snapshot_id"],
                configuration_snapshot_digest=row["configuration_snapshot_digest"],
                status=ManualPreviewStatus(row["status"]),
                items=items,
                created_at=datetime.fromisoformat(row["created_at"]),
                updated_at=datetime.fromisoformat(row["updated_at"]),
                next_action=row["next_action"],
                error=row["error"],
                zero_mutation=bool(row["zero_mutation"]),
                current=bool(row["current"]),
                truncated=bool(row["truncated"]),
                previous_preview_id=row["previous_preview_id"],
                unselected_item_ids=tuple(json.loads(row["unselected_item_ids_json"])),
                source_scope=(row["source_scope"] if "source_scope" in row.keys() else None),
                source_scope_id=(
                    row["source_scope_id"] if "source_scope_id" in row.keys() else None
                ),
            )
        except Exception as error:
            raise ManualPreviewUnavailable(
                "durable manual Preview state is corrupt or unavailable",
                details={"previewId": preview_id, "reason": type(error).__name__},
            ) from error

    @staticmethod
    def _manual_preview_item(row: sqlite3.Row) -> ManualPreviewItem:
        return ManualPreviewItem(
            preview_item_id=row["preview_item_id"],
            preview_id=row["preview_id"],
            intent_id=row["intent_id"],
            item_id=row["item_id"],
            position=int(row["position"]),
            intent_version=int(row["intent_version"]),
            item_version=int(row["item_version"]),
            source=ManualSourceIdentity.from_document(json.loads(row["source_json"])),
            choice=ManualChoice.from_document(json.loads(row["choice_json"])),
            configuration_snapshot_id=row["configuration_snapshot_id"],
            configuration_snapshot_digest=row["configuration_snapshot_digest"],
            source_fingerprint=row["source_fingerprint"],
            source_evidence_versions=tuple(json.loads(row["source_evidence_versions_json"])),
            review_versions=tuple(json.loads(row["review_versions_json"])),
            conflict_versions=tuple(json.loads(row["conflict_versions_json"])),
            input_fingerprint=row["input_fingerprint"],
            plan_fingerprint=row["plan_fingerprint"],
            status=ManualPreviewItemStatus(row["status"]),
            plan=json.loads(row["plan_json"]) if row["plan_json"] is not None else None,
            error=row["error"],
            next_action=row["next_action"],
            zero_mutation=bool(row["zero_mutation"]),
            execution_state=row["execution_state"],
            truncated=bool(row["truncated"]),
            created_at=datetime.fromisoformat(row["created_at"]),
            updated_at=datetime.fromisoformat(row["updated_at"]),
            current=bool(row["current"]),
        )

    def _load_manual_intent_locked(self, intent_id: str) -> ManualOrganizeIntent | None:
        row = self._connection.execute(
            "SELECT * FROM manual_intents WHERE intent_id=?", (intent_id,)
        ).fetchone()
        if row is None:
            return None
        item_rows = self._connection.execute(
            "SELECT * FROM manual_intent_items WHERE intent_id=? "
            "ORDER BY position ASC, item_id ASC",
            (intent_id,),
        ).fetchall()
        try:
            options = ManualConfigurationSnapshot.from_document(json.loads(row["options_json"]))
            items = tuple(self._manual_item(value) for value in item_rows)
            return ManualOrganizeIntent(
                row["intent_id"],
                row["actor"],
                row["configuration_snapshot_id"],
                row["configuration_snapshot_digest"],
                ManualIntentStatus(row["status"]),
                int(row["version"]),
                datetime.fromisoformat(row["created_at"]),
                datetime.fromisoformat(row["updated_at"]),
                items,
                options,
                row["next_action"],
                row["error"],
                (),
            )
        except Exception as error:
            raise ManualIntentUnavailable(
                "durable manual intent state is corrupt or unavailable",
                details={"intentId": intent_id, "reason": type(error).__name__},
            ) from error

    def _insert_manual_intent_audit(self, audit: ManualIntentAudit) -> None:
        self._connection.execute(
            "INSERT INTO manual_intent_audit "
            "(audit_id, intent_id, item_id, actor, action, before_json, after_json, occurred_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                audit.audit_id,
                audit.intent_id,
                audit.item_id,
                audit.actor,
                audit.action,
                json.dumps(audit.before, ensure_ascii=False, sort_keys=True),
                json.dumps(audit.after, ensure_ascii=False, sort_keys=True),
                audit.occurred_at.isoformat(),
            ),
        )

    @staticmethod
    def _manual_item_values(item: ManualIntentItem) -> tuple[object, ...]:
        """Serialize one intent item without inventing catalog history.

        The physical table keeps its historical column names so a supported
        existing runtime database reopens unchanged, but the *authority* is now
        the immutable source document written to ``source_identity_json``; the
        legacy observation-history columns carry only the deterministic source
        identity and the single observation timestamp this intent was admitted
        under.  No column fabricates a scan status or a scan ID that no walk
        actually produced.
        """

        source = item.source
        return (
            item.item_id,
            item.intent_id,
            item.position,
            source.source_id,
            source.storage_id,
            source.resource_library_id,
            source.path,
            source.filename,
            source.extension,
            source.size,
            source.modified_at.isoformat(),
            source.observed_at.isoformat(),
            source.observed_at.isoformat(),
            source.stable_since.isoformat() if source.stable_since else None,
            "ready" if source.ready else "unverified",
            None,
            json.dumps(source.document(), ensure_ascii=False, sort_keys=True),
            json.dumps(item.choice.document(), ensure_ascii=False, sort_keys=True),
            item.status.value,
            item.error,
            item.version,
            item.created_at.isoformat(),
            item.updated_at.isoformat(),
        )

    @staticmethod
    def _manual_item(row: sqlite3.Row) -> ManualIntentItem:
        identity_json = (
            row["source_identity_json"] if "source_identity_json" in row.keys() else None
        )
        if not identity_json:
            # An intent admitted before source evidence was captured has no
            # observation to re-validate.  It stays readable and is honestly
            # reported as unverified rather than reconstructed from stale
            # catalog columns that no longer exist.
            raise ManualIntentUnavailable(
                "this manual intent predates exact source evidence and cannot be continued",
                details={
                    "intentId": row["intent_id"],
                    "itemId": row["item_id"],
                    "nextAction": (
                        "select the current live source again and prepare a fresh summary"
                    ),
                },
            )
        source = ManualSourceIdentity.from_document(json.loads(identity_json))
        return ManualIntentItem(
            row["item_id"],
            row["intent_id"],
            int(row["position"]),
            source,
            ManualChoice.from_document(json.loads(row["choice_json"])),
            ManualIntentItemStatus(row["status"]),
            row["error"],
            int(row["version"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
        )

    @staticmethod
    def _manual_audit(row: sqlite3.Row) -> ManualIntentAudit:
        return ManualIntentAudit(
            row["audit_id"],
            row["intent_id"],
            row["item_id"],
            row["actor"],
            row["action"],
            json.loads(row["before_json"]),
            json.loads(row["after_json"]),
            datetime.fromisoformat(row["occurred_at"]),
        )
