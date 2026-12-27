from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import threading
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

from mediaflow.domain.api_tokens import ApiTokenAdmissionError
from mediaflow.domain.configuration_management import (
    DEPLOYMENT_LOCATION_KEY_NAME,
    STORAGE_BROWSER_CURSOR_KEY_NAME,
    AutomationDefinitionSaveError,
    ClassificationPreviewEvidence,
    ConfigurationActivationConflict,
    ConfigurationChangeAudit,
    ConfigurationClassificationPreviewStatus,
    ConfigurationDestinationPrecheckStatus,
    ConfigurationDestinationPreviewStatus,
    ConfigurationFirstDraftConflict,
    ConfigurationNamingPreviewStatus,
    ConfigurationObjectKind,
    ConfigurationObjectReferenced,
    ConfigurationOrganizeAuthorityStatus,
    ConfigurationReference,
    ConfigurationReferencePolicy,
    ConfigurationSetupCheckStatus,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
    ConfigurationVersionConflict,
    DestinationPrecheckEvidence,
    DestinationPreviewEvidence,
    LocalSetupCheckEvidence,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ManagedStorageConfiguration,
    NamingPreviewEvidence,
    OrganizeAuthorityEvidence,
    PublishedRuntimeSource,
    RecognitionStrategyTestEvidence,
    RuntimeSnapshotUnavailable,
    StorageConfigurationType,
    StorageSetupCheckEvidence,
    validate_configuration_object_id,
    validate_storage_configuration,
)
from mediaflow.domain.security import ApiPermission
from mediaflow.infrastructure.sqlite_applicability import (
    STORE_ORIGIN_COMPONENT,
    assert_supported_database,
    evaluate_database_applicability,
    read_database_markers_from_connection,
)
from mediaflow.infrastructure.sqlite_configuration_schema import (
    CONFIGURATION_SCHEMA_VERSION,
)
from mediaflow.infrastructure.sqlite_initialization import execute_script
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION
from mediaflow.infrastructure.sqlite_token_authority import require_live_api_token


