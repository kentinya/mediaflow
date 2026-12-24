"""Explicit read-only Local and Storage diagnostics for managed configuration."""

from __future__ import annotations

import copy
import time
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeoutError
from dataclasses import dataclass
from datetime import UTC, datetime
from threading import BoundedSemaphore, Lock

from mediaflow.application.configuration_snapshot import (
    ManagedConfigurationService,
)
from mediaflow.application.configuration_values import (
    canonical_objects,
    storage_options,
    storage_secret_readiness,
)
from mediaflow.application.read_only_storage import (
    ReadOnlyStorageGuard,
    ReadOnlyStorageMutationError,
)
from mediaflow.domain.configuration_management import (
    CONFIGURATION_SETUP_CHECK_PATH_LIMIT,
    ConfigurationSetupCheckStatus,
    ConfigurationStorageCheckStatus,
    ConfigurationVersionConflict,
    LocalSetupCheckEvidence,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    StorageSetupCheckEvidence,
)
from mediaflow.domain.storage import (
    StorageCapabilities,
    StorageEntry,
    StorageError,
    StorageErrorCode,
)
from mediaflow.infrastructure.runtime_configuration import (
    create_storage_from_definition,
    load_managed_runtime_configuration,
    load_runtime_configuration,
    load_storage_definition,
)

DEFAULT_SETUP_CHECK_TIMEOUT_SECONDS = 10.0


class _TransientEvidenceCollector:
    """Collect read-only evidence for a candidate that has no repository row."""

    def __init__(self, database_path: str | None = None) -> None:
        self.items: list[object] = []
        self._by_name: dict[str, object] = {}
        self.database_path = database_path

    def _keep(self, name: str, evidence: object) -> object:
        self.items.append(evidence)
        self._by_name[name] = evidence
        return evidence

    def save_local_setup_check(self, evidence):
        return self._keep("local", evidence)

    def save_storage_setup_check(self, evidence):
        storage = getattr(evidence, "storage_id", None)
        self._by_name[f"storage:{storage}"] = evidence
        return self._keep("storage", evidence)

    def save_recognition_strategy_test(self, evidence):
        return self._keep("strategy", evidence)

    def save_destination_precheck(self, evidence):
        return self._keep("destination", evidence)

    def get_local_setup_check(self, revision_id):
        return self._by_name.get("local")

    def get_storage_setup_check(self, revision_id, storage_id):
        return self._by_name.get(f"storage:{storage_id}")

    def get_recognition_strategy_test(self, revision_id):
        return self._by_name.get("strategy")

    def get_destination_precheck(self, revision_id):
        return self._by_name.get("destination")


