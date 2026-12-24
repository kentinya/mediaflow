"""Assemble the organizing services shared by Files, Tasks and Automation."""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING

from mediaflow.application.automation_run_once import AutomationRunOnceService
from mediaflow.application.manual_organize import ManualOrganizeIntentService
from mediaflow.application.manual_organize_execution import ManualOrganizeExecutionService
from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
from mediaflow.application.manual_recovery_continuation import ManualRecoveryContinuationService
from mediaflow.application.manual_task_continuation import ManualTaskContinuationService
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.application.processing_checkpoint import ProcessingCheckpointService
from mediaflow.application.recovery_admission import RecoveryAdmissionService
from mediaflow.application.task_item_recovery import TaskItemRecoveryService
from mediaflow.application.task_scheduling import TaskSchedulingService

if TYPE_CHECKING:
    from mediaflow.application.configuration_snapshot import ManagedConfigurationService
    from mediaflow.domain.storage import Storage
    from mediaflow.domain.unattended_execution import CurrentPermissionAuthority
    from mediaflow.infrastructure.runtime_configuration import RuntimeConfiguration


class OrganizingPreparation:
    """Share discovery and analysis between Files and definition-bound Run once."""

    def __init__(
        self,
        repository,
        *,
        configuration_service: ManagedConfigurationService | None,
        metadata_provider_registry_factory,
        storage_adapters: dict[str, Storage],
        run_once_authority_factory: Callable[[], CurrentPermissionAuthority],
        intents: ManualOrganizeIntentService | None,
        previews: ManualOrganizePreviewService | None,
        discovery: MediaDiscoveryService | None,
        run_once: AutomationRunOnceService | None,
    ) -> None:
        def storage_factory(
            runtime: RuntimeConfiguration, storage_ids: set[str]
        ) -> dict[str, Storage]:
            return runtime.create_storages(external=storage_adapters, storage_ids=storage_ids)

        self.intents = intents
        if self.intents is None and configuration_service is not None:
            self.intents = ManualOrganizeIntentService(
                repository, configuration_service, storage_factory=storage_factory
            )
        self.previews = previews
        if self.previews is None and self.intents is not None:
            self.previews = ManualOrganizePreviewService(
                repository,
                self.intents,
                configuration_service=configuration_service,
                metadata_provider_registry_factory=metadata_provider_registry_factory,
            )
        self.discovery = discovery
        if self.discovery is None and self.intents is not None:
            self.discovery = MediaDiscoveryService(
                repository,
                self.intents,
                configuration_service=configuration_service,
                preview_service=self.previews,
                storage_factory=storage_factory,
            )
        self.run_once = run_once
        if self.run_once is None and self.discovery is not None and self.previews is not None:
            self.run_once = AutomationRunOnceService(
                self.discovery,
                self.previews,
                repository=repository,
                configuration_service=configuration_service,
            )
        if self.run_once is not None:
            binder = getattr(self.run_once, "bind_execution_authority", None)
            if callable(binder):
                binder(repository, configuration_service, run_once_authority_factory())


class OrganizingTaskServices:
    """Share checkpoints and admission capacity across execution and recovery."""

    def __init__(
        self,
        repository,
        preparation: OrganizingPreparation,
        *,
        configuration_service: ManagedConfigurationService | None,
        metadata_provider_registry_factory,
        recovery_snapshot_validator: Callable[[str, str], None] | None,
        scheduling_capacity: Callable[[], int],
        execution: ManualOrganizeExecutionService | None,
        recovery: ManualRecoveryContinuationService | None,
    ) -> None:
        snapshot_validator = (
            configuration_service.validate_runtime_snapshot
            if configuration_service is not None
            else recovery_snapshot_validator
        )
        self.checkpoints = ProcessingCheckpointService(
            repository, snapshot_validator=snapshot_validator
        )
        self.continuation = ManualTaskContinuationService(
            repository,
            preparation.discovery,
            checkpoint_service=self.checkpoints,
            scheduling=lambda: TaskSchedulingService(repository, capacity=scheduling_capacity()),
        )
        self.item_recovery = TaskItemRecoveryService(
            repository,
            checkpoint_service=self.checkpoints,
            configuration_service=configuration_service,
            metadata_provider_registry_factory=metadata_provider_registry_factory,
        )
        self.execution = execution
        if self.execution is None and preparation.previews is not None:
            self.execution = ManualOrganizeExecutionService(
                repository,
                preparation.previews,
                preparation.intents,
                checkpoint_service=self.checkpoints,
            )
        if self.execution is not None:
            # Admission reads the current capacity while the reviewed summary keeps its pin.
            binder = getattr(self.execution, "bind_scheduling_capacity", None)
            if callable(binder):
                binder(scheduling_capacity)
        self.recovery = recovery
        if (
            self.recovery is None
            and preparation.intents is not None
            and preparation.previews is not None
            and self.execution is not None
        ):
            self.recovery = ManualRecoveryContinuationService(
                repository,
                intent_service=preparation.intents,
                preview_service=preparation.previews,
                execution_service=self.execution,
                checkpoint_service=self.checkpoints,
            )
        self.recovery_admission = RecoveryAdmissionService(
            repository, snapshot_validator=snapshot_validator, checkpoint_service=self.checkpoints
        )