class SQLiteConfigurationRepository:
    """Durable configuration CRUD adapter; it never constructs Storage providers."""

    _SOURCE_KINDS = {
        ConfigurationObjectKind.RESOURCE_LIBRARY,
        ConfigurationObjectKind.MEDIA_LIBRARY,
    }

    def __init__(self, database_path: str | Path) -> None:
        self._path = Path(database_path)
        assert_supported_database(
            self._path,
            current_runtime_version=SCHEMA_VERSION,
            current_configuration_version=CONFIGURATION_SCHEMA_VERSION,
        )
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._connection = sqlite3.connect(str(self._path), check_same_thread=False)
        self._lock = threading.RLock()
        try:
            self._connection.row_factory = sqlite3.Row
            self._connection.execute("PRAGMA foreign_keys = ON")
            self._initialize()
        except BaseException:
            self._connection.close()
            raise

    @property
    def database_path(self) -> str:
        """Return the bootstrap locator used by this configuration store."""

        return str(self._path)

    def close(self) -> None:
        with self._lock:
            self._connection.close()

    def __enter__(self) -> SQLiteConfigurationRepository:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def create_storage(
        self,
        storage: ManagedStorageConfiguration,
        audit: ConfigurationChangeAudit,
    ) -> ManagedStorageConfiguration:
        candidate = validate_storage_configuration(storage)
        if candidate.version != 1:
            raise ValueError("a new Storage configuration must start at version 1")
        if self._get_row(candidate.storage_id) is not None:
            raise ValueError(f"Storage configuration {candidate.storage_id!r} already exists")
        normalized_audit = self._normalize_audit(
            audit,
            ConfigurationObjectKind.STORAGE,
            candidate.storage_id,
            {},
            candidate.document(),
        )
        occurred_at = normalized_audit.occurred_at.isoformat()
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO configuration_objects
                (object_kind, object_id, enabled, payload, version, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ConfigurationObjectKind.STORAGE.value,
                    candidate.storage_id,
                    int(candidate.enabled),
                    self._json(candidate.document()),
                    candidate.version,
                    occurred_at,
                    occurred_at,
                ),
            )
            self._insert_audit(normalized_audit)
        return candidate

    def get_storage(self, storage_id: str) -> ManagedStorageConfiguration | None:
        row = self._get_row(storage_id)
        return None if row is None else self._storage(row)

    def list_storages(
        self,
        *,
        include_disabled: bool = True,
    ) -> tuple[ManagedStorageConfiguration, ...]:
        sql = "SELECT * FROM configuration_objects WHERE object_kind=?"
        values: tuple[object, ...] = (ConfigurationObjectKind.STORAGE.value,)
        if not include_disabled:
            sql += " AND enabled=1"
        sql += " ORDER BY object_id"
        with self._lock:
            rows = self._connection.execute(sql, values).fetchall()
        return tuple(self._storage(row) for row in rows)

    def update_storage(
        self,
        storage: ManagedStorageConfiguration,
        expected_version: int,
        audit: ConfigurationChangeAudit,
    ) -> ManagedStorageConfiguration:
        candidate = validate_storage_configuration(storage)
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise ConfigurationVersionConflict(
                "expected Storage version must be a positive integer"
            )
        if candidate.version != expected_version:
            raise ConfigurationVersionConflict("Storage candidate and expected version must match")
        current_row = self._get_row(candidate.storage_id)
        if current_row is None:
            raise LookupError(f"Storage configuration {candidate.storage_id!r} was not found")
        with self._lock, self._connection:
            # Serialize the read/verify/write cycle so a same-version replacement
            # cannot race an update after the service fetched its optimistic token.
            self._connection.execute("BEGIN IMMEDIATE")
            locked_row = self._get_row(candidate.storage_id)
            if locked_row is None or int(locked_row["version"]) != expected_version:
                self._raise_version_or_missing(candidate.storage_id)
            current = self._storage(locked_row)
            normalized_audit = self._normalize_audit(
                audit,
                ConfigurationObjectKind.STORAGE,
                candidate.storage_id,
                current.document(),
                candidate.document(),
            )
            occurred_at = normalized_audit.occurred_at.isoformat()
            next_version = expected_version + 1
            cursor = self._connection.execute(
                """
                UPDATE configuration_objects
                SET enabled=?, payload=?, version=?, updated_at=?
                WHERE object_kind=? AND object_id=? AND version=?
                """,
                (
                    int(candidate.enabled),
                    self._json(candidate.document()),
                    next_version,
                    occurred_at,
                    ConfigurationObjectKind.STORAGE.value,
                    candidate.storage_id,
                    expected_version,
                ),
            )
            if cursor.rowcount != 1:
                self._raise_version_or_missing(candidate.storage_id)
            self._insert_audit(normalized_audit)
        return replace(candidate, version=next_version)

    def delete_storage(
        self,
        storage_id: str,
        audit: ConfigurationChangeAudit,
    ) -> None:
        with self._lock, self._connection:
            # BEGIN IMMEDIATE serializes the reference check with concurrent writers.
            self._connection.execute("BEGIN IMMEDIATE")
            row = self._get_row(storage_id)
            if row is None:
                raise LookupError(f"Storage configuration {storage_id!r} was not found")
            reference_count = self._reference_count(ConfigurationObjectKind.STORAGE, storage_id)
            policy = ConfigurationReferencePolicy(ConfigurationObjectKind.STORAGE)
            if not policy.can_delete(reference_count):
                raise ConfigurationObjectReferenced(
                    ConfigurationObjectKind.STORAGE,
                    storage_id,
                    reference_count,
                )
            current = self._storage(row)
            normalized_audit = self._normalize_audit(
                audit,
                ConfigurationObjectKind.STORAGE,
                storage_id,
                current.document(),
                {},
            )
            self._connection.execute(
                """
                DELETE FROM configuration_objects
                WHERE object_kind=? AND object_id=?
                """,
                (ConfigurationObjectKind.STORAGE.value, storage_id),
            )
            self._insert_audit(normalized_audit)

    def list_references(
        self,
        kind: ConfigurationObjectKind,
        object_id: str,
    ) -> int:
        if not isinstance(kind, ConfigurationObjectKind):
            raise ValueError("configuration reference kind is required")
        self._object_id(object_id)
        with self._lock:
            return self._reference_count(kind, object_id)

    def record_storage_reference(self, reference: ConfigurationReference) -> None:
        if reference.target_kind is not ConfigurationObjectKind.STORAGE:
            raise ValueError("configuration reference target must be Storage")
        if reference.source_kind not in self._SOURCE_KINDS:
            raise ValueError("Storage references may only come from Resource/Media Libraries")
        source_id = self._object_id(reference.source_id)
        target_id = self._object_id(reference.target_id)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            if self._get_row(target_id) is None:
                raise LookupError(f"Storage configuration {target_id!r} was not found")
            try:
                self._connection.execute(
                    """
                    INSERT INTO configuration_references VALUES (?, ?, ?, ?)
                    """,
                    (
                        reference.source_kind.value,
                        source_id,
                        reference.target_kind.value,
                        target_id,
                    ),
                )
            except sqlite3.IntegrityError as error:
                raise ValueError("configuration reference already exists") from error

    def list_audits(
        self,
        kind: ConfigurationObjectKind,
        object_id: str,
        *,
        limit: int = 50,
    ) -> tuple[ConfigurationChangeAudit, ...]:
        if not isinstance(kind, ConfigurationObjectKind):
            raise ValueError("configuration audit kind is required")
        self._object_id(object_id)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("configuration audit limit must be between 1 and 500")
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT * FROM configuration_change_audits
                WHERE object_kind=? AND object_id=?
                ORDER BY occurred_at DESC, sequence DESC LIMIT ?
                """,
                (kind.value, object_id, limit),
            ).fetchall()
        return tuple(self._audit(row) for row in rows)

    def create_revision(
        self, revision: ManagedConfigurationRevision
    ) -> ManagedConfigurationRevision:
        """Persist a new Draft without changing the active workflow authority."""
        self._validate_revision(revision)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            created = self._insert_revision(revision)
        return created

    def create_revision_with_audit(
        self,
        revision: ManagedConfigurationRevision,
        audit: ConfigurationChangeAudit,
    ) -> ManagedConfigurationRevision:
        """Create a Draft and its lifecycle audit in one SQLite transaction."""

        self._validate_revision(revision)
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                created = self._insert_revision(revision)
                self._insert_audit(
                    self._normalize_audit(
                        audit,
                        ConfigurationObjectKind.SYSTEM_SETTINGS,
                        created.revision_id,
                        audit.before,
                        {**audit.after, "revisionSequence": created.revision_sequence},
                    )
                )
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise
        return created

    def create_first_draft_with_audit(
        self,
        revision: ManagedConfigurationRevision,
        audit: ConfigurationChangeAudit,
    ) -> ManagedConfigurationRevision:
        """Admit the server-owned first setup Draft exactly once.

        The transaction serializes the authority check, existing-starter check,
        revision insert, and audit insert.  This keeps two API processes from
        both observing an empty setup store and creating competing starters.
        """

        self._validate_revision(revision)
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                active_row = self._connection.execute(
                    "SELECT * FROM managed_configuration_revisions WHERE status=? "
                    "ORDER BY revision_sequence DESC LIMIT 1",
                    (ManagedConfigurationStatus.ACTIVE.value,),
                ).fetchone()
                if active_row is not None:
                    raise self._first_draft_conflict(
                        active_row,
                        message=(
                            "managed Active configuration already exists; first setup is closed"
                        ),
                        durable_state="active_configuration_preserved",
                        next_action="import a new Draft from the current Active configuration",
                    )

                authority = self._connection.execute(
                    "SELECT last_active_revision_id, last_active_version, last_active_digest "
                    "FROM managed_configuration_authority WHERE singleton=1"
                ).fetchone()
                if authority is not None:
                    raise ConfigurationFirstDraftConflict(
                        "managed Active configuration is unavailable; first setup is closed",
                        revision_id=authority["last_active_revision_id"],
                        version=int(authority["last_active_version"]),
                        digest=authority["last_active_digest"],
                        durable_state="managed_active_unavailable",
                        next_action=(
                            "inspect configuration status and stage an explicit recovery Draft"
                        ),
                    )

                existing_row = self._first_setup_revision_row()
                if existing_row is not None:
                    raise self._first_draft_conflict(
                        existing_row,
                        message="the first setup Draft already exists",
                        durable_state="setup_draft_preserved",
                        next_action=(
                            "reload configuration status and resume the existing setup Draft"
                        ),
                    )

                created = self._insert_revision(revision)
                self._insert_audit(
                    self._normalize_audit(
                        audit,
                        ConfigurationObjectKind.SYSTEM_SETTINGS,
                        created.revision_id,
                        audit.before,
                        {**audit.after, "revisionSequence": created.revision_sequence},
                    )
                )
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise
        return created

    def _first_setup_revision_row(self) -> sqlite3.Row | None:
        """Find a first setup revision without trusting a user-editable payload alone."""

        audited = self._connection.execute(
            """
            SELECT r.*
            FROM managed_configuration_revisions AS r
            JOIN configuration_change_audits AS a
              ON a.object_kind=? AND a.object_id=r.revision_id
             AND a.action=?
            ORDER BY a.sequence ASC
            LIMIT 1
            """,
            (
                ConfigurationObjectKind.SYSTEM_SETTINGS.value,
                "first_draft_create",
            ),
        ).fetchone()
        if audited is not None:
            return audited
        rows = self._connection.execute(
            "SELECT * FROM managed_configuration_revisions "
            "ORDER BY revision_sequence ASC, revision_id ASC"
        ).fetchall()
        for row in rows:
            try:
                document = json.loads(row["payload"])
            except (TypeError, ValueError):
                continue
            setup = document.get("setup") if isinstance(document, dict) else None
            if isinstance(setup, dict) and setup.get("kind") == "first_runtime_setup":
                return row
        return None

    @staticmethod
    def _first_draft_conflict(
        row: sqlite3.Row,
        *,
        message: str,
        durable_state: str,
        next_action: str,
    ) -> ConfigurationFirstDraftConflict:
        try:
            revision = SQLiteConfigurationRepository._revision(row)
        except Exception:
            return ConfigurationFirstDraftConflict(
                message,
                revision_id=row["revision_id"],
                version=int(row["version"]),
                digest=row["digest"],
                durable_state=durable_state,
                next_action=next_action,
            )
        return ConfigurationFirstDraftConflict(
            message,
            revision=revision,
            durable_state=durable_state,
            next_action=next_action,
        )

    def _insert_revision(
        self, revision: ManagedConfigurationRevision
    ) -> ManagedConfigurationRevision:
        if self.get_revision(revision.revision_id) is not None:
            raise ValueError(f"configuration revision {revision.revision_id!r} already exists")
        latest = self._connection.execute(
            "SELECT MAX(revision_sequence) AS sequence FROM managed_configuration_revisions"
        ).fetchone()
        sequence = int(latest["sequence"]) + 1 if latest["sequence"] is not None else 1
        created = replace(revision, revision_sequence=sequence)
        self._connection.execute(
            """
            INSERT INTO managed_configuration_revisions
            (revision_id, revision_sequence, version, status, schema_version, digest, payload,
             validation_errors, created_at, updated_at, validated_at, activated_at,
             base_active_revision_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            self._revision_values(created),
        )
        return created

    def get_revision(self, revision_id: str) -> ManagedConfigurationRevision | None:
        if not isinstance(revision_id, str) or not revision_id.strip():
            raise ValueError("configuration revision ID is required")
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_configuration_revisions WHERE revision_id=?",
                (revision_id,),
            ).fetchone()
        if row is None:
            return None
        try:
            return self._revision(row)
        except Exception as error:
            if row["status"] == ManagedConfigurationStatus.ACTIVE.value:
                marker = self.last_known_active()
                raise RuntimeSnapshotUnavailable(
                    "managed Active configuration is unreadable",
                    revision_id=marker.get("revisionId") if marker else revision_id,
                    version=marker.get("revisionSequence") if marker else None,
                    digest=marker.get("digest") if marker else None,
                    reason="active_unreadable",
                ) from error
            raise

    def list_revisions(self, *, limit: int = 100) -> tuple[ManagedConfigurationRevision, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("configuration revision limit must be between 1 and 500")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM managed_configuration_revisions "
                "ORDER BY revision_sequence DESC, revision_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return tuple(self._revision(row) for row in rows)

    def discard_revision(self, revision_id: str, audit: ConfigurationChangeAudit) -> None:
        """Remove one transient, unpublished candidate and its dedicated evidence.

        Direct publication stages a candidate only long enough to validate it
        and record revision-bound read-only checks.  A failure must not leave a
        recoverable draft behind, so the revision, its evidence and its
        lifecycle audits are deleted in one transaction.  Published snapshots
        are immutable and are never discarded.
        """

        if not isinstance(revision_id, str) or not revision_id.strip():
            raise ValueError("configuration revision ID is required")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    "SELECT * FROM managed_configuration_revisions WHERE revision_id=?",
                    (revision_id,),
                ).fetchone()
                if row is None:
                    self._connection.rollback()
                    return
                if row["status"] in {
                    ManagedConfigurationStatus.ACTIVE.value,
                    ManagedConfigurationStatus.SUPERSEDED.value,
                }:
                    raise ConfigurationVersionConflict(
                        "published configuration revisions are immutable"
                    )
                for table in (
                    "managed_local_setup_checks",
                    "managed_storage_setup_checks",
                    "managed_recognition_strategy_tests",
                    "managed_naming_previews",
                    "managed_classification_previews",
                    "managed_organize_authority_previews",
                    "managed_destination_previews",
                    "managed_destination_prechecks",
                ):
                    self._connection.execute(
                        f"DELETE FROM {table} WHERE revision_id=?", (revision_id,)
                    )
                self._connection.execute(
                    "DELETE FROM configuration_change_audits WHERE object_kind=? AND object_id=?",
                    (ConfigurationObjectKind.SYSTEM_SETTINGS.value, revision_id),
                )
                self._connection.execute(
                    "DELETE FROM managed_configuration_revisions WHERE revision_id=?",
                    (revision_id,),
                )
                normalized_audit = self._normalize_audit(
                    audit,
                    ConfigurationObjectKind.SYSTEM_SETTINGS,
                    revision_id,
                    audit.before,
                    audit.after,
                )
                self._insert_audit(normalized_audit)
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise

    def update_revision(
        self, revision: ManagedConfigurationRevision, expected_version: int
    ) -> ManagedConfigurationRevision:
        self._validate_revision(revision)
        if isinstance(expected_version, bool) or not isinstance(expected_version, int):
            raise ConfigurationVersionConflict(
                "expected configuration revision version must be an integer"
            )
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            row = self._connection.execute(
                "SELECT * FROM managed_configuration_revisions WHERE revision_id=?",
                (revision.revision_id,),
            ).fetchone()
            if row is None:
                raise LookupError(f"configuration revision {revision.revision_id!r} was not found")
            if int(row["version"]) != expected_version:
                raise ConfigurationVersionConflict(
                    f"configuration revision {revision.revision_id!r} was changed by "
                    "another update",
                    revision_id=revision.revision_id,
                    current_version=int(row["version"]),
                    current_digest=row["digest"],
                )
            if row["status"] in {
                ManagedConfigurationStatus.ACTIVE.value,
                ManagedConfigurationStatus.SUPERSEDED.value,
            }:
                raise ConfigurationVersionConflict(
                    "published configuration revisions are immutable"
                )
            updated = self._update_revision_row(revision, expected_version, row)
        return updated

    def update_revision_with_audit(
        self,
        revision: ManagedConfigurationRevision,
        expected_version: int,
        audit: ConfigurationChangeAudit,
    ) -> ManagedConfigurationRevision:
        """Update a Draft and its lifecycle audit in one SQLite transaction."""

        self._validate_revision(revision)
        if isinstance(expected_version, bool) or not isinstance(expected_version, int):
            raise ConfigurationVersionConflict(
                "expected configuration revision version must be an integer"
            )
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    "SELECT * FROM managed_configuration_revisions WHERE revision_id=?",
                    (revision.revision_id,),
                ).fetchone()
                if row is None:
                    raise LookupError(
                        f"configuration revision {revision.revision_id!r} was not found"
                    )
                updated = self._update_revision_row(revision, expected_version, row)
                self._insert_audit(
                    self._normalize_audit(
                        audit,
                        ConfigurationObjectKind.SYSTEM_SETTINGS,
                        revision.revision_id,
                        audit.before,
                        {**audit.after, "revisionSequence": updated.revision_sequence},
                    )
                )
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise
        return updated

    def _update_revision_row(
        self,
        revision: ManagedConfigurationRevision,
        expected_version: int,
        row: sqlite3.Row,
    ) -> ManagedConfigurationRevision:
        if int(row["version"]) != expected_version:
            raise ConfigurationVersionConflict(
                f"configuration revision {revision.revision_id!r} was changed by another update",
                revision_id=revision.revision_id,
                current_version=int(row["version"]),
                current_digest=row["digest"],
            )
        if row["status"] in {
            ManagedConfigurationStatus.ACTIVE.value,
            ManagedConfigurationStatus.SUPERSEDED.value,
        }:
            raise ConfigurationVersionConflict("published configuration revisions are immutable")
        stored_sequence = row["revision_sequence"]
        candidate = (
            revision
            if revision.revision_sequence is not None
            else replace(revision, revision_sequence=int(stored_sequence))
        )
        cursor = self._connection.execute(
            """
            UPDATE managed_configuration_revisions
            SET version=?, status=?, schema_version=?, digest=?, payload=?, validation_errors=?,
                created_at=?, updated_at=?, validated_at=?, activated_at=?,
                base_active_revision_id=?, revision_sequence=?
            WHERE revision_id=? AND version=?
            """,
            (
                *self._revision_values(candidate)[2:],
                candidate.revision_sequence,
                candidate.revision_id,
                expected_version,
            ),
        )
        if cursor.rowcount != 1:
            raise ConfigurationVersionConflict(
                f"configuration revision {revision.revision_id!r} was changed by another update"
            )
        return candidate

    def get_active_revision(self) -> ManagedConfigurationRevision | None:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM managed_configuration_revisions WHERE status=? "
                "ORDER BY version DESC",
                (ManagedConfigurationStatus.ACTIVE.value,),
            ).fetchall()
        row = self._single_active_row(rows)
        return self._read_active_revision(row) if row is not None else None

    def get_active_runtime_source(self) -> PublishedRuntimeSource | None:
        # A single SQLite read sees the revision and the restore locator in the
        # same committed view, even when another process writes to this store.
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT revision.*, (SELECT key_material FROM managed_internal_keys
                                    WHERE key_name=?) AS runtime_locator_evidence
                FROM managed_configuration_revisions AS revision
                WHERE revision.status=? ORDER BY revision.version DESC
                """,
                (DEPLOYMENT_LOCATION_KEY_NAME, ManagedConfigurationStatus.ACTIVE.value),
            ).fetchall()
        row = self._single_active_row(rows)
        if row is None:
            return None
        return PublishedRuntimeSource(
            evidence=tuple(row),
            read_revision=lambda: self._read_active_revision(row),
            read_database_locations=lambda: self._parse_deployment_database_locations(
                row["runtime_locator_evidence"]
            ),
        )

    @staticmethod
    def _single_active_row(rows: list[sqlite3.Row]) -> sqlite3.Row | None:
        if len(rows) > 1:
            raise RuntimeError("managed configuration has more than one Active revision")
        return rows[0] if rows else None

    def _read_active_revision(self, row: sqlite3.Row) -> ManagedConfigurationRevision:
        try:
            return self._revision(row)
        except Exception as error:
            marker = self.last_known_active()
            raise RuntimeSnapshotUnavailable(
                "managed Active configuration is unreadable",
                revision_id=marker.get("revisionId") if marker else None,
                version=marker.get("revisionSequence") if marker else None,
                digest=marker.get("digest") if marker else None,
                reason="active_unreadable",
            ) from error

    def has_managed_activation(self) -> bool:
        """Return whether this store has ever published managed authority."""
        with self._lock:
            row = self._connection.execute(
                "SELECT 1 FROM managed_configuration_authority WHERE singleton=1"
            ).fetchone()
        return row is not None

    def last_known_active(self) -> dict[str, object] | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT last_active_revision_id, last_active_version, last_active_digest, "
                "updated_at FROM managed_configuration_authority WHERE singleton=1"
            ).fetchone()
        if row is None:
            return None
        return {
            "revisionId": row["last_active_revision_id"],
            "version": int(row["last_active_version"]),
            "revisionSequence": int(row["last_active_version"]),
            "digest": row["last_active_digest"],
            "updatedAt": row["updated_at"],
        }

    def internal_key(self, name: str) -> bytes | None:
        """Return one persisted deployment-internal key, or ``None`` if absent."""

        with self._lock:
            row = self._connection.execute(
                "SELECT key_material FROM managed_internal_keys WHERE key_name=?", (name,)
            ).fetchone()
        if row is None:
            return None
        return bytes(row["key_material"])

    def deployment_database_locations(self) -> tuple[str, ...]:
        """Return the ordered locator history of this deployment store.

        The last value is the current deployment locator.  An empty tuple means
        this store has never been explicitly relocated by an offline restore and
        every managed document must match the bootstrap path exactly.
        """

        return self._parse_deployment_database_locations(
            self.internal_key(DEPLOYMENT_LOCATION_KEY_NAME)
        )

    @staticmethod
    def _parse_deployment_database_locations(raw: bytes | None) -> tuple[str, ...]:
        if raw is None:
            return ()
        try:
            values = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as error:
            raise ValueError("deployment database locations are unreadable") from error
        if not isinstance(values, list):
            raise ValueError("deployment database locations must be an array")
        locations: list[str] = []
        for value in values:
            if not isinstance(value, str) or not value.strip() or "\x00" in value:
                raise ValueError("deployment database location is invalid")
            if value not in locations:
                locations.append(value)
        return tuple(locations)

    def published_database_locations(self) -> tuple[str, ...]:
        """Return the distinct locators recorded by already published snapshots.

        This is restore-time seeding only: a store created before the locator
        record existed still has intact published revisions carrying the path
        they were published under, so the first explicit restore can accept
        those historical pins without rewriting their payload or digest.
        """

        with self._lock:
            rows = self._connection.execute(
                "SELECT payload FROM managed_configuration_revisions WHERE status IN (?, ?)",
                (
                    ManagedConfigurationStatus.ACTIVE.value,
                    ManagedConfigurationStatus.SUPERSEDED.value,
                ),
            ).fetchall()
        locations: list[str] = []
        for row in rows:
            try:
                document = json.loads(row["payload"])
            except (TypeError, ValueError) as error:
                raise ValueError("published configuration payload is unreadable") from error
            if not isinstance(document, dict):
                continue
            persistence = document.get("persistence")
            if not isinstance(persistence, dict):
                continue
            value = persistence.get("databasePath")
            if isinstance(value, str) and value.strip() and "\x00" not in value:
                if value not in locations:
                    locations.append(value)
        return tuple(locations)

    def record_deployment_location(self, database_path: str) -> tuple[str, ...]:
        """Record one explicit offline restore destination as current.

        The already recorded history and every locator carried by a published
        snapshot are preserved in order, then the destination becomes the last
        (current) locator.  A destination the deployment occupied before moves
        to that last position instead of keeping its historical index, because
        the same explicit restore re-published the store under it.  Only this
        internal metadata row changes; revision payloads, IDs, digests,
        authorities, Tasks and Task pins stay untouched.
        """

        if (
            not isinstance(database_path, str)
            or not database_path.strip()
            or "\x00" in database_path
        ):
            raise ValueError("restore destination locator is invalid")
        with self._lock, self._connection:
            locations: list[str] = []
            for value in (
                *self.deployment_database_locations(),
                *self.published_database_locations(),
            ):
                if value not in locations:
                    locations.append(value)
            if database_path in locations:
                locations.remove(database_path)
            locations.append(database_path)
            payload = json.dumps(locations, ensure_ascii=False, separators=(",", ":")).encode(
                "utf-8"
            )
            self._connection.execute(
                "INSERT INTO managed_internal_keys (key_name, key_material, created_at) "
                "VALUES (?, ?, ?) ON CONFLICT(key_name) DO UPDATE SET "
                "key_material=excluded.key_material",
                (
                    DEPLOYMENT_LOCATION_KEY_NAME,
                    payload,
                    datetime.now(UTC).isoformat(),
                ),
            )
        return tuple(locations)

    def publish_revision_with_audit(
        self,
        revision: ManagedConfigurationRevision,
        audit: ConfigurationChangeAudit,
        evidence: tuple[object, ...] = (),
        *,
        token_publication: tuple[str, bool] | None = None,
        on_rollback: Callable[[], None] | None = None,
    ) -> ManagedConfigurationRevision:
        """Publish one complete Active snapshot in a single transaction.

        The revision, its bound read-only evidence, the superseded predecessor,
        the activation audit and the authority marker are written together.
        The rollback callback reports a SQLite failure rolled back before a
        commit attempt. A failure during or after commit does not report it.
        """

        self._validate_revision(revision)
        if revision.status is not ManagedConfigurationStatus.ACTIVE:
            raise ValueError("only a completed Active candidate can be published")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                active_rows = self._connection.execute(
                    "SELECT * FROM managed_configuration_revisions WHERE status=? "
                    "ORDER BY version DESC",
                    (ManagedConfigurationStatus.ACTIVE.value,),
                ).fetchall()
                if len(active_rows) > 1:
                    raise RuntimeError("managed configuration has more than one Active revision")
                current_active = active_rows[0] if active_rows else None
                current_id = current_active["revision_id"] if current_active else None
                if revision.base_active_revision_id != current_id:
                    raise ConfigurationActivationConflict(
                        "configuration candidate was based on a different Active revision; "
                        "refresh and apply again",
                        revision_id=revision.revision_id,
                        current_revision_id=current_id,
                        current_version=int(current_active["version"]) if current_active else None,
                        current_digest=current_active["digest"] if current_active else None,
                    )
                if self.get_revision(revision.revision_id) is not None:
                    raise ConfigurationVersionConflict(
                        "configuration revision already exists; apply again from current Active",
                        revision_id=revision.revision_id,
                    )
                self._require_token_publication(audit.actor, token_publication)
                created = self._insert_revision(revision)
                for item in evidence:
                    self._insert_published_evidence(item)
                if current_active is not None:
                    self._connection.execute(
                        "UPDATE managed_configuration_revisions SET status=?, updated_at=? "
                        "WHERE revision_id=? AND status=?",
                        (
                            ManagedConfigurationStatus.SUPERSEDED.value,
                            audit.occurred_at.isoformat(),
                            current_active["revision_id"],
                            ManagedConfigurationStatus.ACTIVE.value,
                        ),
                    )
                normalized_audit = self._normalize_audit(
                    audit,
                    ConfigurationObjectKind.SYSTEM_SETTINGS,
                    created.revision_id,
                    audit.before,
                    {
                        **audit.after,
                        "revisionId": created.revision_id,
                        "revisionSequence": created.revision_sequence,
                        "status": ManagedConfigurationStatus.ACTIVE.value,
                    },
                )
                self._insert_audit(normalized_audit)
                self._connection.execute(
                    """
                    INSERT INTO managed_configuration_authority
                    (singleton, last_active_revision_id, last_active_version,
                     last_active_digest, updated_at)
                    VALUES (1, ?, ?, ?, ?)
                    ON CONFLICT(singleton) DO UPDATE SET
                        last_active_revision_id=excluded.last_active_revision_id,
                        last_active_version=excluded.last_active_version,
                        last_active_digest=excluded.last_active_digest,
                        updated_at=excluded.updated_at
                    """,
                    (
                        created.revision_id,
                        int(created.revision_sequence or created.version),
                        created.digest,
                        audit.occurred_at.isoformat(),
                    ),
                )
            except Exception as error:
                self._connection.rollback()
                if on_rollback is not None and isinstance(error, sqlite3.Error):
                    on_rollback()
                raise
            # A commit error is not evidence that publication did not commit.
            try:
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise
        return self._revision(
            self._connection.execute(
                "SELECT * FROM managed_configuration_revisions WHERE revision_id=?",
                (revision.revision_id,),
            ).fetchone()
        )

    def _insert_published_evidence(self, evidence: object) -> None:
        """Insert one already-computed read-only evidence row in this transaction."""

        if isinstance(evidence, LocalSetupCheckEvidence):
            self._insert_local_setup_check(evidence)
        elif isinstance(evidence, StorageSetupCheckEvidence):
            self._insert_storage_setup_check(evidence)
        elif isinstance(evidence, RecognitionStrategyTestEvidence):
            self._insert_recognition_strategy_test(evidence)
        elif isinstance(evidence, DestinationPrecheckEvidence):
            self._insert_destination_precheck(evidence)
        else:
            raise ValueError("published evidence has an unsupported type")

    def _insert_local_setup_check(self, evidence: LocalSetupCheckEvidence) -> None:
        payload = evidence.document()
        self._connection.execute(
            """
            INSERT INTO managed_local_setup_checks
            (revision_id, revision_version, revision_digest, status, checked_at, actor,
             storage_ids, resource_library_id, media_library_id, operations, duration_ms,
             source_path, destination_path, failure_category, message, next_action)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                evidence.revision_id,
                evidence.revision_version,
                evidence.revision_digest,
                evidence.status.value,
                evidence.checked_at.isoformat(),
                evidence.actor,
                self._json(payload["storageIds"]),
                evidence.resource_library_id,
                evidence.media_library_id,
                self._json(payload["operations"]),
                evidence.duration_ms,
                evidence.source_path,
                evidence.destination_path,
                evidence.failure_category,
                evidence.message,
                evidence.next_action,
            ),
        )

    def _insert_storage_setup_check(self, evidence: StorageSetupCheckEvidence) -> None:
        payload = evidence.document()
        self._connection.execute(
            """
            INSERT INTO managed_storage_setup_checks
            (revision_id, storage_id, revision_version, revision_digest, status,
             checked_at, actor, storage_type, read_only, capabilities_json,
             operations_json, attempted_operations_json, secret_readiness_json, duration_ms,
             failure_category, message, next_action)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                evidence.revision_id,
                evidence.storage_id,
                evidence.revision_version,
                evidence.revision_digest,
                evidence.status.value,
                evidence.checked_at.isoformat(),
                evidence.actor,
                evidence.storage_type,
                int(evidence.read_only),
                self._json(payload["capabilities"]),
                self._json(payload["operations"]),
                self._json(payload["attemptedOperations"]),
                self._json(payload["secretReadiness"]),
                evidence.duration_ms,
                evidence.failure_category,
                evidence.message,
                evidence.next_action,
            ),
        )

    def _insert_recognition_strategy_test(self, evidence: RecognitionStrategyTestEvidence) -> None:
        self._connection.execute(
            """
            INSERT INTO managed_recognition_strategy_tests
            (revision_id, revision_version, revision_digest, status, tested_at, actor,
             resource_library_id, synthetic_path, result_json, failure_category, message,
             next_action)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                evidence.revision_id,
                evidence.revision_version,
                evidence.revision_digest,
                evidence.status.value,
                evidence.tested_at.isoformat(),
                evidence.actor,
                evidence.resource_library_id,
                evidence.synthetic_path,
                self._json(evidence.result) if evidence.result is not None else None,
                evidence.failure_category,
                evidence.message,
                evidence.next_action,
            ),
        )

    def _insert_destination_precheck(self, evidence: DestinationPrecheckEvidence) -> None:
        self._connection.execute(
            """
            INSERT INTO managed_destination_prechecks
            (revision_id, revision_version, revision_digest, status, prechecked_at, actor,
             recognition_type, input_json, result_json, failure_category, message, next_action)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                evidence.revision_id,
                evidence.revision_version,
                evidence.revision_digest,
                evidence.status.value,
                evidence.prechecked_at.isoformat(),
                evidence.actor,
                evidence.recognition_type,
                self._json(evidence.input),
                self._json(evidence.result) if evidence.result is not None else None,
                evidence.failure_category,
                evidence.message,
                evidence.next_action,
            ),
        )

    def _require_token_publication(
        self, actor: str, token_publication: tuple[str, bool] | None
    ) -> None:
        if token_publication is None:
            return
        account_id, grants_schedule = token_publication
        permissions = (ApiPermission.MANAGE_CONFIGURATION, ApiPermission.ACTIVATE_CONFIGURATION)
        if grants_schedule:
            permissions += (ApiPermission.GRANT_UNATTENDED_EXECUTION,)
        try:
            require_live_api_token(self._connection, actor, *permissions, account_id=account_id)
        except ApiTokenAdmissionError as error:
            code = (
                "automation_execution_permission_required"
                if error.permission is ApiPermission.GRANT_UNATTENDED_EXECUTION
                else error.code
            )
            raise AutomationDefinitionSaveError(
                code,
                str(error),
                status=error.status,
                stage="authority",
                durable_state="active_preserved",
                side_effects="none",
                next_action="check current credentials and review the candidate before publishing",
            ) from error

    def activate_revision(
        self,
        revision_id: str,
        expected_version: int,
        audit: ConfigurationChangeAudit,
        *,
        token_publication: tuple[str, bool] | None = None,
    ) -> ManagedConfigurationRevision:
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    "SELECT * FROM managed_configuration_revisions WHERE revision_id=?",
                    (revision_id,),
                ).fetchone()
                if row is None:
                    raise LookupError(f"configuration revision {revision_id!r} was not found")
                active_rows = self._connection.execute(
                    "SELECT * FROM managed_configuration_revisions WHERE status=? "
                    "ORDER BY version DESC",
                    (ManagedConfigurationStatus.ACTIVE.value,),
                ).fetchall()
                if len(active_rows) > 1:
                    raise RuntimeError("managed configuration has more than one Active revision")
                current_active = active_rows[0] if active_rows else None
                if int(row["version"]) != expected_version:
                    raise ConfigurationActivationConflict(
                        "configuration revision is stale; refresh the Draft before activation",
                        revision_id=revision_id,
                        current_revision_id=current_active["revision_id"]
                        if current_active
                        else None,
                        current_version=int(current_active["version"]) if current_active else None,
                        current_digest=current_active["digest"] if current_active else None,
                    )
                if row["status"] != ManagedConfigurationStatus.VALIDATED.value:
                    raise ConfigurationActivationConflict(
                        "only a freshly Validated configuration revision can be activated",
                        revision_id=revision_id,
                        current_revision_id=current_active["revision_id"]
                        if current_active
                        else None,
                        current_version=int(current_active["version"]) if current_active else None,
                        current_digest=current_active["digest"] if current_active else None,
                    )
                current_active_usable = bool(
                    current_active is None or self._row_integrity_valid(current_active)
                )
                current_active_id = (
                    current_active["revision_id"]
                    if current_active and current_active_usable
                    else None
                )
                if row["base_active_revision_id"] != current_active_id:
                    raise ConfigurationActivationConflict(
                        "configuration Draft was based on a different Active revision; "
                        "refresh and validate it again",
                        revision_id=revision_id,
                        current_revision_id=current_active["revision_id"]
                        if current_active
                        else None,
                        current_version=int(current_active["version"]) if current_active else None,
                        current_digest=current_active["digest"] if current_active else None,
                    )
                if current_active and current_active["revision_id"] == revision_id:
                    raise ConfigurationActivationConflict(
                        "configuration revision is already Active", revision_id=revision_id
                    )
                self._require_token_publication(audit.actor, token_publication)
                if current_active:
                    self._connection.execute(
                        "UPDATE managed_configuration_revisions SET status=?, updated_at=? "
                        "WHERE revision_id=? AND status=?",
                        (
                            ManagedConfigurationStatus.SUPERSEDED.value,
                            audit.occurred_at.isoformat(),
                            current_active["revision_id"],
                            ManagedConfigurationStatus.ACTIVE.value,
                        ),
                    )
                self._connection.execute(
                    "UPDATE managed_configuration_revisions "
                    "SET status=?, updated_at=?, activated_at=? "
                    "WHERE revision_id=? AND version=?",
                    (
                        ManagedConfigurationStatus.ACTIVE.value,
                        audit.occurred_at.isoformat(),
                        audit.occurred_at.isoformat(),
                        revision_id,
                        expected_version,
                    ),
                )
                normalized_audit = self._normalize_audit(
                    audit,
                    ConfigurationObjectKind.SYSTEM_SETTINGS,
                    revision_id,
                    audit.before,
                    {
                        **audit.after,
                        "revisionId": revision_id,
                        "status": ManagedConfigurationStatus.ACTIVE.value,
                    },
                )
                self._insert_audit(normalized_audit)
                self._connection.execute(
                    """
                    INSERT INTO managed_configuration_authority
                    (singleton, last_active_revision_id, last_active_version,
                     last_active_digest, updated_at)
                    VALUES (1, ?, ?, ?, ?)
                    ON CONFLICT(singleton) DO UPDATE SET
                        last_active_revision_id=excluded.last_active_revision_id,
                        last_active_version=excluded.last_active_version,
                        last_active_digest=excluded.last_active_digest,
                        updated_at=excluded.updated_at
                    """,
                    (
                        revision_id,
                        int(row["revision_sequence"]),
                        row["digest"],
                        audit.occurred_at.isoformat(),
                    ),
                )
                activated = self._connection.execute(
                    "SELECT * FROM managed_configuration_revisions WHERE revision_id=?",
                    (revision_id,),
                ).fetchone()
                if activated is None:
                    raise RuntimeError("activated configuration revision disappeared")
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise
        return self._revision(activated)

    def list_revision_audits(
        self, revision_id: str, *, limit: int = 50
    ) -> tuple[ConfigurationChangeAudit, ...]:
        return self.list_audits(ConfigurationObjectKind.SYSTEM_SETTINGS, revision_id, limit=limit)

    def get_configuration_audit(self, audit_id: str) -> ConfigurationChangeAudit | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM configuration_change_audits WHERE audit_id=?", (audit_id,)
            ).fetchone()
        return self._audit(row) if row is not None else None

    def record_configuration_audit(self, audit: ConfigurationChangeAudit) -> None:
        normalized = self._normalize_audit(
            audit,
            ConfigurationObjectKind.SYSTEM_SETTINGS,
            audit.object_id,
            audit.before,
            audit.after,
        )
        with self._lock, self._connection:
            self._insert_audit(normalized)

    def save_local_setup_check(self, evidence: LocalSetupCheckEvidence) -> LocalSetupCheckEvidence:
        if not isinstance(evidence, LocalSetupCheckEvidence):
            raise ValueError("setup check evidence is required")
        payload = evidence.document()
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_local_setup_checks
                (revision_id, revision_version, revision_digest, status, checked_at, actor,
                 storage_ids, resource_library_id, media_library_id, operations, duration_ms,
                 source_path, destination_path, failure_category, message, next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    checked_at=excluded.checked_at,
                    actor=excluded.actor,
                    storage_ids=excluded.storage_ids,
                    resource_library_id=excluded.resource_library_id,
                    media_library_id=excluded.media_library_id,
                    operations=excluded.operations,
                    source_path=excluded.source_path,
                    destination_path=excluded.destination_path,
                    duration_ms=excluded.duration_ms,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.checked_at.isoformat(),
                    evidence.actor,
                    self._json(payload["storageIds"]),
                    evidence.resource_library_id,
                    evidence.media_library_id,
                    self._json(payload["operations"]),
                    evidence.duration_ms,
                    evidence.source_path,
                    evidence.destination_path,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def get_local_setup_check(self, revision_id: str) -> LocalSetupCheckEvidence | None:
        self._object_id(revision_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_local_setup_checks WHERE revision_id=?",
                (revision_id,),
            ).fetchone()
        if row is None:
            return None
        return LocalSetupCheckEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationSetupCheckStatus(row["status"]),
            datetime.fromisoformat(row["checked_at"]),
            row["actor"],
            tuple(json.loads(row["storage_ids"])),
            row["resource_library_id"],
            row["media_library_id"],
            row["source_path"],
            row["destination_path"],
            tuple(json.loads(row["operations"])),
            int(row["duration_ms"]),
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def save_storage_setup_check(
        self, evidence: StorageSetupCheckEvidence
    ) -> StorageSetupCheckEvidence:
        if not isinstance(evidence, StorageSetupCheckEvidence):
            raise ValueError("Storage check evidence is required")
        payload = evidence.document()
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_storage_setup_checks
                (revision_id, storage_id, revision_version, revision_digest, status,
                 checked_at, actor, storage_type, read_only, capabilities_json,
                 operations_json, attempted_operations_json, secret_readiness_json, duration_ms,
                 failure_category,
                 message, next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id, storage_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    checked_at=excluded.checked_at,
                    actor=excluded.actor,
                    storage_type=excluded.storage_type,
                    read_only=excluded.read_only,
                    capabilities_json=excluded.capabilities_json,
                    operations_json=excluded.operations_json,
                    attempted_operations_json=excluded.attempted_operations_json,
                    secret_readiness_json=excluded.secret_readiness_json,
                    duration_ms=excluded.duration_ms,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.storage_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.checked_at.isoformat(),
                    evidence.actor,
                    evidence.storage_type,
                    int(evidence.read_only),
                    self._json(payload["capabilities"]),
                    self._json(payload["operations"]),
                    self._json(payload["attemptedOperations"]),
                    self._json(payload["secretReadiness"]),
                    evidence.duration_ms,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def get_storage_setup_check(
        self, revision_id: str, storage_id: str
    ) -> StorageSetupCheckEvidence | None:
        self._object_id(revision_id)
        self._object_id(storage_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_storage_setup_checks WHERE revision_id=? AND storage_id=?",
                (revision_id, storage_id),
            ).fetchone()
        return None if row is None else self._storage_setup_check(row)

    def list_storage_setup_checks(
        self, revision_id: str, *, limit: int = 64
    ) -> tuple[StorageSetupCheckEvidence, ...]:
        self._object_id(revision_id)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 128:
            raise ValueError("Storage check evidence limit must be between 1 and 128")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM managed_storage_setup_checks "
                "WHERE revision_id=? ORDER BY storage_id LIMIT ?",
                (revision_id, limit),
            ).fetchall()
        return tuple(self._storage_setup_check(row) for row in rows)

    @staticmethod
    def _storage_setup_check(row: sqlite3.Row) -> StorageSetupCheckEvidence:
        return StorageSetupCheckEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationStorageCheckStatus(row["status"]),
            datetime.fromisoformat(row["checked_at"]),
            row["actor"],
            row["storage_id"],
            row["storage_type"],
            bool(row["read_only"]),
            dict(json.loads(row["capabilities_json"])),
            tuple(json.loads(row["operations_json"])),
            tuple(json.loads(row["attempted_operations_json"])),
            tuple(dict(value) for value in json.loads(row["secret_readiness_json"])),
            int(row["duration_ms"]),
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def save_recognition_strategy_test(
        self, evidence: RecognitionStrategyTestEvidence
    ) -> RecognitionStrategyTestEvidence:
        if not isinstance(evidence, RecognitionStrategyTestEvidence):
            raise ValueError("recognition strategy test evidence is required")
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_recognition_strategy_tests
                (revision_id, revision_version, revision_digest, status, tested_at, actor,
                 resource_library_id, synthetic_path, result_json, failure_category, message,
                 next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    tested_at=excluded.tested_at,
                    actor=excluded.actor,
                    resource_library_id=excluded.resource_library_id,
                    synthetic_path=excluded.synthetic_path,
                    result_json=excluded.result_json,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.tested_at.isoformat(),
                    evidence.actor,
                    evidence.resource_library_id,
                    evidence.synthetic_path,
                    self._json(evidence.result) if evidence.result is not None else None,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def replace_recognition_strategy_test(
        self,
        evidence: RecognitionStrategyTestEvidence,
        *,
        expected_revision_version: int,
        expected_revision_digest: str,
        expected_tested_at: datetime,
    ) -> RecognitionStrategyTestEvidence:
        if not isinstance(evidence, RecognitionStrategyTestEvidence):
            raise ValueError("recognition strategy test evidence is required")
        if (
            isinstance(expected_revision_version, bool)
            or not isinstance(expected_revision_version, int)
            or expected_revision_version < 1
        ):
            raise ValueError("expected strategy evidence revision version must be positive")
        if not isinstance(expected_revision_digest, str) or not expected_revision_digest:
            raise ValueError("expected strategy evidence revision digest is required")
        if not isinstance(expected_tested_at, datetime) or expected_tested_at.tzinfo is None:
            raise ValueError("expected strategy evidence time must include a timezone")
        if (
            evidence.revision_version != expected_revision_version
            or evidence.revision_digest != expected_revision_digest
        ):
            raise ValueError("replacement evidence must retain the expected revision identity")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                revision = self._connection.execute(
                    """
                    SELECT version, digest, status
                    FROM managed_configuration_revisions
                    WHERE revision_id=?
                    """,
                    (evidence.revision_id,),
                ).fetchone()
                if (
                    revision is None
                    or int(revision["version"]) != expected_revision_version
                    or revision["digest"] != expected_revision_digest
                    or revision["status"] != ManagedConfigurationStatus.VALIDATED.value
                ):
                    raise ConfigurationVersionConflict(
                        "configuration revision changed while confirming a candidate",
                        revision_id=evidence.revision_id,
                        current_version=(
                            int(revision["version"]) if revision is not None else None
                        ),
                        current_digest=revision["digest"] if revision is not None else None,
                        durable_state="current_draft_and_strategy_evidence_preserved",
                        next_action=(
                            "reload the revision, review the current Draft and Strategy Test "
                            "evidence, then validate and explicitly rerun the live test"
                        ),
                    )
                cursor = self._connection.execute(
                    """
                    UPDATE managed_recognition_strategy_tests
                    SET revision_version=?, revision_digest=?, status=?, tested_at=?, actor=?,
                        resource_library_id=?, synthetic_path=?, result_json=?, failure_category=?,
                        message=?, next_action=?
                    WHERE revision_id=? AND revision_version=? AND revision_digest=? AND tested_at=?
                    """,
                    (
                        evidence.revision_version,
                        evidence.revision_digest,
                        evidence.status.value,
                        evidence.tested_at.isoformat(),
                        evidence.actor,
                        evidence.resource_library_id,
                        evidence.synthetic_path,
                        self._json(evidence.result) if evidence.result is not None else None,
                        evidence.failure_category,
                        evidence.message,
                        evidence.next_action,
                        evidence.revision_id,
                        expected_revision_version,
                        expected_revision_digest,
                        expected_tested_at.isoformat(),
                    ),
                )
                if cursor.rowcount != 1:
                    raise ConfigurationVersionConflict(
                        "Strategy Test evidence changed; reload before confirming a candidate",
                        revision_id=evidence.revision_id,
                        current_version=evidence.revision_version,
                        current_digest=evidence.revision_digest,
                        durable_state="current_strategy_evidence_preserved",
                        next_action=(
                            "reload the revision, review the current Strategy Test outcome, and "
                            "explicitly rerun the live test if another candidate must be considered"
                        ),
                    )
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise
        return evidence

    def get_recognition_strategy_test(
        self, revision_id: str
    ) -> RecognitionStrategyTestEvidence | None:
        self._object_id(revision_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_recognition_strategy_tests WHERE revision_id=?",
                (revision_id,),
            ).fetchone()
        if row is None:
            return None
        return RecognitionStrategyTestEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationStrategyTestStatus(row["status"]),
            datetime.fromisoformat(row["tested_at"]),
            row["actor"],
            row["resource_library_id"],
            row["synthetic_path"],
            json.loads(row["result_json"]) if row["result_json"] is not None else None,
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def save_naming_preview(self, evidence: NamingPreviewEvidence) -> NamingPreviewEvidence:
        if not isinstance(evidence, NamingPreviewEvidence):
            raise ValueError("naming preview evidence is required")
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_naming_previews
                (revision_id, revision_version, revision_digest, status, previewed_at, actor,
                 policy_id, input_json, result_json, failure_category, message, next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    previewed_at=excluded.previewed_at,
                    actor=excluded.actor,
                    policy_id=excluded.policy_id,
                    input_json=excluded.input_json,
                    result_json=excluded.result_json,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.previewed_at.isoformat(),
                    evidence.actor,
                    evidence.policy_id,
                    self._json(evidence.input),
                    self._json(evidence.result) if evidence.result is not None else None,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def get_naming_preview(self, revision_id: str) -> NamingPreviewEvidence | None:
        self._object_id(revision_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_naming_previews WHERE revision_id=?", (revision_id,)
            ).fetchone()
        if row is None:
            return None
        return NamingPreviewEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationNamingPreviewStatus(row["status"]),
            datetime.fromisoformat(row["previewed_at"]),
            row["actor"],
            row["policy_id"],
            json.loads(row["input_json"]),
            json.loads(row["result_json"]) if row["result_json"] is not None else None,
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def save_classification_preview(
        self, evidence: ClassificationPreviewEvidence
    ) -> ClassificationPreviewEvidence:
        if not isinstance(evidence, ClassificationPreviewEvidence):
            raise ValueError("classification preview evidence is required")
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_classification_previews
                (revision_id, revision_version, revision_digest, status, previewed_at, actor,
                 policy_id, input_json, result_json, failure_category, message, next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    previewed_at=excluded.previewed_at,
                    actor=excluded.actor,
                    policy_id=excluded.policy_id,
                    input_json=excluded.input_json,
                    result_json=excluded.result_json,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.previewed_at.isoformat(),
                    evidence.actor,
                    evidence.policy_id,
                    self._json(evidence.input),
                    self._json(evidence.result) if evidence.result is not None else None,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def get_classification_preview(self, revision_id: str) -> ClassificationPreviewEvidence | None:
        self._object_id(revision_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_classification_previews WHERE revision_id=?",
                (revision_id,),
            ).fetchone()
        if row is None:
            return None
        return ClassificationPreviewEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationClassificationPreviewStatus(row["status"]),
            datetime.fromisoformat(row["previewed_at"]),
            row["actor"],
            row["policy_id"],
            json.loads(row["input_json"]),
            json.loads(row["result_json"]) if row["result_json"] is not None else None,
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def save_organize_authority(
        self, evidence: OrganizeAuthorityEvidence
    ) -> OrganizeAuthorityEvidence:
        if not isinstance(evidence, OrganizeAuthorityEvidence):
            raise ValueError("organize authority evidence is required")
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_organize_authority_previews
                (revision_id, revision_version, revision_digest, status, explained_at, actor,
                 recognition_type, result_json, failure_category, message, next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    explained_at=excluded.explained_at,
                    actor=excluded.actor,
                    recognition_type=excluded.recognition_type,
                    result_json=excluded.result_json,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.explained_at.isoformat(),
                    evidence.actor,
                    evidence.recognition_type,
                    self._json(evidence.result) if evidence.result is not None else None,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def get_organize_authority(self, revision_id: str) -> OrganizeAuthorityEvidence | None:
        self._object_id(revision_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_organize_authority_previews WHERE revision_id=?",
                (revision_id,),
            ).fetchone()
        if row is None:
            return None
        return OrganizeAuthorityEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationOrganizeAuthorityStatus(row["status"]),
            datetime.fromisoformat(row["explained_at"]),
            row["actor"],
            row["recognition_type"],
            json.loads(row["result_json"]) if row["result_json"] is not None else None,
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def save_destination_preview(
        self, evidence: DestinationPreviewEvidence
    ) -> DestinationPreviewEvidence:
        if not isinstance(evidence, DestinationPreviewEvidence):
            raise ValueError("destination preview evidence is required")
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_destination_previews
                (revision_id, revision_version, revision_digest, status, previewed_at, actor,
                 recognition_type, input_json, result_json, failure_category, message, next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    previewed_at=excluded.previewed_at,
                    actor=excluded.actor,
                    recognition_type=excluded.recognition_type,
                    input_json=excluded.input_json,
                    result_json=excluded.result_json,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.previewed_at.isoformat(),
                    evidence.actor,
                    evidence.recognition_type,
                    self._json(evidence.input),
                    self._json(evidence.result) if evidence.result is not None else None,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def get_destination_preview(self, revision_id: str) -> DestinationPreviewEvidence | None:
        self._object_id(revision_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_destination_previews WHERE revision_id=?",
                (revision_id,),
            ).fetchone()
        if row is None:
            return None
        return DestinationPreviewEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationDestinationPreviewStatus(row["status"]),
            datetime.fromisoformat(row["previewed_at"]),
            row["actor"],
            row["recognition_type"],
            json.loads(row["input_json"]),
            json.loads(row["result_json"]) if row["result_json"] is not None else None,
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def save_destination_precheck(
        self, evidence: DestinationPrecheckEvidence
    ) -> DestinationPrecheckEvidence:
        if not isinstance(evidence, DestinationPrecheckEvidence):
            raise ValueError("destination precheck evidence is required")
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO managed_destination_prechecks
                (revision_id, revision_version, revision_digest, status, prechecked_at, actor,
                 recognition_type, input_json, result_json, failure_category, message, next_action)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(revision_id) DO UPDATE SET
                    revision_version=excluded.revision_version,
                    revision_digest=excluded.revision_digest,
                    status=excluded.status,
                    prechecked_at=excluded.prechecked_at,
                    actor=excluded.actor,
                    recognition_type=excluded.recognition_type,
                    input_json=excluded.input_json,
                    result_json=excluded.result_json,
                    failure_category=excluded.failure_category,
                    message=excluded.message,
                    next_action=excluded.next_action
                """,
                (
                    evidence.revision_id,
                    evidence.revision_version,
                    evidence.revision_digest,
                    evidence.status.value,
                    evidence.prechecked_at.isoformat(),
                    evidence.actor,
                    evidence.recognition_type,
                    self._json(evidence.input),
                    self._json(evidence.result) if evidence.result is not None else None,
                    evidence.failure_category,
                    evidence.message,
                    evidence.next_action,
                ),
            )
        return evidence

    def get_destination_precheck(self, revision_id: str) -> DestinationPrecheckEvidence | None:
        self._object_id(revision_id)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM managed_destination_prechecks WHERE revision_id=?",
                (revision_id,),
            ).fetchone()
        if row is None:
            return None
        return DestinationPrecheckEvidence(
            row["revision_id"],
            int(row["revision_version"]),
            row["revision_digest"],
            ConfigurationDestinationPrecheckStatus(row["status"]),
            datetime.fromisoformat(row["prechecked_at"]),
            row["actor"],
            row["recognition_type"],
            json.loads(row["input_json"]),
            json.loads(row["result_json"]) if row["result_json"] is not None else None,
            row["failure_category"],
            row["message"],
            row["next_action"],
        )

    def _get_row(self, storage_id: str) -> sqlite3.Row | None:
        self._object_id(storage_id)
        with self._lock:
            return self._connection.execute(
                """
                SELECT * FROM configuration_objects
                WHERE object_kind=? AND object_id=?
                """,
                (ConfigurationObjectKind.STORAGE.value, storage_id),
            ).fetchone()

    @staticmethod
    def _storage(row: sqlite3.Row) -> ManagedStorageConfiguration:
        document = json.loads(row["payload"])
        options = document.get("options", {})
        return ManagedStorageConfiguration(
            document["storageId"],
            StorageConfigurationType(document["type"]),
            document["name"],
            document["rootPath"],
            document["readOnly"],
            document["enabled"],
            options,
            int(row["version"]),
        )

    @staticmethod
    def _audit(row: sqlite3.Row) -> ConfigurationChangeAudit:
        sequence = row["sequence"] if "sequence" in row.keys() else None
        return ConfigurationChangeAudit(
            row["audit_id"],
            ConfigurationObjectKind(row["object_kind"]),
            row["object_id"],
            row["action"],
            json.loads(row["before_json"]),
            json.loads(row["after_json"]),
            datetime.fromisoformat(row["occurred_at"]),
            row["actor"],
            int(sequence) if sequence is not None else None,
        )

    def _reference_count(
        self,
        kind: ConfigurationObjectKind,
        object_id: str,
    ) -> int:
        row = self._connection.execute(
            """
            SELECT COUNT(*) AS value_count FROM configuration_references
            WHERE target_kind=? AND target_id=?
            """,
            (kind.value, object_id),
        ).fetchone()
        return int(row["value_count"])

    def _insert_audit(self, audit: ConfigurationChangeAudit) -> None:
        self._connection.execute(
            """
            INSERT INTO configuration_change_audits
            (audit_id, object_kind, object_id, action, before_json, after_json,
             occurred_at, actor)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                audit.audit_id,
                audit.object_kind.value,
                audit.object_id,
                audit.action,
                self._json(audit.safe_before()),
                self._json(audit.safe_after()),
                audit.occurred_at.isoformat(),
                audit.actor,
            ),
        )

    def list_recent_command_audits(
        self,
        actions: tuple[str, ...],
        *,
        limit: int = 50,
    ) -> tuple[ConfigurationChangeAudit, ...]:
        """The newest lifecycle-command audits across all revisions, bounded.

        Lifecycle-command reconciliation (for example, resolving whether an
        Automation definition copy was actually published after its HTTP
        response was lost) reads durable change evidence directly instead of
        guessing from today's Active document.  The result is newest-first and
        bounded, and every row passes through the same redaction the per-object
        audit path uses.
        """

        if (
            not actions
            or any(not isinstance(action, str) or not action.strip() for action in actions)
            or len(actions) > 16
        ):
            raise ValueError("recent command audit actions must be bounded non-empty strings")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("recent command audit limit must be between 1 and 500")
        placeholders = ", ".join("?" for _ in actions)
        with self._lock:
            rows = self._connection.execute(
                f"""
                SELECT * FROM configuration_change_audits
                WHERE action IN ({placeholders})
                ORDER BY occurred_at DESC, sequence DESC LIMIT ?
                """,
                (*actions, limit),
            ).fetchall()
        return tuple(self._audit(row) for row in rows)

    def list_command_audits_before(
        self,
        actions: tuple[str, ...],
        *,
        before_sequence: int,
        limit: int = 50,
    ) -> tuple[ConfigurationChangeAudit, ...]:
        """Newest-first lifecycle-command audits strictly older than a sequence.

        A bounded recent scan cannot prove that an *older* audited command
        never happened: absence from the newest N rows is not evidence of
        non-publication. Reconciliation reads therefore use this targeted,
        sequenced scan to look past recent activity for one specific durable
        intent without increasing the global scan bound.

        The ordering is the ledger's own ``sequence DESC`` — a strictly
        monotonic, gap-free cursor. That matters: ordering by ``occurred_at``
        while paging on ``sequence`` can skip or repeat a row whenever a clock
        adjustment makes wall-clock order disagree with insertion order, and a
        skipped row would be silently reported as an absent command. Every row
        passes through the same redaction the recent reader uses.
        """

        if (
            not actions
            or any(not isinstance(action, str) or not action.strip() for action in actions)
            or len(actions) > 16
        ):
            raise ValueError("recent command audit actions must be bounded non-empty strings")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 500:
            raise ValueError("recent command audit limit must be between 1 and 500")
        if isinstance(before_sequence, bool) or not isinstance(before_sequence, int):
            raise ValueError("before_sequence must be an integer")
        placeholders = ", ".join("?" for _ in actions)
        with self._lock:
            rows = self._connection.execute(
                f"""
                SELECT * FROM configuration_change_audits
                WHERE action IN ({placeholders}) AND sequence < ?
                ORDER BY sequence DESC LIMIT ?
                """,
                (*actions, before_sequence, limit),
            ).fetchall()
        return tuple(self._audit(row) for row in rows)

    def latest_command_audit_sequence(self) -> int:
        """The newest audit sequence currently persisted, or ``0`` when empty.

        Reconciliation reads anchor their targeted look-behind on this marker
        so an intent submitted at a known moment can be searched for without
        increasing any global scan bound.
        """

        with self._lock:
            row = self._connection.execute(
                "SELECT MAX(sequence) AS sequence FROM configuration_change_audits"
            ).fetchone()
        return int(row["sequence"]) if row["sequence"] is not None else 0

    @staticmethod
    def _row_integrity_valid(row: sqlite3.Row) -> bool:
        try:
            document = json.loads(row["payload"])
            canonical = json.dumps(
                document,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
                allow_nan=False,
            )
        except (TypeError, ValueError, json.JSONDecodeError):
            return False
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest() == row["digest"]

    def _raise_version_or_missing(self, storage_id: str) -> None:
        if self._get_row(storage_id) is None:
            raise LookupError(f"Storage configuration {storage_id!r} was not found")
        raise ConfigurationVersionConflict(
            f"Storage configuration {storage_id!r} was changed by another update"
        )

    @staticmethod
    def _normalize_audit(
        audit: ConfigurationChangeAudit,
        kind: ConfigurationObjectKind,
        object_id: str,
        before: dict[str, object],
        after: dict[str, object],
    ) -> ConfigurationChangeAudit:
        if not audit.audit_id or not isinstance(audit.actor, str) or not audit.actor.strip():
            raise ValueError("configuration audit ID and actor are required")
        if not audit.action or len(audit.action) > 32:
            raise ValueError("configuration audit action must be a bounded non-empty string")
        return replace(audit, object_kind=kind, object_id=object_id, before=before, after=after)

    @staticmethod
    def _validate_revision(revision: ManagedConfigurationRevision) -> None:
        if not isinstance(revision, ManagedConfigurationRevision):
            raise ValueError("managed configuration revision is required")

    @staticmethod
    def _revision_values(revision: ManagedConfigurationRevision) -> tuple[object, ...]:
        return (
            revision.revision_id,
            revision.revision_sequence,
            revision.version,
            revision.status.value,
            revision.schema_version,
            revision.digest,
            SQLiteConfigurationRepository._json(revision.document),
            SQLiteConfigurationRepository._json(list(revision.validation_errors)),
            revision.created_at.isoformat(),
            revision.updated_at.isoformat(),
            revision.validated_at.isoformat() if revision.validated_at else None,
            revision.activated_at.isoformat() if revision.activated_at else None,
            revision.base_active_revision_id,
        )

    @staticmethod
    def _revision(row: sqlite3.Row) -> ManagedConfigurationRevision:
        return ManagedConfigurationRevision(
            row["revision_id"],
            int(row["version"]),
            ManagedConfigurationStatus(row["status"]),
            int(row["schema_version"]),
            row["digest"],
            json.loads(row["payload"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            tuple(json.loads(row["validation_errors"])),
            datetime.fromisoformat(row["validated_at"]) if row["validated_at"] else None,
            datetime.fromisoformat(row["activated_at"]) if row["activated_at"] else None,
            row["base_active_revision_id"],
            int(row["revision_sequence"]) if row["revision_sequence"] is not None else None,
        )

    @staticmethod
    def _object_id(value: str) -> str:
        return validate_configuration_object_id(value)

    @staticmethod
    def _json(value: object) -> str:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)

    def _initialize(self) -> None:
        """Validate an existing store without reserving SQLite's write lock."""

        with self._lock:
            with self._connection:
                self._connection.execute("BEGIN")
                if self._has_configuration_schema_locked() and self._has_cursor_key_locked():
                    return

            # End the read transaction before taking the writer reservation.
            # Another process may have initialized the store (or repaired the
            # key) in between, so validate and check again before writing.
            with self._connection:
                self._connection.execute("BEGIN IMMEDIATE")
                if not self._has_configuration_schema_locked():
                    self._initialize_new_configuration_locked()
                elif not self._has_cursor_key_locked():
                    self._insert_internal_key_locked()

    def _has_configuration_schema_locked(self) -> bool:
        markers = evaluate_database_applicability(
            read_database_markers_from_connection(self._connection),
            current_runtime_version=SCHEMA_VERSION,
            current_configuration_version=CONFIGURATION_SCHEMA_VERSION,
        )
        if markers.configuration_version is None:
            return False
        self._assert_current_configuration_structure_locked()
        return True

    def _has_cursor_key_locked(self) -> bool:
        return (
            self._connection.execute(
                "SELECT 1 FROM managed_internal_keys WHERE key_name=?",
                (STORAGE_BROWSER_CURSOR_KEY_NAME,),
            ).fetchone()
            is not None
        )

    def _initialize_new_configuration_locked(self) -> None:
        """Create every current configuration structure and the mark atomically."""

        self._connection.execute(
            "CREATE TABLE IF NOT EXISTS schema_version "
            "(component TEXT PRIMARY KEY, version INTEGER NOT NULL)"
        )
        execute_script(
            self._connection,
            """
                CREATE TABLE IF NOT EXISTS configuration_objects (
                    object_kind TEXT NOT NULL,
                    object_id TEXT NOT NULL,
                    enabled INTEGER NOT NULL,
                    payload TEXT NOT NULL,
                    version INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY(object_kind, object_id)
                );
                CREATE INDEX IF NOT EXISTS configuration_objects_enabled
                    ON configuration_objects(object_kind, enabled, object_id);
                CREATE TABLE IF NOT EXISTS configuration_references (
                    source_kind TEXT NOT NULL,
                    source_id TEXT NOT NULL,
                    target_kind TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    PRIMARY KEY(source_kind, source_id, target_kind, target_id)
                );
                CREATE INDEX IF NOT EXISTS configuration_references_target
                    ON configuration_references(target_kind, target_id);
                CREATE TABLE IF NOT EXISTS configuration_change_audits (
                    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                    audit_id TEXT NOT NULL UNIQUE,
                    object_kind TEXT NOT NULL,
                    object_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    before_json TEXT NOT NULL,
                    after_json TEXT NOT NULL,
                    occurred_at TEXT NOT NULL,
                    actor TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS configuration_audits_object
                    ON configuration_change_audits(object_kind, object_id, occurred_at, sequence);
                CREATE TABLE IF NOT EXISTS managed_configuration_revisions (
                    revision_id TEXT PRIMARY KEY,
                    revision_sequence INTEGER,
                    version INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    schema_version INTEGER NOT NULL,
                    digest TEXT NOT NULL,
                    payload TEXT NOT NULL,
                validation_errors TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                validated_at TEXT,
                activated_at TEXT,
                base_active_revision_id TEXT
                );
                CREATE INDEX IF NOT EXISTS managed_configuration_revisions_status
                    ON managed_configuration_revisions(status, version, revision_id);
                CREATE TABLE IF NOT EXISTS managed_local_setup_checks (
                    revision_id TEXT PRIMARY KEY,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    checked_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    storage_ids TEXT NOT NULL,
                    resource_library_id TEXT,
                    media_library_id TEXT,
                    operations TEXT NOT NULL,
                    duration_ms INTEGER NOT NULL,
                    source_path TEXT,
                    destination_path TEXT,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT
                );
                CREATE INDEX IF NOT EXISTS managed_local_setup_checks_status
                    ON managed_local_setup_checks(status, checked_at);
                CREATE TABLE IF NOT EXISTS managed_storage_setup_checks (
                    revision_id TEXT NOT NULL,
                    storage_id TEXT NOT NULL,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    checked_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    storage_type TEXT NOT NULL,
                    read_only INTEGER NOT NULL,
                    capabilities_json TEXT NOT NULL,
                    operations_json TEXT NOT NULL,
                    attempted_operations_json TEXT NOT NULL,
                    secret_readiness_json TEXT NOT NULL,
                    duration_ms INTEGER NOT NULL,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT,
                    PRIMARY KEY(revision_id, storage_id),
                    FOREIGN KEY(revision_id) REFERENCES managed_configuration_revisions(revision_id)
                );
                CREATE INDEX IF NOT EXISTS managed_storage_setup_checks_status
                    ON managed_storage_setup_checks(status, checked_at, storage_id);
                CREATE TABLE IF NOT EXISTS managed_recognition_strategy_tests (
                    revision_id TEXT PRIMARY KEY,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    tested_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    resource_library_id TEXT NOT NULL,
                    synthetic_path TEXT NOT NULL,
                    result_json TEXT,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT
                );
                CREATE INDEX IF NOT EXISTS managed_recognition_strategy_tests_status
                    ON managed_recognition_strategy_tests(status, tested_at);
                CREATE TABLE IF NOT EXISTS managed_naming_previews (
                    revision_id TEXT PRIMARY KEY,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    previewed_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    policy_id TEXT NOT NULL,
                    input_json TEXT NOT NULL,
                    result_json TEXT,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT,
                    FOREIGN KEY(revision_id) REFERENCES managed_configuration_revisions(revision_id)
                );
                CREATE INDEX IF NOT EXISTS managed_naming_previews_status
                    ON managed_naming_previews(status, previewed_at);
                CREATE TABLE IF NOT EXISTS managed_classification_previews (
                    revision_id TEXT PRIMARY KEY,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    previewed_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    policy_id TEXT NOT NULL,
                    input_json TEXT NOT NULL,
                    result_json TEXT,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT,
                    FOREIGN KEY(revision_id) REFERENCES managed_configuration_revisions(revision_id)
                );
                CREATE INDEX IF NOT EXISTS managed_classification_previews_status
                    ON managed_classification_previews(status, previewed_at);
                CREATE TABLE IF NOT EXISTS managed_organize_authority_previews (
                    revision_id TEXT PRIMARY KEY,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    explained_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    recognition_type TEXT NOT NULL,
                    result_json TEXT,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT,
                    FOREIGN KEY(revision_id) REFERENCES managed_configuration_revisions(revision_id)
                );
                CREATE INDEX IF NOT EXISTS managed_organize_authority_previews_status
                    ON managed_organize_authority_previews(status, explained_at);
                CREATE TABLE IF NOT EXISTS managed_destination_previews (
                    revision_id TEXT PRIMARY KEY,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    previewed_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    recognition_type TEXT NOT NULL,
                    input_json TEXT NOT NULL,
                    result_json TEXT,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT,
                    FOREIGN KEY(revision_id) REFERENCES managed_configuration_revisions(revision_id)
                );
                CREATE INDEX IF NOT EXISTS managed_destination_previews_status
                    ON managed_destination_previews(status, previewed_at);
                CREATE TABLE IF NOT EXISTS managed_destination_prechecks (
                    revision_id TEXT PRIMARY KEY,
                    revision_version INTEGER NOT NULL,
                    revision_digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    prechecked_at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    recognition_type TEXT NOT NULL,
                    input_json TEXT NOT NULL,
                    result_json TEXT,
                    failure_category TEXT,
                    message TEXT,
                    next_action TEXT,
                    FOREIGN KEY(revision_id) REFERENCES managed_configuration_revisions(revision_id)
                );
                CREATE INDEX IF NOT EXISTS managed_destination_prechecks_status
                    ON managed_destination_prechecks(status, prechecked_at);
                CREATE INDEX IF NOT EXISTS managed_configuration_revision_sequence
                    ON managed_configuration_revisions(revision_sequence);
                CREATE TABLE IF NOT EXISTS managed_configuration_authority (
                    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                    last_active_revision_id TEXT NOT NULL,
                    last_active_version INTEGER NOT NULL,
                    last_active_digest TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS managed_internal_keys (
                    key_name TEXT PRIMARY KEY,
                    key_material BLOB NOT NULL,
                    created_at TEXT NOT NULL
                );
                """,
        )
        self._assert_current_configuration_structure_locked()
        self._connection.execute(
            "INSERT INTO schema_version VALUES ('configuration_management', ?)",
            (CONFIGURATION_SCHEMA_VERSION,),
        )
        self._record_store_origin_locked()
        self._insert_internal_key_locked()

    def _record_store_origin_locked(self) -> None:
        """Declare that this build created or explicitly migrated the store.

        The value is the creating runtime schema, so a later build refuses a
        configuration-only store it did not create even though the
        configuration marker has not changed.
        """

        self._connection.execute(
            "INSERT OR IGNORE INTO schema_version VALUES (?, ?)",
            (STORE_ORIGIN_COMPONENT, SCHEMA_VERSION),
        )

    def _insert_internal_key_locked(self) -> None:
        # The cursor-authentication key is deployment-internal metadata.  It is
        # generated exactly once per store (create-if-absent) so a continuation
        # cursor stays verifiable across CLI/API processes and restarts.  It is
        # never business configuration, never part of an Active revision and
        # never exported.
        self._connection.execute(
            "INSERT OR IGNORE INTO managed_internal_keys "
            "(key_name, key_material, created_at) VALUES (?, ?, ?)",
            (
                STORAGE_BROWSER_CURSOR_KEY_NAME,
                secrets.token_bytes(32),
                datetime.now(UTC).isoformat(),
            ),
        )

    def _assert_current_configuration_structure_locked(self) -> None:
        """Refuse a partial/foreign configuration store before any business write.

        Every named table and column is part of the current V2 configuration
        structure this repository creates directly.  A supported Slice Base
        database already has all of them; this build never infers a publishing
        authority from old revisions or audits and never backfills a revision
        sequence.
        """

        required_columns = {
            "managed_configuration_revisions": (
                "revision_sequence",
                "base_active_revision_id",
            ),
            "managed_local_setup_checks": ("source_path", "destination_path"),
            "managed_storage_setup_checks": ("attempted_operations_json",),
            "managed_internal_keys": ("key_name", "key_material", "created_at"),
        }
        for table, columns in required_columns.items():
            present = {
                row["name"]
                for row in self._connection.execute(f"PRAGMA table_info({table})").fetchall()
            }
            if not present:
                raise ValueError(
                    f"configuration database is missing the current {table} table; "
                    "the file was not modified"
                )
            missing = [column for column in columns if column not in present]
            if missing:
                raise ValueError(
                    f"configuration database is missing current {table} columns: "
                    + ", ".join(missing)
                    + "; the file was not modified"
                )
        required_tables = {
            "managed_configuration_revisions",
            "managed_configuration_authority",
            "managed_internal_keys",
            "configuration_objects",
            "configuration_change_audits",
        }
        present_tables = {
            row["name"]
            for row in self._connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        missing_tables = sorted(required_tables - present_tables)
        if missing_tables:
            raise ValueError(
                "configuration database is missing current V2 tables: "
                + ", ".join(missing_tables)
                + "; the file was not modified"
            )
        present_indexes = {
            row["name"]
            for row in self._connection.execute(
                "SELECT name FROM sqlite_master WHERE type='index'"
            ).fetchall()
        }
        if "managed_configuration_revision_sequence" not in present_indexes:
            raise ValueError(
                "configuration database is missing the current published-revision "
                "index; the file was not modified"
            )