class ConfigurationDiagnostics:
    """Run explicit Local and Storage checks using the shared diagnostic capacity."""

    def __init__(
        self,
        managed: ManagedConfigurationService,
        storage_adapters: Mapping[str, object],
        save_evidence: Callable[..., object],
        *,
        timeout_seconds: float,
    ) -> None:
        if (
            isinstance(timeout_seconds, bool)
            or not isinstance(timeout_seconds, (int, float))
            or timeout_seconds <= 0
            or timeout_seconds > 60
        ):
            raise ValueError("setup check timeout must be greater than 0 and at most 60 seconds")
        self.timeout_seconds = float(timeout_seconds)
        self._managed = managed
        self._storage_adapters = storage_adapters
        self._save_evidence = save_evidence
        self._capacity = BoundedSemaphore(1)
        self._state_lock = Lock()
        self._in_flight = 0
        self._executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="mediaflow-setup-check"
        )

    @property
    def in_flight(self) -> int:
        with self._state_lock:
            return self._in_flight

    def submit(self, check, /, *args, **kwargs):
        return self._executor.submit(check, *args, **kwargs)

    def try_acquire(self) -> bool:
        if not self._capacity.acquire(blocking=False):
            return False
        with self._state_lock:
            self._in_flight += 1
        return True

    def release(self) -> None:
        with self._state_lock:
            self._in_flight -= 1
        self._capacity.release()

    def local_check(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        resource_library_id: str | None = None,
        media_library_id: str | None = None,
    ) -> LocalSetupCheckEvidence:
        revision = self._managed.require(revision_id)
        if revision.status is not ManagedConfigurationStatus.VALIDATED:
            raise ConfigurationVersionConflict(
                "Local setup check requires a Validated Draft",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "Local setup check is stale; validate the current Draft again",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        started = time.monotonic()
        progress = _SetupCheckProgress()
        if not self.try_acquire():
            evidence = self._progress_evidence(
                revision,
                actor=actor,
                progress=progress,
                started=started,
                status=ConfigurationSetupCheckStatus.FAILED,
                resource_library_id=resource_library_id,
                media_library_id=media_library_id,
                failure_category="capacity_unavailable",
                message="Local setup check capacity is occupied by an unfinished check",
                next_action="wait for the in-flight check to finish, then run the check again",
            )
            return evidence
        try:
            future = self.submit(
                self._run_local_check,
                revision,
                actor,
                resource_library_id,
                media_library_id,
                progress,
                started,
            )
        except Exception:
            self.release()
            evidence = self._progress_evidence(
                revision,
                actor=actor,
                progress=progress,
                started=started,
                status=ConfigurationSetupCheckStatus.FAILED,
                resource_library_id=resource_library_id,
                media_library_id=media_library_id,
                failure_category="unavailable",
                message="Local setup check worker is unavailable",
                next_action="inspect service health, then run the check again",
            )
            return self._save_evidence(evidence, "save_local_setup_check", revision)
        lease = SetupCheckLease(self.release)
        future.add_done_callback(lambda _future: lease.worker_finished())
        try:
            try:
                remaining = max(
                    0.0,
                    started + self.timeout_seconds - time.monotonic(),
                )
                evidence = future.result(timeout=remaining)
            except FutureTimeoutError:
                evidence = self._progress_evidence(
                    revision,
                    actor=actor,
                    progress=progress,
                    started=started,
                    status=ConfigurationSetupCheckStatus.FAILED,
                    resource_library_id=resource_library_id,
                    media_library_id=media_library_id,
                    failure_category="timeout",
                    message="Local setup check exceeded its overall deadline",
                    next_action=(
                        "wait for the in-flight check to finish; correct availability if needed, "
                        "then run the check again"
                    ),
                )
            except Exception:
                evidence = self._progress_evidence(
                    revision,
                    actor=actor,
                    progress=progress,
                    started=started,
                    status=ConfigurationSetupCheckStatus.FAILED,
                    resource_library_id=resource_library_id,
                    media_library_id=media_library_id,
                    failure_category="unavailable",
                    message="Local setup check worker failed (details redacted)",
                    next_action=(
                        "inspect service health and configuration, then run the check again"
                    ),
                )
            return self._save_evidence(evidence, "save_local_setup_check", revision)
        finally:
            lease.response_finished()

    def storage_check(
        self,
        revision_id: str,
        *,
        storage_id: str,
        expected_version: int,
        expected_digest: str,
        actor: str,
    ) -> StorageSetupCheckEvidence:
        """Run one provider-neutral, read-only root check for an exact revision."""

        revision = self._managed.require(revision_id)
        if revision.status is ManagedConfigurationStatus.ACTIVE:
            return self._active_storage_check(revision, storage_id=storage_id, actor=actor)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        }:
            raise ConfigurationVersionConflict(
                "Storage check requires a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="draft_and_prior_active_preserved",
                next_action="reload a Draft or Validated revision before checking Storage",
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "Storage check requires the exact current revision; reload before checking",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="draft_and_prior_active_preserved",
                next_action="reload the revision and explicitly rerun the read-only Storage check",
            )
        return self._check_storage_revision(revision, storage_id=storage_id, actor=actor)

    def _active_storage_check(
        self,
        revision: ManagedConfigurationRevision,
        *,
        storage_id: str,
        actor: str,
    ) -> StorageSetupCheckEvidence:
        """Run the bounded zero-mutation read check against the exact Active revision.

        The Active runtime is immutable, so the check binds to its current
        version/digest instead of accepting caller-supplied optimistic values;
        a concurrent activation that swaps the Active pointer is rejected as a
        stale authority rather than silently checked against new content.
        """

        current = self._managed.active()
        if current is None or current.revision_id != revision.revision_id:
            raise ConfigurationVersionConflict(
                "Storage check requires the exact current Active revision; reload before checking",
                revision_id=revision.revision_id,
                current_version=(current.version if current is not None else None),
                current_digest=current.digest if current is not None else None,
                durable_state="active_preserved",
                next_action="reload the Storage inventory and explicitly rerun the check",
            )
        return self._check_storage_revision(revision, storage_id=storage_id, actor=actor)

    def _check_storage_revision(
        self,
        revision: ManagedConfigurationRevision,
        *,
        storage_id: str,
        actor: str,
    ) -> StorageSetupCheckEvidence:
        storage_value = next(
            (
                item
                for item in canonical_objects(revision.document, "storages")
                if item.get("id") == storage_id
            ),
            None,
        )
        if storage_value is None:
            raise LookupError(f"Storage {storage_id!r} was not found in the revision")
        storage_type = str(storage_value.get("type", "unknown")).lower() or "unknown"
        options = storage_options(storage_value)
        secret_readiness = tuple(
            dict(entry) for entry in storage_secret_readiness(storage_type, options)
        )
        read_only = storage_value.get("readOnly", False) is True
        progress = _StorageCheckProgress(
            storage_id=storage_id,
            storage_type=storage_type,
            read_only=read_only,
            secret_readiness=secret_readiness,
        )
        if storage_value.get("enabled", True) is False:
            evidence = self._storage_check_failure(
                revision,
                actor,
                progress,
                "disabled",
            )
            return self._save_evidence(evidence, "save_storage_setup_check", revision)
        if any(entry["state"] == "UNSET" for entry in secret_readiness):
            evidence = self._storage_check_failure(
                revision,
                actor,
                progress,
                "missing_secret",
            )
            return self._save_evidence(evidence, "save_storage_setup_check", revision)
        if not self.try_acquire():
            evidence = self._storage_check_failure(
                revision,
                actor,
                progress,
                "capacity_unavailable",
            )
            return self._save_evidence(evidence, "save_storage_setup_check", revision)
        started = time.monotonic()
        try:
            future = self.submit(
                self._run_storage_check,
                revision,
                actor,
                storage_value,
                progress,
                started,
            )
        except Exception:
            self.release()
            evidence = self._storage_check_failure(
                revision,
                actor,
                progress,
                "worker_unavailable",
                started=started,
            )
            return self._save_evidence(evidence, "save_storage_setup_check", revision)
        lease = SetupCheckLease(self.release)
        future.add_done_callback(lambda _future: lease.worker_finished())
        try:
            try:
                remaining = max(
                    0.0,
                    started + self.timeout_seconds - time.monotonic(),
                )
                evidence = future.result(timeout=remaining)
            except FutureTimeoutError:
                evidence = self._storage_check_failure(
                    revision,
                    actor,
                    progress,
                    "timeout",
                    started=started,
                )
            except Exception:
                evidence = self._storage_check_failure(
                    revision,
                    actor,
                    progress,
                    "unknown",
                    started=started,
                )
            return self._save_evidence(evidence, "save_storage_setup_check", revision)
        finally:
            lease.response_finished()

    def _run_storage_check(
        self,
        revision: ManagedConfigurationRevision,
        actor: str,
        storage_value: Mapping[str, object],
        progress: _StorageCheckProgress,
        started: float,
    ) -> StorageSetupCheckEvidence:
        adapter_created = False
        guarded = None

        def sync_read_progress() -> None:
            if guarded is not None:
                progress.record(guarded)

        try:
            definition = load_storage_definition(dict(storage_value))
            progress.storage_type = definition.storage_type
            progress.read_only = definition.read_only
            adapter = self._storage_adapters.get(definition.storage_id)
            if adapter is None:
                adapter = create_storage_from_definition(definition)
            adapter_created = True
            progress.capabilities = self._declared_storage_capabilities(
                adapter, definition.read_only
            )
            guarded = _ReadOnlyStorageCheck(adapter)
            root_entry = guarded.stat("")
            progress.record(guarded)
            if not isinstance(root_entry, StorageEntry):
                raise _StorageCheckFailure("unknown")
            entries = guarded.list("")
            progress.record(guarded)
            if isinstance(entries, (str, bytes, bytearray)) or not isinstance(entries, Sequence):
                raise _StorageCheckFailure("unknown")
            if any(not isinstance(entry, StorageEntry) for entry in entries):
                raise _StorageCheckFailure("unknown")
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.PASSED,
                started,
            )
        except _StorageCheckFailure as error:
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category=error.category,
            )
        except ReadOnlyStorageMutationError:
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category="read_only_violation",
            )
        except StorageError as error:
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category=self._storage_check_error_category(error.code),
            )
        except (TimeoutError, FutureTimeoutError):
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category="timeout",
            )
        except (PermissionError,):
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category="permission_denied",
            )
        except (FileNotFoundError,):
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category="not_found",
            )
        except ConnectionError:
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category="connection_failed",
            )
        except ValueError:
            sync_read_progress()
            # Missing references are checked before an adapter is constructed;
            # a value error from an already-created fake/adapter is a malformed
            # response and is deliberately reported as unknown.
            category = (
                "missing_secret"
                if not adapter_created
                and any(entry["state"] == "UNSET" for entry in progress.secret_readiness)
                else "invalid_configuration"
                if not adapter_created
                else "unknown"
            )
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category=category,
            )
        except Exception:
            sync_read_progress()
            return self._storage_check_evidence(
                revision,
                actor,
                progress,
                ConfigurationStorageCheckStatus.FAILED,
                started,
                failure_category="unknown",
            )

    @staticmethod
    def _declared_storage_capabilities(adapter, read_only: bool) -> dict[str, bool]:
        if read_only:
            return {key: False for key in StorageSetupCheckEvidence.CAPABILITY_FIELDS}
        capabilities = adapter.capabilities
        if not isinstance(capabilities, StorageCapabilities):
            raise ValueError("Storage adapter capabilities are malformed")
        return {
            key: bool(getattr(capabilities, key))
            for key in StorageSetupCheckEvidence.CAPABILITY_FIELDS
        }

    @staticmethod
    def _storage_check_error_category(code: StorageErrorCode) -> str:
        return {
            StorageErrorCode.INVALID_PATH: "invalid_path",
            StorageErrorCode.PATH_TRAVERSAL: "invalid_path",
            StorageErrorCode.NOT_FOUND: "not_found",
            StorageErrorCode.PERMISSION_DENIED: "permission_denied",
            StorageErrorCode.READ_ONLY: "permission_denied",
            StorageErrorCode.AUTHENTICATION_FAILED: "authentication_failed",
            StorageErrorCode.CONNECTION_FAILED: "connection_failed",
            StorageErrorCode.CONNECTION_LOST: "connection_failed",
            StorageErrorCode.TIMEOUT: "timeout",
            StorageErrorCode.RATE_LIMITED: "rate_limited",
            StorageErrorCode.UNSUPPORTED_OPERATION: "unsupported_operation",
            StorageErrorCode.IO_ERROR: "connection_failed",
        }.get(code, "unknown")

    @classmethod
    def _storage_check_failure_details(cls, category: str) -> tuple[str, str]:
        return {
            "invalid_path": (
                "Storage root path is invalid for the configured adapter",
                "correct the Storage root path, reload the Draft, and retry the read-only check",
            ),
            "not_found": (
                "Storage root was not found",
                "make the configured root available, reload the Draft, and retry the "
                "read-only check",
            ),
            "permission_denied": (
                "Storage root read permission was denied",
                "grant read/list permission to MediaFlow, reload the Draft, and retry the check",
            ),
            "authentication_failed": (
                "Storage authentication failed",
                "correct the deployment-owned credential reference or access policy, "
                "reload, and retry",
            ),
            "connection_failed": (
                "Storage could not be reached",
                "check the endpoint, network and service availability, reload, and retry",
            ),
            "timeout": (
                "Storage root check exceeded its bounded deadline",
                "check service availability and timeout settings, reload, and retry",
            ),
            "rate_limited": (
                "Storage rejected the read request because it was rate limited",
                "wait for the provider limit to clear, then reload and retry",
            ),
            "missing_secret": (
                "A required deployment-owned credential environment reference is unset",
                "set the referenced environment variable outside MediaFlow, reload the "
                "Draft, and retry",
            ),
            "disabled": (
                "The selected Storage is disabled in this Draft",
                "enable the Storage in the Draft, validate it, then retry the read-only check",
            ),
            "invalid_configuration": (
                "Storage configuration is invalid before an adapter read could start",
                "correct the bounded Storage fields, reload the Draft, and retry",
            ),
            "unsupported_operation": (
                "The configured Storage adapter does not support the required root read",
                "use a compatible Storage adapter, reload the Draft, and retry",
            ),
            "read_only_violation": (
                "The read-only check encountered a forbidden Storage mutation",
                "do not activate; inspect the setup-check implementation before retrying",
            ),
            "capacity_unavailable": (
                "Storage check capacity is occupied by an unfinished check",
                "wait for the in-flight check to finish, reload the Draft, and retry",
            ),
            "worker_unavailable": (
                "Storage check worker is unavailable",
                "inspect service health, reload the Draft, and retry the read-only check",
            ),
            "unknown": (
                "Storage root check failed with an unclassified provider response",
                "inspect the bounded Storage configuration and service health, then "
                "reload and retry",
            ),
        }.get(
            category,
            (
                "Storage root check failed with an unclassified error",
                "inspect the bounded Storage configuration and service health, then "
                "reload and retry",
            ),
        )

    def _storage_check_evidence(
        self,
        revision: ManagedConfigurationRevision,
        actor: str,
        progress: _StorageCheckProgress,
        status: ConfigurationStorageCheckStatus,
        started: float,
        *,
        failure_category: str | None = None,
    ) -> StorageSetupCheckEvidence:
        message = next_action = None
        if status is ConfigurationStorageCheckStatus.PASSED:
            next_action = "review the read-only evidence and continue the setup journey"
        else:
            message, next_action = self._storage_check_failure_details(
                failure_category or "unknown"
            )
        snapshot = progress.snapshot()
        return StorageSetupCheckEvidence(
            revision.revision_id,
            revision.version,
            revision.digest,
            status,
            datetime.now(UTC),
            actor,
            snapshot.storage_id,
            snapshot.storage_type,
            snapshot.read_only,
            dict(snapshot.capabilities),
            tuple(snapshot.operations),
            tuple(snapshot.attempted_operations),
            tuple(dict(entry) for entry in snapshot.secret_readiness),
            max(0, int((time.monotonic() - started) * 1000)),
            failure_category,
            message,
            next_action,
        )

    def _storage_check_failure(
        self,
        revision: ManagedConfigurationRevision,
        actor: str,
        progress: _StorageCheckProgress,
        category: str,
        *,
        started: float | None = None,
    ) -> StorageSetupCheckEvidence:
        return self._storage_check_evidence(
            revision,
            actor,
            progress,
            ConfigurationStorageCheckStatus.FAILED,
            started if started is not None else time.monotonic(),
            failure_category=category,
        )

    def _run_local_check(
        self,
        revision: ManagedConfigurationRevision,
        actor: str,
        resource_library_id: str | None,
        media_library_id: str | None,
        progress: _SetupCheckProgress,
        started: float,
    ) -> LocalSetupCheckEvidence:
        try:
            selected_resource, selected_media = self._select_libraries(
                revision.document, resource_library_id, media_library_id
            )
            selected_ids = tuple(
                sorted(
                    {
                        str(selected_resource["storageId"]),
                        str(selected_media["storageId"]),
                    }
                )
            )
            progress.select(
                storage_ids=selected_ids,
                resource_library_id=str(selected_resource["id"]),
                media_library_id=str(selected_media["id"]),
            )
            storage_values = {
                str(item["id"]): item for item in canonical_objects(revision.document, "storages")
            }
            for storage_id in selected_ids:
                storage = storage_values.get(storage_id)
                if storage is None:
                    raise _SetupCheckFailure(
                        "invalid_configuration", "referenced Storage is missing"
                    )
                if str(storage.get("type", "")).lower() != "local":
                    raise _SetupCheckFailure(
                        "unsupported_storage_type",
                        "guided Local setup check supports Local Storage only",
                    )
            check_document = copy.deepcopy(revision.document)
            for storage in canonical_objects(check_document, "storages"):
                if storage.get("id") in selected_ids:
                    storage["readOnly"] = True
            if self._managed.bootstrap_database_path is not None:
                runtime = load_managed_runtime_configuration(
                    check_document,
                    bootstrap_database_path=self._managed.bootstrap_database_path,
                )
            else:
                runtime = load_runtime_configuration(check_document)
            progress.complete("runtime.load")
            created_storages = runtime.create_storages(storage_ids=set(selected_ids))
            progress.complete("storage.construct")
            local_storages = {
                storage_id: ReadOnlyStorageGuard(created_storages[storage_id])
                for storage_id in selected_ids
                if storage_id in created_storages
            }
            for storage_id in selected_ids:
                if storage_id not in local_storages:
                    raise _SetupCheckFailure(
                        "invalid_configuration", "Local Storage adapter was not created"
                    )
            source_path = self._join_relative(
                local_storages[str(selected_resource["storageId"])],
                str(selected_resource.get("storagePath", "")),
            )
            destination_path = self._join_relative(
                local_storages[str(selected_media["storageId"])],
                str(selected_media.get("rootPath", "")),
            )
            source_path = self._evidence_path(source_path, "source")
            destination_path = self._evidence_path(destination_path, "destination")
            progress.paths(source=source_path, destination=destination_path)
            self._check_path(
                local_storages[str(selected_resource["storageId"])],
                source_path,
                label="source",
                progress=progress,
            )
            self._check_path(
                local_storages[str(selected_media["storageId"])],
                destination_path,
                label="destination",
                progress=progress,
            )
            return self._progress_evidence(
                revision,
                actor=actor,
                progress=progress,
                started=started,
                status=ConfigurationSetupCheckStatus.PASSED,
                next_action="review the diff and activate this Draft",
            )
        except _SetupCheckFailure as error:
            return self._progress_evidence(
                revision,
                actor=actor,
                progress=progress,
                started=started,
                status=ConfigurationSetupCheckStatus.FAILED,
                failure_category=error.category,
                message=error.message,
                next_action="correct the Draft and validate/check it again",
            )
        except StorageError as error:
            category = {
                StorageErrorCode.NOT_FOUND: "missing_path",
                StorageErrorCode.PERMISSION_DENIED: "permission_denied",
                StorageErrorCode.TIMEOUT: "timeout",
                StorageErrorCode.CONNECTION_FAILED: "unavailable",
                StorageErrorCode.CONNECTION_LOST: "unavailable",
                StorageErrorCode.INVALID_PATH: "invalid_path",
                StorageErrorCode.PATH_TRAVERSAL: "invalid_path",
            }.get(error.code, "unavailable")
            return self._progress_evidence(
                revision,
                actor=actor,
                progress=progress,
                started=started,
                status=ConfigurationSetupCheckStatus.FAILED,
                failure_category=category,
                message="Local setup check could not access the configured path",
                next_action="correct the path or permissions and run the check again",
            )
        except ReadOnlyStorageMutationError:
            return self._progress_evidence(
                revision,
                actor=actor,
                progress=progress,
                started=started,
                status=ConfigurationSetupCheckStatus.FAILED,
                failure_category="read_only_violation",
                message="Local setup check attempted a forbidden Storage mutation",
                next_action="do not activate; inspect the setup-check implementation",
            )
        except Exception:
            return self._progress_evidence(
                revision,
                actor=actor,
                progress=progress,
                started=started,
                status=ConfigurationSetupCheckStatus.FAILED,
                failure_category="unavailable",
                message="Local setup check failed (details redacted)",
                next_action="inspect the paths and run the check again",
            )

    @staticmethod
    def _select_libraries(
        document: Mapping[str, object], resource_id: str | None, media_id: str | None
    ) -> tuple[dict[str, object], dict[str, object]]:
        resources = canonical_objects(document, "resourceLibraries")
        media = canonical_objects(document, "mediaLibraries")
        resources = [item for item in resources if item.get("enabled", True)]
        media = [item for item in media if item.get("enabled", True)]
        if resource_id is not None:
            resources = [item for item in resources if item.get("id") == resource_id]
        if media_id is not None:
            media = [item for item in media if item.get("id") == media_id]
        if len(resources) != 1 or len(media) != 1:
            raise _SetupCheckFailure(
                "invalid_configuration",
                "select exactly one enabled ResourceLibrary and MediaLibrary for the Local check",
            )
        return resources[0], media[0]

    @staticmethod
    def _join_relative(storage: object, relative: str) -> str:
        # LocalStorage performs the authoritative root confinement check; this
        # call only creates the Storage-relative input accepted by its API.
        return relative or ""

    @staticmethod
    def _evidence_path(path: str, label: str) -> str:
        if "\x00" in path or len(path) > CONFIGURATION_SETUP_CHECK_PATH_LIMIT:
            raise _SetupCheckFailure(
                "invalid_path",
                f"configured Local {label} root is too long or unsafe for setup evidence",
            )
        return path

    @staticmethod
    def _check_path(
        storage: object,
        path: str,
        *,
        label: str,
        progress: _SetupCheckProgress,
    ) -> None:
        exists = storage.exists(path)
        progress.complete(f"{label}.exists")
        if not exists:
            raise _SetupCheckFailure("missing_path", "configured Local root does not exist")
        entry = storage.stat(path)
        progress.complete(f"{label}.stat")
        if not entry.is_directory:
            raise _SetupCheckFailure("invalid_path", "configured Local root is not a directory")

    @classmethod
    def _progress_evidence(
        cls,
        revision: ManagedConfigurationRevision,
        *,
        actor: str,
        progress: _SetupCheckProgress,
        started: float,
        status: ConfigurationSetupCheckStatus,
        resource_library_id: str | None = None,
        media_library_id: str | None = None,
        failure_category: str | None = None,
        message: str | None = None,
        next_action: str | None = None,
    ) -> LocalSetupCheckEvidence:
        snapshot = progress.snapshot()
        return cls._evidence(
            revision,
            actor=actor,
            status=status,
            storage_ids=snapshot.storage_ids,
            resource_library_id=snapshot.resource_library_id or resource_library_id,
            media_library_id=snapshot.media_library_id or media_library_id,
            source_path=snapshot.source_path,
            destination_path=snapshot.destination_path,
            operations=snapshot.operations,
            duration_ms=_duration_ms(started),
            failure_category=failure_category,
            message=message,
            next_action=next_action,
        )

    @staticmethod
    def _evidence(
        revision: ManagedConfigurationRevision,
        *,
        actor: str,
        status: ConfigurationSetupCheckStatus,
        storage_ids: tuple[str, ...],
        resource_library_id: str | None,
        media_library_id: str | None,
        source_path: str | None,
        destination_path: str | None,
        operations: tuple[str, ...],
        duration_ms: int,
        failure_category: str | None = None,
        message: str | None = None,
        next_action: str | None = None,
    ) -> LocalSetupCheckEvidence:
        return LocalSetupCheckEvidence(
            revision.revision_id,
            revision.version,
            revision.digest,
            status,
            datetime.now(UTC),
            actor,
            storage_ids,
            resource_library_id,
            media_library_id,
            source_path,
            destination_path,
            operations,
            duration_ms,
            failure_category,
            message,
            next_action,
        )


