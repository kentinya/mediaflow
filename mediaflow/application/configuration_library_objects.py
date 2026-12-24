"""ResourceLibrary and MediaLibrary configuration commands and editor reads."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping

from mediaflow.application.configuration_diagnostics import _TransientEvidenceCollector
from mediaflow.application.configuration_values import (
    canonical_objects,
)
from mediaflow.domain.configuration_management import (
    ConfigurationActivationConflict,
    ConfigurationDestinationPrecheckStatus,
    ConfigurationObjectKind,
    ConfigurationObjectReferenced,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ResourceLibrarySaveError,
    RuntimeSnapshotUnavailable,
)


class ConfigurationLibraryMixin:
    """ResourceLibrary and MediaLibrary configuration commands and editor reads."""

    _RESOURCE_LIBRARY_SAVE_FIELDS = {"id", "name", "storageId", "storagePath", "enabled"}

    # An omitted edit policy retains the existing include/exclude/stability settings.
    _RESOURCE_LIBRARY_POLICY_FIELDS = ("includeRules", "excludeRules", "stability")

    _RESOURCE_LIBRARY_SAVE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")

    _MEDIA_LIBRARY_SAVE_FIELDS = {"id", "name", "storageId", "rootPath", "enabled"}

    _MEDIA_LIBRARY_SAVE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")

    def save_resource_library(
        self,
        candidate: Mapping[str, object],
        *,
        actor: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        expected_revision_id: str | None = None,
        expected_version: int | None = None,
        expected_digest: str | None = None,
        edit: bool = False,
    ) -> ManagedConfigurationRevision:
        """Save one Files-page ResourceLibrary candidate as a managed successor.

        The command deliberately captures Active once, composes a fresh successor
        from that immutable document, validates it locally, and publishes atomically.
        """

        if not isinstance(candidate, Mapping):
            raise ValueError("ResourceLibrary Save candidate must be an object")
        required = self._RESOURCE_LIBRARY_SAVE_FIELDS
        unknown = set(candidate).difference(required | set(self._RESOURCE_LIBRARY_POLICY_FIELDS))
        if unknown or not required.issubset(candidate):
            raise ValueError(
                "ResourceLibrary Save accepts only id, name, storageId, storagePath, enabled, "
                "and the optional includeRules/excludeRules/stability policy"
            )
        name = candidate.get("name")
        storage_id = candidate.get("storageId")
        storage_path = candidate.get("storagePath")
        enabled = candidate.get("enabled")
        if (
            not isinstance(name, str)
            or not name.strip()
            or len(name) > 120
            or any(character in name for character in "\x00\r\n")
        ):
            raise ValueError(
                "ResourceLibrary Save name must be bounded text without control characters"
            )
        if (
            not isinstance(storage_id, str)
            or not storage_id.strip()
            or len(storage_id) > 64
            or any(character in storage_id for character in "/\\\x00")
        ):
            raise ValueError("ResourceLibrary Save storageId must be a safe bounded identifier")
        if (
            not isinstance(storage_path, str)
            or len(storage_path) > 4096
            or any(ord(character) < 32 or ord(character) == 127 for character in storage_path)
        ):
            raise ValueError("ResourceLibrary Save storagePath must be a safe bounded path")
        if not isinstance(enabled, bool):
            raise ValueError("ResourceLibrary Save enabled must be boolean")
        normalized = self._normalize(ConfigurationObjectKind.RESOURCE_LIBRARY, candidate)
        if not self._RESOURCE_LIBRARY_SAVE_ID.fullmatch(str(normalized["id"])):
            raise ValueError(
                "ResourceLibrary Save id must use lowercase letters, digits, and hyphens"
            )

        active = self._managed.active()
        if active is None:
            # Reuse the managed service's fail-closed missing/marker distinction.
            self._managed.stage_successor_draft(actor=actor)
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists; ResourceLibrary Save is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        if edit and (
            expected_revision_id != active.revision_id
            or expected_version != (active.revision_sequence or active.version)
            or expected_digest != active.digest
        ):
            raise ConfigurationVersionConflict(
                "ResourceLibrary edit is stale; refresh the Active configuration before saving",
                revision_id=active.revision_id,
                current_version=active.revision_sequence or active.version,
                current_digest=active.digest,
            )

        storage_values = {
            str(item.get("id")): item for item in canonical_objects(active.document, "storages")
        }
        storage_id = str(normalized["storageId"])
        storage = storage_values.get(storage_id)
        if storage is None:
            raise ResourceLibrarySaveError(
                "resource_library_storage_unavailable",
                "the selected Storage is not available in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="refresh Active state and choose an enabled configured Storage",
            )
        if storage.get("enabled", True) is False:
            raise ResourceLibrarySaveError(
                "resource_library_storage_unavailable",
                "the selected Storage is disabled in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="enable the Storage in configuration, then refresh and retry",
            )

        current_resources = canonical_objects(active.document, "resourceLibraries")
        resource_id = str(normalized["id"])
        current_resource = next(
            (item for item in current_resources if item.get("id") == resource_id), None
        )
        if current_resource is not None and not edit:
            raise ResourceLibrarySaveError(
                "resource_library_duplicate",
                "the ResourceLibrary ID already exists in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="choose a different ResourceLibrary ID, then retry",
            )

        if edit and current_resource is None:
            raise ResourceLibrarySaveError(
                "resource_library_not_found",
                "the ResourceLibrary is not present in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="refresh Active state and choose an existing ResourceLibrary",
            )
        if edit and current_resource is not None:
            normalized = self._normalize(
                ConfigurationObjectKind.RESOURCE_LIBRARY,
                {**current_resource, **normalized},
            )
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
                "resource_library_persistence_failed",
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
                    ConfigurationObjectKind.RESOURCE_LIBRARY,
                    object_id=resource_id if edit else None,
                    value=normalized,
                    expected_version=draft.version,
                    actor=actor,
                    audit_action="files_resource_library_edit"
                    if edit
                    else "files_resource_library_save",
                    audit_metadata={"surface": "files", "candidate": normalized},
                )
            except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "resource_library_persistence_failed",
                    "the ResourceLibrary candidate could not be persisted; the previous Active "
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
                    "resource_library_persistence_failed",
                    "the successor configuration could not be validated; the previous Active "
                    "remains in use",
                    status=503,
                    revision_id=edited.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry",
                ) from error
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                raise ResourceLibrarySaveError(
                    "resource_library_validation_failed",
                    "the ResourceLibrary candidate failed complete configuration validation",
                    status=422,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="correct the ResourceLibrary fields, then retry the Save",
                )

            try:
                return self._managed.publish_validated_successor(
                    validated,
                    active=active,
                    actor=actor,
                    before_publish=before_publish,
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
                    "resource_library_persistence_failed",
                    "the successor could not be published; the previous Active remains in use",
                    status=503,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry Save",
                ) from error
        finally:
            self._managed.release_transient_revision(draft.revision_id)

    def _checked_successor_evidence(
        self,
        validated: ManagedConfigurationRevision,
        *,
        actor: str,
        preferred_resource_id: str | None = None,
        code_prefix: str = "resource_library",
        additional_storage_ids: tuple[str, ...] = (),
    ) -> tuple[object, ...]:
        """Run the shared read-only successor evidence gates.

        For a transient candidate the evidence is collected in memory and handed
        to the single publication transaction; no repository row or evidence row
        exists before that transaction commits.
        """

        if not self._managed.is_transient_revision(validated.revision_id):
            self._run_checked_successor_evidence(
                validated,
                actor=actor,
                preferred_resource_id=preferred_resource_id,
                code_prefix=code_prefix,
                additional_storage_ids=additional_storage_ids,
            )
            return ()
        collector = _TransientEvidenceCollector(getattr(self._repository, "database_path", None))
        previous = self._repository
        self._repository = collector
        try:
            self._run_checked_successor_evidence(
                validated,
                actor=actor,
                preferred_resource_id=preferred_resource_id,
                code_prefix=code_prefix,
                additional_storage_ids=additional_storage_ids,
            )
        finally:
            self._repository = previous
        self._managed.record_transient_evidence(validated.revision_id, collector.items)
        return tuple(collector.items)

    def _run_checked_successor_evidence(
        self,
        validated: ManagedConfigurationRevision,
        *,
        actor: str,
        preferred_resource_id: str | None = None,
        code_prefix: str = "resource_library",
        additional_storage_ids: tuple[str, ...] = (),
    ) -> None:
        """Run one evidence pass against the current repository boundary.

        Storage checks, the recognition strategy test and the destination
        precheck are recorded against the exact validated successor version so
        ``activate_checked`` can consume current evidence for Save and for
        ResourceLibrary or MediaLibrary removal alike.  ``code_prefix`` selects
        the bounded, secret-free failure code family without changing the
        read-only checks themselves.
        """

        try:
            for referenced_storage_id in sorted(
                set(self.referenced_storage_ids(validated)) | set(additional_storage_ids)
            ):
                evidence = self.storage_check(
                    validated.revision_id,
                    storage_id=referenced_storage_id,
                    expected_version=validated.version,
                    expected_digest=validated.digest,
                    actor=actor,
                )
                if evidence.status is not ConfigurationStorageCheckStatus.PASSED:
                    category = self._bounded_utf8(evidence.failure_category or "unknown", 128)
                    storage = next(
                        (
                            item
                            for item in canonical_objects(validated.document, "storages")
                            if item.get("id") == referenced_storage_id
                        ),
                        None,
                    )
                    storage_name = (
                        self._bounded_utf8(str(storage.get("name")), 120)
                        if isinstance(storage, Mapping) and storage.get("name") is not None
                        else None
                    )
                    raise ResourceLibrarySaveError(
                        f"{code_prefix}_storage_check_failed",
                        "a required read-only Storage check did not pass",
                        revision_id=validated.revision_id,
                        durable_state="active_preserved",
                        failure_category=category,
                        affected_storage_id=self._bounded_utf8(referenced_storage_id, 128),
                        affected_storage_name=storage_name,
                        next_action=(
                            f"{evidence.next_action} (failure category: {category})"
                            if evidence.next_action
                            else f"correct Storage availability ({category}), then retry Save"
                        ),
                    )

            enabled_resources = [
                item
                for item in canonical_objects(validated.document, "resourceLibraries")
                if item.get("enabled", True) is True
            ]
            recognition_type: str | None = None
            if enabled_resources:
                selected = next(
                    (
                        item
                        for item in enabled_resources
                        if preferred_resource_id is not None
                        and item.get("id") == preferred_resource_id
                    ),
                    enabled_resources[0],
                )
                strategy_evidence = self.recognition_strategy_test(
                    validated.revision_id,
                    expected_version=validated.version,
                    expected_digest=validated.digest,
                    actor=actor,
                    resource_library_id=str(selected["id"]),
                    synthetic_path="Example.Movie.2024.1080p.mkv",
                )
                if strategy_evidence.status is not ConfigurationStrategyTestStatus.COMPLETED:
                    raise ResourceLibrarySaveError(
                        f"{code_prefix}_strategy_test_failed",
                        "the required offline Recognition Strategy Test did not pass",
                        revision_id=validated.revision_id,
                        durable_state="active_preserved",
                        next_action="correct the recognition strategy, then retry Save",
                    )
                result = strategy_evidence.result or {}
                recognition = result.get("recognition")
                if isinstance(recognition, Mapping):
                    raw_recognition_type = recognition.get("recognitionType")
                    if isinstance(raw_recognition_type, str) and raw_recognition_type.strip():
                        recognition_type = raw_recognition_type

            if self._destination_precheck_applicable(validated.document):
                if recognition_type is None:
                    recognition_types = canonical_objects(
                        validated.document, "recognitionConfigurations"
                    )
                    recognition_type = next(
                        (
                            str(item["id"])
                            for item in recognition_types
                            if item.get("enabled", True) is True
                        ),
                        None,
                    )
                if recognition_type is None:
                    raise ResourceLibrarySaveError(
                        f"{code_prefix}_evidence_failed",
                        "the successor has no usable RecognitionType for destination checking",
                        revision_id=validated.revision_id,
                        durable_state="active_preserved",
                        next_action="correct the recognition strategy, then retry Save",
                    )
                destination_evidence = self.destination_precheck(
                    validated.revision_id,
                    expected_version=validated.version,
                    expected_digest=validated.digest,
                    actor=actor,
                    recognition_type=recognition_type,
                    sample={
                        "title": "The Matrix",
                        "mediaType": "movie",
                        "year": 1999,
                        "genres": ["Action"],
                        "extension": "mkv",
                    },
                )
                if (
                    destination_evidence.status
                    is not ConfigurationDestinationPrecheckStatus.COMPLETED
                ):
                    raise ResourceLibrarySaveError(
                        f"{code_prefix}_destination_check_failed",
                        "the required read-only destination check did not pass",
                        revision_id=validated.revision_id,
                        durable_state="active_preserved",
                        next_action="correct the destination policy, then retry Save",
                    )
        except ResourceLibrarySaveError:
            raise
        except (ConfigurationVersionConflict, ConfigurationActivationConflict):
            raise
        except Exception as error:
            raise ResourceLibrarySaveError(
                f"{code_prefix}_evidence_failed",
                "a required read-only configuration check could not complete; the previous "
                "Active remains in use",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action="inspect the check condition, then retry Save",
            ) from error

    def resource_library_removal_evidence(self, resource_library_id: str) -> dict[str, object]:
        """Bounded, secret-free removal preview from the current Active snapshot.

        The evidence identifies the selected library, its configured Storage
        and relative root, and whether Automation Task Definitions,
        recognition/organization rules or other managed objects reference it.
        It performs zero Storage and zero configuration mutation.
        """

        active = self._managed.active()
        if active is None:
            self._managed.stage_successor_draft(actor="system")
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists; ResourceLibrary removal is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        resource = self._active_resource_library(active, resource_library_id)
        storage_values = {
            str(item.get("id")): item for item in canonical_objects(active.document, "storages")
        }
        storage = storage_values.get(str(resource.get("storageId")))
        references = self._references_for(
            ConfigurationObjectKind.RESOURCE_LIBRARY,
            str(resource.get("id")),
            active.document,
        )
        return {
            "resourceLibrary": {
                "id": resource.get("id"),
                "name": resource.get("name"),
                "storageId": resource.get("storageId"),
                "storagePath": resource.get("storagePath", ""),
                "enabled": resource.get("enabled", True),
            },
            "storage": None
            if storage is None
            else {
                "id": storage.get("id"),
                "name": storage.get("name"),
                "type": storage.get("type"),
                "enabled": storage.get("enabled", True),
            },
            "references": references.document(),
            "active": active.summary(),
            "sideEffects": "none",
        }

    def resource_library_edit_projection(self, resource_library_id: str) -> dict[str, object]:
        active = self._managed.active()
        if active is None:
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists", reason="active_missing"
            )
        self._managed.verify_integrity(active)
        library = self._active_resource_library(active, resource_library_id)
        projected = {key: library.get(key) for key in self._RESOURCE_LIBRARY_SAVE_FIELDS}
        # The supported include/exclude/stability policy is projected so the
        # edit surface can show and preserve the exact admitted policy rather
        # than an unexposed field the operator cannot see.
        for key in self._RESOURCE_LIBRARY_POLICY_FIELDS:
            if key in library:
                projected[key] = library.get(key)
        return {
            "resourceLibrary": projected,
            "storages": self._edit_storage_projection(active),
            "active": active.summary(),
            "sideEffects": "none",
        }

    @classmethod
    def _edit_storage_projection(
        cls, active: ManagedConfigurationRevision
    ) -> list[dict[str, object]]:
        return [
            {
                "id": storage.get("id"),
                "name": storage.get("name"),
                "type": storage.get("type"),
                "readOnly": storage.get("readOnly", False),
                "enabled": True,
            }
            for storage in canonical_objects(active.document, "storages")
            if storage.get("enabled", True) is not False
        ]

    def remove_resource_library(
        self,
        resource_library_id: str,
        *,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        expected_library_id: str | None = None,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Remove one unreferenced ResourceLibrary as a managed successor.

        The command never calls a mutating Storage operation and never
        involves OrganizerExecutor: it removes only the selected ResourceLibrary
        from a successor of the immutable Active document, validates that
        successor completely, and publishes it through the existing checked
        atomic activation boundary.  The confirmation is bound to the exact
        Active revision the operator previewed: a stale, mismatched, missing
        or disabled selection is rejected before any successor is constructed.
        Any reference, validation, concurrency or runtime failure preserves
        the previous Active.
        """

        if not isinstance(resource_library_id, str) or not self._RESOURCE_LIBRARY_SAVE_ID.fullmatch(
            resource_library_id
        ):
            raise ValueError("ResourceLibrary removal requires a valid ResourceLibrary ID")
        if (
            not isinstance(expected_revision_id, str)
            or not expected_revision_id
            or not isinstance(expected_version, int)
            or isinstance(expected_version, bool)
            or not isinstance(expected_digest, str)
            or not expected_digest
        ):
            raise ValueError(
                "ResourceLibrary removal requires the previewed Active revision identity"
            )

        active = self._managed.active()
        if active is None:
            self._managed.stage_successor_draft(actor=actor)
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists; ResourceLibrary removal is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        if (
            expected_library_id is not None and expected_library_id != resource_library_id
        ) or active.revision_id != expected_revision_id:
            raise ResourceLibrarySaveError(
                "resource_library_removal_stale",
                "the confirmed removal was previewed against a different Active "
                "configuration; the current Active remains in use",
                status=409,
                durable_state="active_preserved",
                next_action=(
                    "refresh the current Active configuration, re-open the removal preview "
                    "and confirm again"
                ),
            )
        if active.version != expected_version or active.digest != expected_digest:
            raise ResourceLibrarySaveError(
                "resource_library_removal_stale",
                "the Active configuration changed since the removal was previewed; the "
                "current Active remains in use",
                status=409,
                durable_state="active_preserved",
                next_action=(
                    "refresh the current Active configuration, re-open the removal preview "
                    "and confirm again"
                ),
            )
        resource = self._active_resource_library(active, resource_library_id)
        if resource.get("enabled", True) is not True:
            raise ResourceLibrarySaveError(
                "resource_library_disabled",
                "a disabled ResourceLibrary cannot be removed from the Files removal journey",
                status=409,
                durable_state="active_preserved",
                next_action="enable the ResourceLibrary first or select an enabled library",
            )

        references = self._references_for(
            ConfigurationObjectKind.RESOURCE_LIBRARY,
            resource_library_id,
            active.document,
        )
        if references.total > 0:
            raise ConfigurationObjectReferenced(
                ConfigurationObjectKind.RESOURCE_LIBRARY,
                resource_library_id,
                references.total,
                evidence=references,
            )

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
                "resource_library_persistence_failed",
                "the successor configuration could not be created; the previous Active "
                "remains in use",
                status=503,
                durable_state="active_preserved",
                next_action="check configuration persistence health, then retry removal",
            ) from error

        try:
            try:
                edited = self.mutate(
                    draft.revision_id,
                    ConfigurationObjectKind.RESOURCE_LIBRARY,
                    object_id=resource_library_id,
                    value=None,
                    expected_version=draft.version,
                    actor=actor,
                    delete=True,
                    audit_action="files_resource_library_remove",
                    audit_metadata={
                        "surface": "files",
                        "removed": {
                            "id": resource.get("id"),
                            "name": resource.get("name"),
                            "storageId": resource.get("storageId"),
                            "storagePath": resource.get("storagePath", ""),
                        },
                    },
                )
            except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "resource_library_persistence_failed",
                    "the removal could not be persisted; the previous Active remains in use",
                    status=503,
                    revision_id=draft.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry removal",
                ) from error

            try:
                validated = self._managed.validate(edited.revision_id, actor=actor)
            except (ConfigurationVersionConflict, ConfigurationActivationConflict):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "resource_library_persistence_failed",
                    "the successor configuration could not be validated; the previous Active "
                    "remains in use",
                    status=503,
                    revision_id=edited.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry removal",
                ) from error
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                raise ResourceLibrarySaveError(
                    "resource_library_validation_failed",
                    "the successor without the ResourceLibrary failed complete configuration "
                    "validation",
                    status=422,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="inspect the validation errors, then retry the removal",
                )

            try:
                return self._managed.publish_validated_successor(
                    validated,
                    active=active,
                    actor=actor,
                    before_publish=before_publish,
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
                    "resource_library_persistence_failed",
                    "the successor could not be published; the previous Active remains in use",
                    status=503,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry removal",
                ) from error
        finally:
            self._managed.release_transient_revision(draft.revision_id)

    def _active_resource_library(self, active: ManagedConfigurationRevision, resource_library_id):
        resource = next(
            (
                item
                for item in canonical_objects(active.document, "resourceLibraries")
                if item.get("id") == resource_library_id
            ),
            None,
        )
        if resource is None:
            raise ResourceLibrarySaveError(
                "resource_library_not_found",
                "the selected ResourceLibrary is not part of the current Active configuration",
                status=404,
                durable_state="active_preserved",
                next_action="refresh the Active ResourceLibrary list and retry",
            )
        return resource

    def save_media_library(
        self,
        candidate: Mapping[str, object],
        *,
        actor: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        expected_revision_id: str | None = None,
        expected_version: int | None = None,
        expected_digest: str | None = None,
        edit: bool = False,
    ) -> ManagedConfigurationRevision:
        """Save one MediaLibrary-page candidate as a managed successor.

        Compose the MediaLibrary successor from the captured Active, validate
        locally, and publish without opening the destination Storage.
        """

        if not isinstance(candidate, Mapping):
            raise ValueError("MediaLibrary Save candidate must be an object")
        if set(candidate) != self._MEDIA_LIBRARY_SAVE_FIELDS:
            raise ValueError(
                "MediaLibrary Save accepts only id, name, storageId, rootPath, and enabled"
            )
        name = candidate.get("name")
        storage_id = candidate.get("storageId")
        root_path = candidate.get("rootPath")
        enabled = candidate.get("enabled")
        if (
            not isinstance(name, str)
            or not name.strip()
            or len(name) > 120
            or any(character in name for character in "\x00\r\n")
        ):
            raise ValueError(
                "MediaLibrary Save name must be bounded text without control characters"
            )
        if (
            not isinstance(storage_id, str)
            or not storage_id.strip()
            or len(storage_id) > 64
            or any(character in storage_id for character in "/\\\x00")
        ):
            raise ValueError("MediaLibrary Save storageId must be a safe bounded identifier")
        if (
            not isinstance(root_path, str)
            or len(root_path) > 4096
            or any(ord(character) < 32 or ord(character) == 127 for character in root_path)
        ):
            raise ValueError("MediaLibrary Save rootPath must be a safe bounded path")
        if not isinstance(enabled, bool):
            raise ValueError("MediaLibrary Save enabled must be boolean")
        normalized = self._normalize(ConfigurationObjectKind.MEDIA_LIBRARY, candidate)
        if not self._MEDIA_LIBRARY_SAVE_ID.fullmatch(str(normalized["id"])):
            raise ValueError("MediaLibrary Save id must use lowercase letters, digits, and hyphens")
        active = self._managed.active()
        if active is None:
            self._managed.stage_successor_draft(actor=actor)
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists; MediaLibrary Save is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        if edit and (
            expected_revision_id != active.revision_id
            or expected_version != (active.revision_sequence or active.version)
            or expected_digest != active.digest
        ):
            raise ConfigurationVersionConflict(
                "MediaLibrary edit is stale; refresh the Active configuration before saving",
                revision_id=active.revision_id,
                current_version=active.revision_sequence or active.version,
                current_digest=active.digest,
            )

        storage_values = {
            str(item.get("id")): item for item in canonical_objects(active.document, "storages")
        }
        storage_id = str(normalized["storageId"])
        storage = storage_values.get(storage_id)
        if storage is None:
            raise ResourceLibrarySaveError(
                "media_library_storage_unavailable",
                "the selected Storage is not available in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="refresh Active state and choose an enabled configured Storage",
            )
        if storage.get("enabled", True) is False:
            raise ResourceLibrarySaveError(
                "media_library_storage_unavailable",
                "the selected Storage is disabled in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="enable the Storage in configuration, then refresh and retry",
            )

        current_libraries = canonical_objects(active.document, "mediaLibraries")
        media_id = str(normalized["id"])
        current_library = next(
            (item for item in current_libraries if item.get("id") == media_id), None
        )
        if current_library is not None and not edit:
            raise ResourceLibrarySaveError(
                "media_library_duplicate",
                "the MediaLibrary ID already exists in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="choose a different MediaLibrary ID, then retry",
            )
        if edit and current_library is None:
            raise ResourceLibrarySaveError(
                "media_library_not_found",
                "the MediaLibrary is not present in the current Active configuration",
                durable_state="active_preserved",
                side_effects="none",
                next_action="refresh Active state and choose an existing MediaLibrary",
            )
        if edit and current_library is not None:
            if current_library.get("enabled", True) and not enabled:
                references = self._references_for(
                    ConfigurationObjectKind.MEDIA_LIBRARY,
                    media_id,
                    active.document,
                    enabled_recognition_only=True,
                )
                if references.total:
                    raise ConfigurationObjectReferenced(
                        ConfigurationObjectKind.MEDIA_LIBRARY,
                        media_id,
                        references.total,
                        evidence=references,
                    )
            normalized = self._normalize(
                ConfigurationObjectKind.MEDIA_LIBRARY,
                {**current_library, **normalized},
            )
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
                "media_library_persistence_failed",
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
                    ConfigurationObjectKind.MEDIA_LIBRARY,
                    object_id=media_id if edit else None,
                    value=normalized,
                    expected_version=draft.version,
                    actor=actor,
                    audit_action="media_library_edit" if edit else "media_library_save",
                    audit_metadata={"surface": "media", "candidate": normalized},
                )
            except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "media_library_persistence_failed",
                    "the MediaLibrary candidate could not be persisted; the previous Active "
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
                    "media_library_persistence_failed",
                    "the successor configuration could not be validated; the previous Active "
                    "remains in use",
                    status=503,
                    revision_id=edited.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry",
                ) from error
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                raise ResourceLibrarySaveError(
                    "media_library_validation_failed",
                    "the MediaLibrary candidate failed complete configuration validation",
                    status=422,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="correct the MediaLibrary fields, then retry the Save",
                )

            try:
                return self._managed.publish_validated_successor(
                    validated,
                    active=active,
                    actor=actor,
                    before_publish=before_publish,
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
                    "media_library_persistence_failed",
                    "the successor could not be published; the previous Active remains in use",
                    status=503,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry Save",
                ) from error
        finally:
            self._managed.release_transient_revision(draft.revision_id)

    def media_library_removal_evidence(self, media_library_id: str) -> dict[str, object]:
        """Bounded, secret-free MediaLibrary removal preview from Active.

        The evidence identifies the selected MediaLibrary, its configured
        Storage and relative root, and whether ClassificationPolicy rules or
        other managed objects reference it.  It performs zero Storage and zero
        configuration mutation and never deletes files or the library root.
        """

        active = self._managed.active()
        if active is None:
            self._managed.stage_successor_draft(actor="system")
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists; MediaLibrary removal is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        library = self._active_media_library(active, media_library_id)
        storage_values = {
            str(item.get("id")): item for item in canonical_objects(active.document, "storages")
        }
        storage = storage_values.get(str(library.get("storageId")))
        references = self._references_for(
            ConfigurationObjectKind.MEDIA_LIBRARY,
            str(library.get("id")),
            active.document,
        )
        return {
            "mediaLibrary": {
                "id": library.get("id"),
                "name": library.get("name"),
                "storageId": library.get("storageId"),
                "rootPath": library.get("rootPath", ""),
                "enabled": library.get("enabled", True),
            },
            "storage": None
            if storage is None
            else {
                "id": storage.get("id"),
                "name": storage.get("name"),
                "type": storage.get("type"),
                "enabled": storage.get("enabled", True),
            },
            "references": references.document(),
            "active": active.summary(),
            "sideEffects": "none",
        }

    def media_library_edit_projection(self, media_library_id: str) -> dict[str, object]:
        active = self._managed.active()
        if active is None:
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists", reason="active_missing"
            )
        self._managed.verify_integrity(active)
        library = self._active_media_library(active, media_library_id)
        return {
            "mediaLibrary": {key: library.get(key) for key in self._MEDIA_LIBRARY_SAVE_FIELDS},
            "storages": self._edit_storage_projection(active),
            "active": active.summary(),
            "sideEffects": "none",
        }

    def remove_media_library(
        self,
        media_library_id: str,
        *,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        expected_library_id: str | None = None,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Remove one unreferenced MediaLibrary as a managed successor.

        The command never calls a mutating Storage operation and never involves
        OrganizerExecutor: it removes only the selected MediaLibrary from a
        successor of the immutable Active document, validates that successor
        completely, and publishes it through the checked atomic activation
        boundary.  Removal changes configuration only and never deletes the
        MediaLibrary root or any Storage entry.  The confirmation is bound to
        the exact Active revision the operator previewed: a stale, mismatched,
        missing or disabled selection is rejected before any successor is built.
        """

        if not isinstance(media_library_id, str) or not self._MEDIA_LIBRARY_SAVE_ID.fullmatch(
            media_library_id
        ):
            raise ValueError("MediaLibrary removal requires a valid MediaLibrary ID")
        if (
            not isinstance(expected_revision_id, str)
            or not expected_revision_id
            or not isinstance(expected_version, int)
            or isinstance(expected_version, bool)
            or not isinstance(expected_digest, str)
            or not expected_digest
        ):
            raise ValueError("MediaLibrary removal requires the previewed Active revision identity")
        active = self._managed.active()
        if active is None:
            self._managed.stage_successor_draft(actor=actor)
            raise RuntimeSnapshotUnavailable(
                "no Active configuration exists; MediaLibrary removal is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        if (
            expected_library_id is not None and expected_library_id != media_library_id
        ) or active.revision_id != expected_revision_id:
            raise ResourceLibrarySaveError(
                "media_library_removal_stale",
                "the confirmed removal was previewed against a different Active "
                "configuration; the current Active remains in use",
                status=409,
                durable_state="active_preserved",
                next_action=(
                    "refresh the current Active configuration, re-open the removal preview "
                    "and confirm again"
                ),
            )
        if active.version != expected_version or active.digest != expected_digest:
            raise ResourceLibrarySaveError(
                "media_library_removal_stale",
                "the Active configuration changed since the removal was previewed; the "
                "current Active remains in use",
                status=409,
                durable_state="active_preserved",
                next_action=(
                    "refresh the current Active configuration, re-open the removal preview "
                    "and confirm again"
                ),
            )
        library = self._active_media_library(active, media_library_id)
        if library.get("enabled", True) is not True:
            raise ResourceLibrarySaveError(
                "media_library_disabled",
                "a disabled MediaLibrary cannot be removed from the MediaLibrary removal journey",
                status=409,
                durable_state="active_preserved",
                next_action="enable the MediaLibrary first or select an enabled library",
            )

        references = self._references_for(
            ConfigurationObjectKind.MEDIA_LIBRARY,
            media_library_id,
            active.document,
        )
        if references.total > 0:
            raise ConfigurationObjectReferenced(
                ConfigurationObjectKind.MEDIA_LIBRARY,
                media_library_id,
                references.total,
                evidence=references,
            )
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
                "media_library_persistence_failed",
                "the successor configuration could not be created; the previous Active "
                "remains in use",
                status=503,
                durable_state="active_preserved",
                next_action="check configuration persistence health, then retry removal",
            ) from error

        try:
            try:
                edited = self.mutate(
                    draft.revision_id,
                    ConfigurationObjectKind.MEDIA_LIBRARY,
                    object_id=media_library_id,
                    value=None,
                    expected_version=draft.version,
                    actor=actor,
                    delete=True,
                    audit_action="media_library_remove",
                    audit_metadata={
                        "surface": "media",
                        "removed": {
                            "id": library.get("id"),
                            "name": library.get("name"),
                            "storageId": library.get("storageId"),
                            "rootPath": library.get("rootPath", ""),
                        },
                    },
                )
            except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "media_library_persistence_failed",
                    "the removal could not be persisted; the previous Active remains in use",
                    status=503,
                    revision_id=draft.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry removal",
                ) from error
            try:
                validated = self._managed.validate(edited.revision_id, actor=actor)
            except (ConfigurationVersionConflict, ConfigurationActivationConflict):
                raise
            except Exception as error:
                raise ResourceLibrarySaveError(
                    "media_library_persistence_failed",
                    "the successor configuration could not be validated; the previous Active "
                    "remains in use",
                    status=503,
                    revision_id=edited.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry removal",
                ) from error
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                raise ResourceLibrarySaveError(
                    "media_library_validation_failed",
                    "the successor without the MediaLibrary failed complete configuration "
                    "validation",
                    status=422,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="inspect the validation errors, then retry the removal",
                )

            try:
                return self._managed.publish_validated_successor(
                    validated,
                    active=active,
                    actor=actor,
                    before_publish=before_publish,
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
                    "media_library_persistence_failed",
                    "the successor could not be published; the previous Active remains in use",
                    status=503,
                    revision_id=validated.revision_id,
                    durable_state="active_preserved",
                    next_action="check configuration persistence health, then retry removal",
                ) from error
        finally:
            self._managed.release_transient_revision(draft.revision_id)

    def _active_media_library(self, active: ManagedConfigurationRevision, media_library_id):
        library = next(
            (
                item
                for item in canonical_objects(active.document, "mediaLibraries")
                if item.get("id") == media_library_id
            ),
            None,
        )
        if library is None:
            raise ResourceLibrarySaveError(
                "media_library_not_found",
                "the selected MediaLibrary is not part of the current Active configuration",
                status=404,
                durable_state="active_preserved",
                next_action="refresh the Active MediaLibrary list and retry",
            )
        return library
