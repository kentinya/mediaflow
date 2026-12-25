"""Own the API's immutable configuration-derived runtime binding."""

from __future__ import annotations

import threading
from dataclasses import dataclass, replace
from datetime import UTC, datetime

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.notification_delivery import DELIVERY_LEASE_DEFAULT_SECONDS
from mediaflow.application.storage_browser import RuntimeFilesBrowserService
from mediaflow.domain.configuration_management import (
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ResourceLibrarySaveError,
    RuntimeSnapshotUnavailable,
)


@dataclass(frozen=True)
class ApiRuntimeBinding:
    """One immutable set of config-derived API behavior and its snapshot pin."""

    snapshot_id: str | None
    snapshot_digest: str | None
    maximum_active_jobs: int
    system_status: object | None
    metadata_policies: tuple
    files_browser: RuntimeFilesBrowserService | None = None
    runtime_settings: dict[str, object] | None = None
    # The saved definitions from this exact Active revision.
    automation_task_definitions: tuple = ()


class ApiRuntime:
    def __init__(
        self,
        configuration_service: ManagedConfigurationService | None,
        *,
        storage_adapters: dict,
        storage_browser_cursor_secret: bytes | str | None,
        maximum_active_jobs_override: int | None,
        initial_maximum_active_jobs: int,
        snapshot_id: str | None,
        snapshot_digest: str | None,
        system_status: object | None,
        metadata_policies: tuple,
    ) -> None:
        self._configuration_service = configuration_service
        self._storage_adapters = storage_adapters
        self._storage_browser_cursor_secret = storage_browser_cursor_secret
        self._maximum_active_jobs_override = maximum_active_jobs_override
        self.lock = threading.RLock()
        self.binding = self.build_binding(
            snapshot_id=snapshot_id,
            snapshot_digest=snapshot_digest,
            maximum_active_jobs=(
                initial_maximum_active_jobs
                if maximum_active_jobs_override is None
                else maximum_active_jobs_override
            ),
            system_status=system_status,
            metadata_policies=metadata_policies,
        )

    def prepare(self, revision: ManagedConfigurationRevision) -> ApiRuntimeBinding:
        """Build a candidate runtime binding before publishing its Active pointer."""

        if self._configuration_service is None:
            return self.binding
        from mediaflow.infrastructure.configuration_snapshot import build_configuration_snapshot
        from mediaflow.infrastructure.runtime_configuration import (
            load_managed_runtime_configuration,
            with_managed_snapshot,
        )

        try:
            self._configuration_service.verify_integrity(revision)
            runtime = with_managed_snapshot(
                load_managed_runtime_configuration(
                    revision.document,
                    bootstrap_database_path=(
                        self._configuration_service.bootstrap_database_path
                        or getattr(
                            getattr(self._configuration_service, "_repository", None),
                            "database_path",
                            "",
                        )
                    ),
                ),
                snapshot_id=revision.revision_id,
                digest=revision.digest,
                version=revision.version,
            )
            system_status = build_configuration_snapshot(runtime)
            maximum_active_jobs = (
                self._maximum_active_jobs_override
                if self._maximum_active_jobs_override is not None
                else runtime.automation_maximum_active_jobs
            )
            # The repository will assign the persisted ACTIVE status after this
            # callback.  RuntimeFilesBrowserService still needs the exact
            # immutable identity and an Active lifecycle marker during preflight.
            runtime_revision = replace(
                revision,
                status=ManagedConfigurationStatus.ACTIVE,
                activated_at=revision.activated_at or datetime.now(UTC),
            )
            return self.build_binding(
                snapshot_id=revision.revision_id,
                snapshot_digest=revision.digest,
                maximum_active_jobs=maximum_active_jobs,
                system_status=system_status,
                metadata_policies=runtime.strategy.metadata_policies,
                runtime_revision=runtime_revision,
                runtime_configuration=runtime,
            )
        except ResourceLibrarySaveError:
            raise
        except Exception as error:
            raise ResourceLibrarySaveError(
                "resource_library_runtime_failed",
                "the successor configuration could not be bound to the runtime; the previous "
                "Active remains in use",
                status=503,
                revision_id=getattr(revision, "revision_id", None),
                durable_state="active_preserved",
                side_effects="none",
                next_action="correct the runtime configuration, refresh, and retry Save",
            ) from error

    def adopt(self, binding: ApiRuntimeBinding) -> None:
        self.binding = binding

    def refresh(self) -> ApiRuntimeBinding:
        with self.lock:
            return self.refresh_locked()

    def refresh_locked(self) -> ApiRuntimeBinding:
        if self._configuration_service is None:
            return self.binding
        active = self._configuration_service.active()
        if active is None and self._configuration_service.has_managed_activation():
            marker = self._configuration_service.last_known_active()
            raise RuntimeSnapshotUnavailable(
                "managed Active configuration is unavailable; runtime is fail-closed",
                revision_id=marker.get("revisionId") if marker else None,
                version=(marker.get("revisionSequence", marker.get("version")) if marker else None),
                digest=marker.get("digest") if marker else None,
                reason="active_missing",
            )
        runtime = None
        refreshed_status = None
        if active is not None:
            self._configuration_service.verify_integrity(active)
            from mediaflow.infrastructure.configuration_snapshot import build_configuration_snapshot
            from mediaflow.infrastructure.runtime_configuration import with_managed_snapshot

            try:
                runtime = with_managed_snapshot(
                    self._configuration_service.load_published_runtime(active.document),
                    snapshot_id=active.revision_id,
                    digest=active.digest,
                    version=active.version,
                )
                refreshed_status = build_configuration_snapshot(runtime)
            except Exception as error:
                raise RuntimeSnapshotUnavailable(
                    f"managed Active configuration {active.revision_id!r} is unavailable: "
                    f"{type(error).__name__}",
                    revision_id=active.revision_id,
                    version=active.revision_sequence,
                    digest=active.digest,
                    reason="runtime_invalid",
                ) from error
        snapshot_id = active.revision_id if active else None
        digest = active.digest if active else None
        current = self.binding
        if (
            snapshot_id == current.snapshot_id
            and digest == current.snapshot_digest
            and (runtime is None or (current.files_browser is not None))
        ):
            return current
        if runtime is None or refreshed_status is None:
            return current
        if snapshot_id != current.snapshot_id:
            self._maximum_active_jobs_override = None
        # Construct every config-derived behavior before publishing one pointer.
        # A request captures this immutable binding and cannot combine a new pin
        # with admission or execute settings retained from the previous Active.
        candidate = self.build_binding(
            snapshot_id=snapshot_id,
            snapshot_digest=digest,
            maximum_active_jobs=(
                self._maximum_active_jobs_override
                if self._maximum_active_jobs_override is not None
                else runtime.automation_maximum_active_jobs
            ),
            system_status=refreshed_status,
            metadata_policies=runtime.strategy.metadata_policies,
            runtime_revision=active,
            runtime_configuration=runtime,
        )
        self.adopt(candidate)
        return candidate

    def build_binding(
        self,
        *,
        snapshot_id: str | None,
        snapshot_digest: str | None,
        maximum_active_jobs: int,
        system_status,
        metadata_policies: tuple,
        runtime_revision=None,
        runtime_configuration=None,
    ) -> ApiRuntimeBinding:
        files_browser = None
        if runtime_revision is not None and runtime_configuration is not None:
            files_browser = RuntimeFilesBrowserService(
                self._configuration_service,
                active_revision=runtime_revision,
                runtime_configuration=runtime_configuration,
                storage_adapters=self._storage_adapters,
                cursor_secret=self._storage_browser_cursor_secret,
            )
        runtime_settings = None
        if runtime_configuration is not None:
            retry = runtime_configuration.workflow_retry_policy
            runtime_settings = {
                "snapshotId": snapshot_id,
                "digest": snapshot_digest,
                "settings": {
                    "timezone": runtime_configuration.timezone,
                    "automation.workerPollSeconds": runtime_configuration.worker_poll_seconds,
                    "automation.schedulerPollSeconds": (
                        runtime_configuration.scheduler_poll_seconds
                    ),
                    "automation.maximumActiveJobs": (
                        runtime_configuration.automation_maximum_active_jobs
                    ),
                    "automation.maximumFilesPerRun": (
                        runtime_configuration.automation_maximum_files_per_run
                    ),
                    "operationalLogging.enabled": runtime_configuration.operational_logging_enabled,
                    "operationalLogging.minimumLevel": (
                        runtime_configuration.operational_logging_minimum_level.name
                    ),
                    "operationalLogging.retentionDays": (
                        runtime_configuration.operational_logging_retention_days
                    ),
                    "operationalLogging.maximumRecords": (
                        runtime_configuration.operational_logging_maximum_records
                    ),
                    "workflowRetry.enabled": retry.enabled,
                    "workflowRetry.maxAttempts": retry.max_attempts,
                    "workflowRetry.baseDelaySeconds": retry.base_delay_seconds,
                    "workflowRetry.maxDelaySeconds": retry.max_delay_seconds,
                    "workflowRetry.jitterRatio": retry.jitter_ratio,
                    "notifications.pollSeconds": runtime_configuration.notification_poll_seconds,
                    "notifications.deliveryLeaseSeconds": (
                        runtime_configuration.notification_delivery_lease_seconds
                    ),
                },
            }
        return ApiRuntimeBinding(
            snapshot_id,
            snapshot_digest,
            maximum_active_jobs,
            system_status,
            tuple(metadata_policies),
            files_browser,
            runtime_settings,
            tuple(getattr(runtime_configuration, "automation_task_definitions", ())),
        )

    def delivery_lease_seconds(self) -> float:
        """Return the signed delivery lease window used for staleness evidence.

        Prefer the lease actually consumed by the Notification Worker from the
        current managed Active runtime configuration; fall back to the shared
        domain default when no Active runtime snapshot is available to this
        surface (for example the management-only harness).
        """

        settings = self.binding.runtime_settings
        if isinstance(settings, dict):
            value = settings.get("settings", {}).get("notifications.deliveryLeaseSeconds")
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return float(value)
        return DELIVERY_LEASE_DEFAULT_SECONDS