class _ReadOnlyStorageCheck(ReadOnlyStorageGuard):
    """Record bounded read evidence while keeping every mutator behind a guard."""

    _MAX_RECORDED_OPERATIONS = 32

    def __init__(self, storage) -> None:
        super().__init__(storage)
        self.attempted_operations: list[str] = []
        self.read_operations: list[str] = []
        self.last_storage_error: StorageError | None = None

    @property
    def capabilities(self) -> StorageCapabilities:
        # A configured read-only intent is stronger than any adapter declaration.
        if self._storage.read_only:
            return StorageCapabilities()
        return self._storage.capabilities

    def _read(self, operation: str, callback):
        label = f"{operation}:root"
        if len(self.attempted_operations) < self._MAX_RECORDED_OPERATIONS:
            self.attempted_operations.append(label)
        try:
            value = callback()
        except StorageError as error:
            self.last_storage_error = error
            raise
        if len(self.read_operations) < self._MAX_RECORDED_OPERATIONS:
            self.read_operations.append(label)
        return value

    def list(self, path: str):
        return self._read("list", lambda: self._storage.list(path))

    def stat(self, path: str):
        return self._read("stat", lambda: self._storage.stat(path))

    def exists(self, path: str) -> bool:
        return self._read("exists", lambda: self._storage.exists(path))

    def read(self, path: str):
        return self._read("read", lambda: self._storage.read(path))


