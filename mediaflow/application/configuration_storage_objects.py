"""Storage configuration commands, Active inventory and directory selection."""

from __future__ import annotations

import copy
import re
from collections.abc import Callable, Mapping

from mediaflow.application.configuration_diagnostics import (
    storage_check_document,
)
from mediaflow.application.configuration_values import (
    canonical_objects,
    storage_options,
    storage_secret_readiness,
)
from mediaflow.domain.configuration_integrity import canonical_document_digest
from mediaflow.domain.configuration_management import (
    ConfigurationActivationConflict,
    ConfigurationObjectKind,
    ConfigurationObjectReferenced,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ManagedStorageConfiguration,
    ResourceLibrarySaveError,
    RuntimeSnapshotUnavailable,
    StorageConfigurationType,
    StorageConfigurationValidator,
    StorageSetupCheckEvidence,
    validate_storage_configuration,
)

# Continue the managed setup journey at its fixed same-origin route.
_V2_SETTINGS_PATH = "/configuration"


class ConfigurationStorageMixin:
    """Storage configuration commands, Active inventory and directory selection."""

    _STORAGE_SAVE_FIELDS = {"id", "name", "type", "rootPath", "readOnly", "enabled", "options"}

    _STORAGE_SAVE_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

    _STORAGE_INVENTORY_LIMIT = 100

    _REFERENCE_DETAIL_LIMIT = 32

    def _active_storage(self, active: ManagedConfigurationRevision, storage_id: str):
        storage = next(
            (
                item
                for item in canonical_objects(active.document, "storages")
                if item.get("id") == storage_id
            ),
            None,
        )
        if storage is None:
            raise ResourceLibrarySaveError(
                "storage_not_found",
                "the selected Storage is not part of the current Active configuration",
                status=404,
                durable_state="active_preserved",
                next_action="refresh the Active Storage list and retry",
            )
        return storage

    @classmethod
    def storage_configuration_document(cls, storage: Mapping[str, object]) -> dict[str, object]:
        """Project the typed Storage fields and options without deployment readiness."""

        storage_type = str(storage.get("type", "")).lower()
        options = cls._merged_storage_options(storage, {})
        # Validate legacy Active coordinates as well: a projection must never
        # forward literal secrets or credential-bearing endpoints.
        validate_storage_configuration(
            ManagedStorageConfiguration(
                str(storage.get("id", "")),
                storage_type,
                str(storage.get("name") or storage.get("id", "")),
                str(storage.get("rootPath", "")),
                storage.get("readOnly", False),
                storage.get("enabled", True),
                options,
            )
        )
        return {
            "id": storage.get("id"),
            "name": storage.get("name") or storage.get("id"),
            "type": storage_type,
            "rootPath": storage.get("rootPath", ""),
            "readOnly": storage.get("readOnly", False) is True,
            "enabled": storage.get("enabled", True) is not False,
            "options": options,
        }

    @classmethod
    def storage_form_document(cls, storage: Mapping[str, object]) -> dict[str, object]:
        """Project the typed form with independent deployment readiness."""
        config = cls.storage_configuration_document(storage)
        return {
            **config,
            "secretReadiness": storage_secret_readiness(config["type"], config["options"]),
        }

    @classmethod
    def storage_write_projection(
        cls, revision: ManagedConfigurationRevision, storage_id: str
    ) -> dict[str, object] | None:
        """Echo the target from the published revision, without a readiness read."""
        for item in canonical_objects(revision.document, "storages"):
            if item["id"] == storage_id:
                return {**cls._storage_object_document(item), "secretReadiness": []}
        return None

    @classmethod
    def _merged_storage_options(
        cls,
        current: Mapping[str, object],
        submitted: Mapping[str, object],
    ) -> dict[str, object]:
        """Merge a submitted option set over one stored Storage object.

        Every supported option the typed form does not expose survives the
        edit, including provider fields a complete JSON bootstrap kept at the
        object level.  An explicit ``null`` clears an optional value; an
        unsupported key stays in the merge so the domain validator rejects it
        instead of silently dropping the operator's input.
        """

        base = storage_options(current)
        if isinstance(current.get("options"), Mapping):
            for field in cls._STORAGE_LEGACY_OPTION_FIELDS:
                if field in current and field not in base:
                    base[field] = copy.deepcopy(current[field])
        for field, value in submitted.items():
            if value is None:
                base.pop(field, None)
            else:
                base[field] = copy.deepcopy(value)
        return base

    def storage_form_authority(self) -> dict[str, object]:
        """Capture exact Active for Add or explicit outcome verification, without I/O."""
        active = self._managed.active()
        if active is None:
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists", reason="active_missing"
            )
        self._managed.verify_integrity(active)
        return {"active": active.summary(), "sideEffects": "none"}

    def storage_edit_projection(self, storage_id: str) -> dict[str, object]:
        """Edit-safe, typed projection of one exact Active Storage.

        The projection binds the form to the immutable Active snapshot the
        operator opened, carries every supported provider option and approved
        secret-reference name/readiness (never a secret value), and performs
        zero Storage access and zero configuration mutation.
        """

        active = self._managed.active()
        if active is None:
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists", reason="active_missing"
            )
        self._managed.verify_integrity(active)
        storage = self._active_storage(active, storage_id)
        return {
            "storage": self.storage_form_document(storage),
            "storageDigest": canonical_document_digest(storage),
            "active": active.summary(),
            "sideEffects": "none",
        }

    def save_storage(
        self,
        candidate: Mapping[str, object],
        *,
        actor: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        audit_id: str | None = None,
        on_rollback: Callable[[], None] | None = None,
        audit_metadata: Mapping[str, object] | None = None,
        expected_revision_id: str | None = None,
        expected_version: int | None = None,
        expected_digest: str | None = None,
        edit: bool = False,
    ) -> ManagedConfigurationRevision:
        """Save one Storage Add/Edit candidate as a managed successor.

        Compose the Storage successor from the captured Active, validate
        the configuration locally, then publish without checking connectivity.
        """

        if not isinstance(candidate, Mapping):
            raise ValueError("Storage Save candidate must be an object")
        if set(candidate) != self._STORAGE_SAVE_FIELDS:
            raise ValueError(
                "Storage Save accepts only id, name, type, rootPath, readOnly, enabled, and options"
            )
        storage_id = candidate.get("id")
        name = candidate.get("name")
        storage_type = candidate.get("type")
        root_path = candidate.get("rootPath")
        read_only = candidate.get("readOnly")
        enabled = candidate.get("enabled")
        options = candidate.get("options")
        if not isinstance(storage_id, str) or not self._STORAGE_SAVE_ID.fullmatch(storage_id):
            raise ValueError(
                "Storage Save id must match [a-z0-9][a-z0-9_-] and be at most 64 characters"
            )
        if (
            not isinstance(name, str)
            or not name.strip()
            or len(name) > 120
            or any(ord(character) < 32 or ord(character) == 127 for character in name)
        ):
            raise ValueError("Storage Save name must be bounded text without control characters")
        if not isinstance(storage_type, str) or not storage_type.strip() or len(storage_type) > 32:
            raise ValueError("Storage Save type must be a supported provider type")
        if not isinstance(root_path, str) or len(root_path) > 4096 or "\x00" in root_path:
            raise ValueError("Storage Save rootPath must be a safe bounded path")
        if not isinstance(read_only, bool) or not isinstance(enabled, bool):
            raise ValueError("Storage Save readOnly and enabled must be boolean")
        if not isinstance(options, Mapping):
            raise ValueError("Storage Save options must be an object")
        try:
            provider = StorageConfigurationType(storage_type.lower())
        except ValueError:
            raise ValueError("Storage Save type must be a supported provider type") from None
        if set(options) - StorageConfigurationValidator.OPTION_FIELDS[provider]:
            raise ValueError("Storage Save options contain unsupported fields for this provider")
        if any(ord(character) < 32 or ord(character) == 127 for character in root_path):
            raise ValueError("Storage Save rootPath must not contain control characters")
        if provider is StorageConfigurationType.OPENLIST:
            # OpenList may use a leading slash for its logical provider root.
            # This is never a host path and cannot contain traversal segments.
            logical_root = root_path.lstrip("/")
            if "\\" in root_path or any(part in {".", ".."} for part in logical_root.split("/")):
                raise ValueError("Storage Save OpenList rootPath must be a confined logical path")
        if provider is StorageConfigurationType.LOCAL and root_path.strip("/") == "":
            raise ValueError(
                "Storage Save rootPath must name an explicit media directory, not host root"
            )
        if expected_version is not None and (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise ValueError("Storage Save expectedVersion must be a positive integer")
        submitted_options = copy.deepcopy(dict(options))

        active = self._managed.active()
        if active is None:
            # Reuse the managed service's fail-closed missing/marker distinction.
            self._managed.stage_successor_draft(actor=actor)
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists; Storage Save is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        if (
            expected_revision_id != active.revision_id
            or expected_version != (active.revision_sequence or active.version)
            or expected_digest != active.digest
        ):
            if edit and audit_id is not None:
                self._active_storage(active, storage_id)
            raise ConfigurationVersionConflict(
                "Storage Save is stale; refresh the Active configuration before saving",
                revision_id=active.revision_id,
                current_version=active.revision_sequence or active.version,
                current_digest=active.digest,
            )

        existing = next(
            (
                item
                for item in canonical_objects(active.document, "storages")
                if item.get("id") == storage_id
            ),
            None,
        )
        if edit and existing is None:
            raise ResourceLibrarySaveError(
                "storage_not_found",
                "the Storage is not present in the current Active configuration",
                status=404,
                durable_state="active_preserved",
                next_action="refresh Active state and choose an existing Storage",
            )
        if existing is not None and not edit:
            raise ResourceLibrarySaveError(
                "storage_duplicate",
                "the Storage ID already exists in the current Active configuration",
                status=409,
                durable_state="active_preserved",
                side_effects="none",
                next_action="choose a different Storage ID, then retry",
            )
        if existing is not None and not enabled:
            self._require_storage_can_disable(active, storage_id)

        raw: dict[str, object] = {
            "id": storage_id,
            "name": name,
            "type": storage_type,
            "rootPath": root_path,
            "readOnly": read_only,
            "enabled": enabled,
            "options": submitted_options,
        }
        if (
            edit
            and existing is not None
            and str(existing.get("type") or "").lower() == str(storage_type).lower()
        ):
            # Same provider: preserve every supported option the typed form
            # does not expose.  A provider switch starts from that provider's
            # own option set so unsupported options never survive the change.
            raw["options"] = self._merged_storage_options(existing, submitted_options)
        normalized = self._normalize(ConfigurationObjectKind.STORAGE, raw)

        try:
            draft = self._managed.stage_successor_draft(
                actor=actor,
                expected_active_revision_id=active.revision_id,
                expected_active_version=active.revision_sequence or active.version,
                expected_active_digest=active.digest,
                verified_active=active,
            )
        except (ConfigurationVersionConflict, RuntimeSnapshotUnavailable):
            raise
        except Exception as error:
            raise ResourceLibrarySaveError(
                "storage_persistence_failed",
                "the successor configuration could not be created; the previous Active "
                "remains in use",
                status=503,
                durable_state="active_preserved",
                next_action="check configuration persistence health, then retry",
            ) from error

        try:
            try:
                edited = self.mutate(
                    draft.revision_id,
                    ConfigurationObjectKind.STORAGE,
                    object_id=storage_id if edit else None,
                    value=normalized,
                    expected_version=draft.version,
                    actor=actor,
                    audit_action="storage_edit" if edit else "storage_save",
                    audit_metadata={
                        "surface": "storage",
                        "candidate": normalized,
                        **({**audit_metadata, "storageId": storage_id} if audit_metadata else {}),
                    },
                )
            except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "storage_persistence_failed",
                    "the Storage candidate could not be persisted; the previous Active "
                    "remains in use",
                    status=503,
                    revision_id=draft.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry",
                ) from error

            try:
                validated = self._managed.validate(edited.revision_id, actor=actor)
            except (ConfigurationVersionConflict, ConfigurationActivationConflict):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "storage_persistence_failed",
                    "the successor configuration could not be validated; the previous Active "
                    "remains in use",
                    status=503,
                    revision_id=edited.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry",
                ) from error
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                raise ResourceLibrarySaveError(
                    "storage_validation_failed",
                    "the Storage candidate failed complete configuration validation",
                    status=422,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="correct the reported Storage fields, then retry the Save",
                )

            try:
                return self._managed.publish_validated_successor(
                    validated,
                    active=active,
                    actor=actor,
                    before_publish=before_publish,
                    audit_id=audit_id,
                    on_rollback=on_rollback,
                )
            except (
                ConfigurationActivationConflict,
                ConfigurationVersionConflict,
                ResourceLibrarySaveError,
                RuntimeSnapshotUnavailable,
                ValueError,
            ):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "storage_persistence_failed",
                    "the successor could not be published; the previous Active remains in use",
                    status=503,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry Save",
                ) from error
        finally:
            self._managed.release_transient_revision(draft.revision_id)

    def copy_storage_checked(
        self,
        storage_id: str,
        *,
        new_storage_id: str | None = None,
        new_name: str | None = None,
        form_candidate: Mapping[str, object] | None = None,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        audit_id: str | None = None,
        on_rollback: Callable[[], None] | None = None,
        audit_metadata: Mapping[str, object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Publish one explicit copy of an exact Active Storage.

        ``new_storage_id`` / ``new_name`` remains the compatible two-field
        request and preserves the source enabled state. The typed form may
        instead submit one complete candidate, which is always published
        disabled and validated by the same Save boundary. A source's unexposed
        supported options survive a same-type typed copy; changing provider
        starts with only the new provider's submitted options.
        """
        active = self._require_storage_command_active(
            storage_id,
            expected_revision_id=expected_revision_id,
            expected_version=expected_version,
            expected_digest=expected_digest,
            action="copy",
            check_subject_on_conflict=audit_id is not None,
        )
        source = self._active_storage(active, storage_id)
        candidate = copy.deepcopy(source)
        if form_candidate is not None:
            if set(form_candidate) != {
                "storageId",
                "name",
                "type",
                "rootPath",
                "readOnly",
                "enabled",
                "options",
            }:
                raise ValueError(
                    "Storage copy candidate accepts only storageId, name, type, rootPath, "
                    "readOnly, enabled, and options"
                )
            submitted_id = form_candidate.get("storageId")
            submitted_name = form_candidate.get("name")
            submitted_type = form_candidate.get("type")
            submitted_root_path = form_candidate.get("rootPath")
            submitted_read_only = form_candidate.get("readOnly")
            submitted_enabled = form_candidate.get("enabled")
            submitted = form_candidate.get("options")
            if not isinstance(submitted_id, str) or not self._STORAGE_SAVE_ID.fullmatch(
                submitted_id
            ):
                raise ValueError(
                    "Storage copy candidate storageId must match "
                    "[a-z0-9][a-z0-9_-] and be at most 64 characters"
                )
            if (
                not isinstance(submitted_name, str)
                or not submitted_name.strip()
                or len(submitted_name) > 120
                or any(ord(character) < 32 or ord(character) == 127 for character in submitted_name)
            ):
                raise ValueError(
                    "Storage copy candidate name must be bounded text without control characters"
                )
            if (
                not isinstance(submitted_type, str)
                or not submitted_type.strip()
                or len(submitted_type) > 32
            ):
                raise ValueError("Storage copy candidate type must be a supported provider type")
            try:
                submitted_provider = StorageConfigurationType(submitted_type.lower())
            except ValueError:
                raise ValueError(
                    "Storage copy candidate type must be a supported provider type"
                ) from None
            if (
                not isinstance(submitted_root_path, str)
                or len(submitted_root_path) > 4096
                or "\x00" in submitted_root_path
            ):
                raise ValueError("Storage copy candidate rootPath must be a safe bounded path")
            if not isinstance(submitted_read_only, bool) or not isinstance(submitted_enabled, bool):
                raise ValueError("Storage copy candidate readOnly and enabled must be boolean")
            if not isinstance(submitted, Mapping):
                raise ValueError("Storage copy candidate options must be an object")
            if any(not isinstance(field, str) for field in submitted):
                raise ValueError("Storage copy candidate option names must be strings")
            unsupported = set(submitted).difference(
                StorageConfigurationValidator.OPTION_FIELDS[submitted_provider]
            )
            if unsupported:
                raise ValueError(
                    f"Storage copy candidate contains unsupported option {sorted(unsupported)[0]!r}"
                )
            if str(source.get("type") or "").lower() == submitted_provider.value:
                candidate["options"] = self._merged_storage_options(source, submitted)
            else:
                candidate["options"] = copy.deepcopy(dict(submitted))
            validated = StorageConfigurationValidator.validate(
                ManagedStorageConfiguration(
                    submitted_id,
                    submitted_provider,
                    submitted_name,
                    submitted_root_path,
                    submitted_read_only,
                    submitted_enabled,
                    copy.deepcopy(candidate["options"]),
                )
            )
            candidate["id"] = validated.storage_id
            candidate["name"] = validated.name
            candidate["type"] = validated.storage_type.value
            candidate["rootPath"] = validated.root_path
            candidate["readOnly"] = validated.read_only
            candidate["options"] = copy.deepcopy(validated.options or {})
            # New typed copies never carry runtime enablement from their source.
            candidate["enabled"] = False
        else:
            if new_storage_id is None or new_name is None:
                raise ValueError(
                    "Storage copy requires newStorageId and name, or one complete candidate"
                )
            candidate["id"] = new_storage_id
            candidate["name"] = new_name
        save_candidate = self.storage_configuration_document(candidate)
        return self.save_storage(
            save_candidate,
            actor=actor,
            before_publish=before_publish,
            audit_id=audit_id,
            on_rollback=on_rollback,
            audit_metadata=audit_metadata,
            expected_revision_id=active.revision_id,
            expected_version=active.revision_sequence or active.version,
            expected_digest=active.digest,
        )

    def set_storage_enabled_checked(
        self,
        storage_id: str,
        *,
        enabled: bool,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        audit_id: str | None = None,
        on_rollback: Callable[[], None] | None = None,
        audit_metadata: Mapping[str, object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Publish one explicit enabled-state successor for an exact Active Storage."""
        if not isinstance(enabled, bool):
            raise ValueError("Storage enabled state must be boolean")
        active = self._require_storage_command_active(
            storage_id,
            expected_revision_id=expected_revision_id,
            expected_version=expected_version,
            expected_digest=expected_digest,
            action="enable" if enabled else "disable",
            check_subject_on_conflict=audit_id is not None,
        )
        source = self._active_storage(active, storage_id)
        candidate = self.storage_configuration_document(source)
        candidate["enabled"] = enabled
        return self.save_storage(
            candidate,
            actor=actor,
            before_publish=before_publish,
            audit_id=audit_id,
            on_rollback=on_rollback,
            audit_metadata=audit_metadata,
            expected_revision_id=active.revision_id,
            expected_version=active.revision_sequence or active.version,
            expected_digest=active.digest,
            edit=True,
        )

    def _require_storage_can_disable(
        self, active: ManagedConfigurationRevision, storage_id: str
    ) -> None:
        for section, label in (("resourceLibraries", "资源库"), ("mediaLibraries", "媒体库")):
            for item in canonical_objects(active.document, section):
                if item.get("storageId") == storage_id and item.get("enabled", True) is True:
                    raise ResourceLibrarySaveError(
                        "storage_disable_referenced",
                        f"enabled {section} {item['id']!r} references Storage {storage_id!r}",
                        status=409,
                        durable_state="active_preserved",
                        next_action=f"请先改绑或停用{label}「{item['id']}」，再保存。",
                    )

    def remove_storage_checked(
        self,
        storage_id: str,
        *,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        audit_id: str | None = None,
        on_rollback: Callable[[], None] | None = None,
        audit_metadata: Mapping[str, object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Remove only an unreferenced Storage configuration through atomic publication."""
        active = self._require_storage_command_active(
            storage_id,
            expected_revision_id=expected_revision_id,
            expected_version=expected_version,
            expected_digest=expected_digest,
            action="remove",
            check_subject_on_conflict=audit_id is not None,
        )
        source = self._active_storage(active, storage_id)
        draft = None
        try:
            try:
                draft = self._managed.stage_successor_draft(
                    actor=actor,
                    expected_active_revision_id=active.revision_id,
                    expected_active_version=active.revision_sequence or active.version,
                    expected_active_digest=active.digest,
                    verified_active=active,
                )
                edited = self.mutate(
                    draft.revision_id,
                    ConfigurationObjectKind.STORAGE,
                    object_id=storage_id,
                    value=None,
                    expected_version=draft.version,
                    actor=actor,
                    delete=True,
                    audit_action="storage_remove",
                    audit_metadata={
                        "surface": "storage",
                        "removed": {"id": source.get("id"), "name": source.get("name")},
                        **({**audit_metadata, "storageId": storage_id} if audit_metadata else {}),
                    },
                )
                validated = self._managed.validate(edited.revision_id, actor=actor)
            except ConfigurationObjectReferenced:
                raise
            except (ConfigurationVersionConflict, ConfigurationActivationConflict):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "storage_persistence_failed",
                    "the Storage removal could not be prepared; the previous Active remains in use",
                    status=503,
                    durable_state="active_preserved",
                    next_action="refresh the current Active configuration and retry removal",
                ) from error
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                raise ResourceLibrarySaveError(
                    "storage_validation_failed",
                    "the successor without the Storage failed complete configuration validation",
                    status=422,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="correct the blocking configuration, then retry removal",
                )
            try:
                return self._managed.publish_validated_successor(
                    validated,
                    active=active,
                    actor=actor,
                    before_publish=before_publish,
                    audit_id=audit_id,
                    on_rollback=on_rollback,
                )
            except (
                ConfigurationActivationConflict,
                ConfigurationVersionConflict,
                ResourceLibrarySaveError,
                RuntimeSnapshotUnavailable,
                ValueError,
            ):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "storage_persistence_failed",
                    "the Storage successor could not be published; the previous Active "
                    "remains in use",
                    status=503,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="refresh the current Active configuration and retry removal",
                ) from error
        finally:
            if draft is not None:
                self._managed.release_transient_revision(draft.revision_id)

    def _require_storage_command_active(
        self,
        storage_id: str,
        *,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        action: str,
        check_subject_on_conflict: bool = False,
    ) -> ManagedConfigurationRevision:
        if not isinstance(storage_id, str) or not self._STORAGE_SAVE_ID.fullmatch(storage_id):
            raise ValueError("Storage command requires a valid Storage ID")
        active = self._managed.active()
        if active is None:
            raise RuntimeSnapshotUnavailable(
                f"no Active configuration exists; Storage {action} is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        if (
            active.revision_id != expected_revision_id
            or (active.revision_sequence or active.version) != expected_version
            or active.digest != expected_digest
        ):
            if check_subject_on_conflict:
                self._active_storage(active, storage_id)
            raise ResourceLibrarySaveError(
                f"storage_{action}_stale",
                f"the Storage {action} decision is stale; the current Active remains in use",
                status=409,
                durable_state="active_preserved",
                next_action="refresh the Active Storage inventory and review the action again",
            )
        self._active_storage(active, storage_id)
        return active

    def browse_storage(
        self,
        revision_id: str,
        *,
        storage_id: str,
        path: str = "",
        limit: int = 50,
        cursor: str | None = None,
        expected_version: int | None = None,
        expected_digest: str | None = None,
    ) -> dict[str, object]:
        return self._storage_browser.browse(
            revision_id,
            storage_id=storage_id,
            path=path,
            limit=limit,
            cursor=cursor,
            expected_version=expected_version,
            expected_digest=expected_digest,
        )

    def select_storage_directory(
        self,
        revision_id: str,
        *,
        storage_id: str,
        path: str,
        target: str,
        library_id: str,
        field: str,
        expected_version: int,
        expected_digest: str,
        actor: str,
    ) -> dict[str, object]:
        targets = {
            "resourceLibrary": (ConfigurationObjectKind.RESOURCE_LIBRARY, "storagePath"),
            "mediaLibrary": (ConfigurationObjectKind.MEDIA_LIBRARY, "rootPath"),
        }
        if target not in targets:
            raise ValueError("Storage directory selection target is invalid")
        kind, expected_field = targets[target]
        if field != expected_field:
            raise ValueError("Storage directory selection field is invalid")
        revision = self._managed.require(revision_id)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        }:
            raise ConfigurationVersionConflict(
                "Storage directory selection requires a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="draft_and_prior_active_preserved",
                next_action="reload a Draft or Validated revision before selecting a directory",
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "Storage directory selection requires the exact current revision; reload "
                "before selecting",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="draft_and_prior_active_preserved",
                next_action="reload the revision and explicitly select the directory again",
            )
        section = self._section(kind)
        values = canonical_objects(revision.document, section)
        selected = next((item for item in values if item.get("id") == library_id), None)
        if selected is None:
            raise LookupError(f"{section} {library_id!r} was not found")
        if selected.get("storageId") != storage_id:
            raise ValueError("selected Storage does not match the library Storage")
        normalized_path = self._storage_browser.validate_directory(
            revision_id,
            storage_id=storage_id,
            path=path,
            expected_version=expected_version,
            expected_digest=expected_digest,
        )
        candidate = copy.deepcopy(selected)
        candidate[expected_field] = normalized_path
        updated = self.mutate(
            revision_id,
            kind,
            object_id=library_id,
            value=candidate,
            expected_version=expected_version,
            actor=actor,
            audit_action="storage_directory_selected",
            audit_metadata={
                "storageId": storage_id,
                "path": normalized_path,
                "target": target,
                "field": expected_field,
            },
        )
        changed = next(
            item
            for item in canonical_objects(updated.document, section)
            if item.get("id") == library_id
        )
        return {
            "revision": updated.summary(),
            "selected": {
                "storageId": storage_id,
                "path": normalized_path,
                "target": target,
                "libraryId": library_id,
                "field": expected_field,
            },
            "object": changed,
        }

    storage_browser = browse_storage
    select_storage_path = select_storage_directory

    def active_storage_management(
        self,
        *,
        query: str = "",
        family: str | None = None,
        limit: int | None = None,
        after: str | None = None,
    ) -> dict[str, object]:
        """Return the bounded Storage inventory and authority from Active.

        The result distinguishes a healthy empty inventory from a missing or
        unreadable Active authority and from setup-only bootstrap authority:
        callers must never render those states as ``active`` lists.

        An Active configuration may legally hold more Storage objects than one
        bounded page. ``families`` therefore always counts every configured
        object, never only the returned page, and the optional ``query`` /
        ``family`` filter runs inside this projection so every configured
        Storage stays findable and inspectable through bounded search or
        paging. ``truncated`` describes the returned page; ``matched`` and
        ``hasMore`` describe the filtered set, and the stable ID-ordered
        ``nextAfter`` cursor continues it without implying that a bounded page
        is the whole inventory.
        """

        active: ManagedConfigurationRevision | None
        unavailable: dict[str, object] = {
            "available": False,
            "reason": "unavailable",
            "authority": None,
            "active": None,
            "items": [],
            "total": 0,
            "matched": 0,
            "truncated": False,
            "families": {},
            "returned": 0,
            "hasMore": False,
            "nextAfter": None,
            "query": query,
            "family": family,
            "setup": self._storage_setup_authority(),
        }
        try:
            active = self._managed.active()
        except Exception:
            return dict(unavailable)
        if active is None:
            return {**unavailable, "reason": "no_active"}
        try:
            self._managed.verify_integrity(active)
        except RuntimeSnapshotUnavailable:
            return dict(unavailable)
        except Exception:
            return dict(unavailable)
        try:
            values = canonical_objects(active.document, "storages")
        except Exception:
            return {**unavailable, "reason": "malformed"}
        ordered = sorted(values, key=lambda item: str(item.get("id", "")))
        # Provider summary counts are derived from the complete Active object
        # set so an over-limit configuration never reports a partial total.
        families: dict[str, int] = {}
        for item in ordered:
            family_name = self._storage_provider_family(str(item.get("type", "")).lower())
            families[family_name] = families.get(family_name, 0) + 1
        filtered = [
            item
            for item in ordered
            if self._storage_inventory_matches(item, query=query, family=family)
        ]
        page_limit = (
            self._STORAGE_INVENTORY_LIMIT
            if limit is None
            else max(1, min(int(limit), self._STORAGE_INVENTORY_LIMIT))
        )
        # The page window slides over the deterministic ID order, so a legal
        # over-limit inventory (or an over-limit search result) stays fully
        # reachable through bounded continuation instead of being silently cut.
        remaining = (
            filtered
            if after is None or after == ""
            else [item for item in filtered if str(item.get("id", "")) > after]
        )
        window = remaining[:page_limit]
        projected = [self._active_storage_document(active, item) for item in window]
        has_more = len(remaining) > len(projected)
        return {
            "available": True,
            "reason": None,
            "authority": "MANAGED",
            "active": self._active_storage_identity(active),
            "items": projected,
            "total": len(ordered),
            "matched": len(filtered),
            # Truncation is disclosed whenever the returned page is not the
            # complete matching inventory, so the operator is never led to
            # believe that a bounded page is the whole configuration.
            "truncated": has_more,
            "families": families,
            "returned": len(projected),
            "hasMore": has_more,
            "nextAfter": (str(window[-1].get("id", "")) if has_more and window else None),
            "query": query,
            "family": family,
            "setup": self._storage_setup_authority(),
        }

    def _storage_setup_authority(self) -> dict[str, object]:
        """Project the existing setup authority without duplicating it.

        The Storage workspace must tell a genuine first-setup state apart from
        an existing-but-unavailable Active and from an unreadable snapshot, and
        it must not present any of them as an actionable inventory.  That
        distinction already exists in ``ManagedConfigurationService``: this
        projection reuses its one status document rather than creating a second
        source of truth, and carries only bounded, secret-free flags plus the
        fixed, same-origin route that continues the existing V1 setup workflow.

        It is a pure read. It never initializes, runs a check or publishes
        configuration, so a page render, refresh or return can never produce a
        duplicate setup or replay a publication.
        """

        try:
            status = self._managed.status_document()
        except Exception:
            # The Storage read that called this already failed closed.  A status
            # document that cannot be read must not change that outcome, and it
            # must never be reported as "setup is still available".
            return {
                "setupRequired": False,
                "managedActivation": False,
                "recoveryRequired": False,
                "health": None,
                "setupPath": _V2_SETTINGS_PATH,
            }
        return {
            "setupRequired": status.get("setupRequired") is True,
            "managedActivation": status.get("managedActivation") is True,
            "recoveryRequired": status.get("recoveryRequired") is True,
            "health": status.get("health"),
            # A fixed same-origin application route, never an operator-supplied
            # redirect target, and it carries no token or internal identifier.
            "setupPath": _V2_SETTINGS_PATH,
        }

    @classmethod
    def _storage_inventory_matches(
        cls, item: Mapping[str, object], *, query: str, family: str | None
    ) -> bool:
        """Match one Active Storage against the bounded inventory search.

        The matched fields are exactly the ones the operator can see in the
        table and detail: name, stable ID, provider type and provider-safe
        location (Local root or remote logical path and provider coordinates).
        Nothing secret is ever searched or returned.
        """

        if (
            family is not None
            and cls._storage_provider_family(str(item.get("type", "")).lower()) != family
        ):
            return False
        needle = query.strip().lower()
        if not needle:
            return True
        haystacks = [
            str(item.get("name") or item.get("id", "")),
            str(item.get("id", "")),
            str(item.get("type", "")),
            str(item.get("rootPath", "") or ""),
        ]
        options = storage_options(item)
        for field in ("host", "share", "bucket", "endpoint", "region"):
            candidate = options.get(field)
            if isinstance(candidate, (str, int, float)):
                haystacks.append(str(candidate))
        return any(needle in value.lower() for value in haystacks)

    def active_storage_detail(self, storage_id: str) -> dict[str, object]:
        """Return one exact-Active Storage with bounded references and evidence.

        The read binds to the Active revision that list projection used; a
        later activation makes the evidence currentness stale rather than
        substituting a newer revision behind the operator.
        """

        active = self._managed.active()
        if active is None:
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        try:
            values = canonical_objects(active.document, "storages")
        except Exception as error:
            raise RuntimeSnapshotUnavailable(
                "Active configuration Storage section is unreadable",
                revision_id=active.revision_id,
                reason="snapshot_malformed",
            ) from error
        selected = next(
            (item for item in values if item.get("id") == storage_id),
            None,
        )
        if selected is None:
            raise LookupError(f"storage {storage_id!r} was not found")
        # The latest check binds to the one captured Active revision; a second
        # repository read could combine the document with a newer revision.
        getter = getattr(self._repository, "get_storage_setup_check", None)
        evidence = getter(active.revision_id, storage_id) if getter is not None else None
        document = self._active_storage_document(active, selected, evidence=evidence)
        document["latestCheck"] = (
            None if evidence is None else storage_check_document(active, evidence)
        )
        return {
            "storage": document,
            "references": self._storage_reference_detail(active, storage_id),
            "activeConfiguration": self._active_storage_identity(active),
        }

    @staticmethod
    def _active_storage_identity(active: ManagedConfigurationRevision) -> dict[str, object]:
        """Project one revision identity without its digest or document."""

        return {
            "revisionId": active.revision_id,
            "version": active.version,
            "revisionSequence": active.revision_sequence,
            "status": active.status.value,
        }

    @classmethod
    def _storage_provider_family(cls, storage_type: str) -> str:
        return {
            "local": "local",
            "smb": "smb",
            "openlist": "openlist",
            "s3": "s3",
            "r2": "s3",
            "s3-compatible": "s3",
        }.get(storage_type, "other")

    def _active_storage_document(
        self,
        active: ManagedConfigurationRevision,
        value: Mapping[str, object],
        *,
        evidence: StorageSetupCheckEvidence | None = None,
    ) -> dict[str, object]:
        """Project one Active Storage without secret values or raw options."""

        storage_id = str(value.get("id", ""))
        storage_type = str(value.get("type", "")).lower()
        options = storage_options(value)
        root_path = value.get("rootPath")
        location = {
            "kind": "remote" if storage_type != "local" else "local",
            "rootPath": root_path if isinstance(root_path, str) else "",
        }
        if storage_type != "local":
            # Remote roots are provider-relative logical paths. Provider
            # coordinates (host/share/bucket/endpoint/region) stay bounded and
            # credential-free; nothing host-wide is ever exposed.
            for field in ("host", "share", "bucket", "endpoint", "region"):
                candidate = options.get(field)
                if isinstance(candidate, (str, int, float)) and str(candidate):
                    location[field] = str(candidate)
        capability_projection = self._storage_check_capability_document(
            active,
            storage_type,
            storage_id,
            evidence=evidence,
        )
        return {
            "id": storage_id,
            "name": str(value.get("name") or storage_id),
            "type": storage_type,
            "family": self._storage_provider_family(storage_type),
            "enabled": value.get("enabled", True) is not False,
            "readOnly": value.get("readOnly", False) is True,
            "location": location,
            "capabilities": capability_projection["capabilities"],
            "capabilitiesKnown": capability_projection["known"],
            "writeCapabilitySource": capability_projection["source"],
            "writeCapabilityProbe": "not_run",
            "secretReadiness": storage_secret_readiness(storage_type, options),
            "references": self._storage_reference_document(active, storage_id),
        }

    def _storage_check_capability_document(
        self,
        active: ManagedConfigurationRevision,
        storage_type: str,
        storage_id: str,
        *,
        evidence: StorageSetupCheckEvidence | None = None,
    ) -> dict[str, object]:
        """Project a declared capability only when exact-Active evidence has it.

        The inventory and detail reads never construct an adapter or touch
        Storage. A read-check evidence record captures the adapter declaration
        without performing a write probe. Before such evidence exists (or when
        adapter construction failed before its declaration was observed), the
        values below are placeholders guarded by ``known: false`` and the Web
        renders the capability state as unknown.
        """

        empty = {key: False for key in StorageSetupCheckEvidence.CAPABILITY_FIELDS}
        if evidence is None:
            getter = getattr(self._repository, "get_storage_setup_check", None)
            evidence = getter(active.revision_id, storage_id) if getter is not None else None
        if evidence is not None and evidence.storage_type.lower() == storage_type:
            projected = storage_check_document(active, evidence)
            if projected["current"] and evidence.attempted_operations:
                return {
                    "capabilities": dict(evidence.capabilities),
                    "known": True,
                    "source": "configured_storage_abstraction",
                }
        return {"capabilities": empty, "known": False, "source": "unknown"}

    def _storage_reference_document(
        self, active: ManagedConfigurationRevision, storage_id: str
    ) -> dict[str, object]:
        evidence = self._references_for(
            ConfigurationObjectKind.STORAGE, storage_id, active.document
        )
        resource = 0
        media = 0
        for section, counter in (
            ("resourceLibraries", "resource"),
            ("mediaLibraries", "media"),
        ):
            if section not in active.document:
                continue
            for index, item in enumerate(canonical_objects(active.document, section)):
                referenced_storage = self._required_reference_id(
                    item,
                    section=section,
                    index=index,
                    field="storageId",
                )
                if referenced_storage == storage_id:
                    if counter == "resource":
                        resource += 1
                    else:
                        media += 1
        if resource + media != evidence.total:
            raise RuntimeSnapshotUnavailable(
                "Active configuration Storage references are inconsistent",
                revision_id=active.revision_id,
                reason="snapshot_malformed",
            )
        document = evidence.document()
        document["resourceLibraries"] = resource
        document["mediaLibraries"] = media
        document["countedInBreakdown"] = resource + media
        return document

    def _storage_reference_detail(
        self,
        active: ManagedConfigurationRevision,
        storage_id: str,
    ) -> dict[str, object]:
        """Bounded per-library reference breakdown including disabled ones."""

        detail: dict[str, object] = {
            "resourceLibraries": [],
            "mediaLibraries": [],
            "truncated": False,
        }
        collected = 0
        for section, field, key in (
            ("resourceLibraries", "storageId", "resourceLibraries"),
            ("mediaLibraries", "storageId", "mediaLibraries"),
        ):
            if section not in active.document:
                continue
            try:
                values = canonical_objects(active.document, section)
            except Exception:
                raise RuntimeSnapshotUnavailable(
                    f"Active configuration {section} section is unreadable",
                    revision_id=active.revision_id,
                    reason="snapshot_malformed",
                ) from None
            for item in values:
                if str(item.get(field, "")) != storage_id:
                    continue
                collected += 1
                if len(detail[key]) >= self._REFERENCE_DETAIL_LIMIT:
                    continue
                detail[key].append(
                    {
                        "id": str(item.get("id", "")),
                        "name": str(item.get("name") or item.get("id", "")),
                        "enabled": item.get("enabled", True) is not False,
                        "path": str(item.get("storagePath", item.get("rootPath", "")) or ""),
                    }
                )
        document = self._storage_reference_document(active, storage_id)
        truncated = bool(document.get("truncated")) or collected > (
            len(detail["resourceLibraries"]) + len(detail["mediaLibraries"])
        )
        return {
            "resourceLibraries": detail["resourceLibraries"],
            "mediaLibraries": detail["mediaLibraries"],
            "total": document["total"],
            "truncated": truncated,
        }

    def _storage_checks_document(
        self, revision: ManagedConfigurationRevision
    ) -> list[dict[str, object]]:
        getter = getattr(self._repository, "list_storage_setup_checks", None)
        if getter is None:
            return []
        return [
            storage_check_document(revision, evidence)
            for evidence in getter(revision.revision_id, limit=128)
        ]

    def referenced_storage_ids(self, revision: ManagedConfigurationRevision) -> list[str]:
        """Return the Storage IDs referenced by ResourceLibraries and MediaLibraries."""

        referenced: list[str] = []
        for section in ("resourceLibraries", "mediaLibraries"):
            if section not in revision.document:
                continue
            for library in canonical_objects(revision.document, section):
                storage_id = str(library.get("storageId", ""))
                if storage_id and storage_id not in referenced:
                    referenced.append(storage_id)
        return referenced