@dataclass(frozen=True)
class _SetupCheckProgressSnapshot:
    storage_ids: tuple[str, ...]
    resource_library_id: str | None
    media_library_id: str | None
    source_path: str | None
    destination_path: str | None
    operations: tuple[str, ...]


class _SetupCheckProgress:
    def __init__(self) -> None:
        self._lock = Lock()
        self._storage_ids: tuple[str, ...] = ()
        self._resource_library_id: str | None = None
        self._media_library_id: str | None = None
        self._source_path: str | None = None
        self._destination_path: str | None = None
        self._operations: list[str] = []

    def select(
        self,
        *,
        storage_ids: tuple[str, ...],
        resource_library_id: str,
        media_library_id: str,
    ) -> None:
        with self._lock:
            self._storage_ids = storage_ids
            self._resource_library_id = resource_library_id
            self._media_library_id = media_library_id

    def paths(self, *, source: str, destination: str) -> None:
        with self._lock:
            self._source_path = source
            self._destination_path = destination

    def complete(self, operation: str) -> None:
        with self._lock:
            self._operations.append(operation)

    def snapshot(self) -> _SetupCheckProgressSnapshot:
        with self._lock:
            return _SetupCheckProgressSnapshot(
                self._storage_ids,
                self._resource_library_id,
                self._media_library_id,
                self._source_path,
                self._destination_path,
                tuple(self._operations),
            )


class SetupCheckLease:
    """Release one capacity slot after work and response persistence both finish."""

    def __init__(self, release: Callable[[], None]) -> None:
        self._release = release
        self._lock = Lock()
        self._worker_done = False
        self._response_done = False
        self._released = False

    def worker_finished(self) -> None:
        self._finish(worker=True)

    def response_finished(self) -> None:
        self._finish(worker=False)

    def _finish(self, *, worker: bool) -> None:
        release = False
        with self._lock:
            if worker:
                self._worker_done = True
            else:
                self._response_done = True
            if self._worker_done and self._response_done and not self._released:
                self._released = True
                release = True
        if release:
            self._release()


@dataclass(frozen=True)
class _StorageCheckProgressSnapshot:
    storage_id: str
    storage_type: str
    read_only: bool
    capabilities: dict[str, bool]
    operations: tuple[str, ...]
    attempted_operations: tuple[str, ...]
    secret_readiness: tuple[dict[str, str], ...]


class _StorageCheckProgress:
    def __init__(
        self,
        *,
        storage_id: str,
        storage_type: str,
        read_only: bool,
        secret_readiness: tuple[dict[str, str], ...],
    ) -> None:
        self._lock = Lock()
        self.storage_id = storage_id
        self.storage_type = storage_type
        self.read_only = read_only
        self.capabilities = {key: False for key in StorageSetupCheckEvidence.CAPABILITY_FIELDS}
        self.operations: list[str] = []
        self.attempted_operations: list[str] = []
        self.secret_readiness = secret_readiness

    def record(self, guarded: _ReadOnlyStorageCheck) -> None:
        with self._lock:
            self.operations = list(guarded.read_operations)
            self.attempted_operations = list(guarded.attempted_operations)

    def snapshot(self) -> _StorageCheckProgressSnapshot:
        with self._lock:
            return _StorageCheckProgressSnapshot(
                self.storage_id,
                self.storage_type,
                self.read_only,
                dict(self.capabilities),
                tuple(self.operations),
                tuple(self.attempted_operations),
                tuple(dict(entry) for entry in self.secret_readiness),
            )


class _StorageCheckFailure(RuntimeError):
    def __init__(self, category: str) -> None:
        super().__init__(category)
        self.category = category


class _SetupCheckFailure(RuntimeError):
    def __init__(self, category: str, message: str) -> None:
        super().__init__(message)
        self.category = category
        self.message = message


def _duration_ms(started: float) -> int:
    return max(0, min(86_400_000, int((time.monotonic() - started) * 1000)))


def storage_check_document(
    revision: ManagedConfigurationRevision,
    evidence: StorageSetupCheckEvidence,
) -> dict[str, object]:
    value = evidence.document()
    current_storage = next(
        (
            item
            for item in canonical_objects(revision.document, "storages")
            if item.get("id") == evidence.storage_id
        ),
        None,
    )
    stale_reason = None
    if current_storage is None:
        stale_reason = "storage_missing"
    elif current_storage.get("enabled", True) is False:
        stale_reason = "storage_disabled"
    elif (
        evidence.revision_version != revision.version or evidence.revision_digest != revision.digest
    ):
        stale_reason = "revision_changed"
    else:
        current_type = str(current_storage.get("type", "")).lower()
        current_readiness = tuple(
            dict(entry)
            for entry in storage_secret_readiness(current_type, storage_options(current_storage))
        )
        if current_readiness != evidence.secret_readiness:
            stale_reason = "secret_readiness_changed"
    value["stale"] = stale_reason is not None
    value["current"] = stale_reason is None
    value["staleReason"] = stale_reason
    return value
