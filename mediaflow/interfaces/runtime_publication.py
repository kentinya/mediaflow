"""Coordinate checked configuration publication with the API runtime binding."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationActivationConflict,
    ConfigurationObjectKind,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ResourceLibrarySaveError,
    RulesWorkspaceSaveError,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.system_settings import SystemSettings
from mediaflow.interfaces.api_runtime import ApiRuntime, ApiRuntimeBinding

PublishSettings = Callable[[Callable[[object], None]], SystemSettings]
PublishSuccessor = Callable[
    [Callable[[ManagedConfigurationRevision], None]], ManagedConfigurationRevision
]
BindingPreparationError = Callable[[ManagedConfigurationRevision], Exception]


class RuntimePublication:
    """Prepare and adopt checked successors with a single API runtime lock."""

    def __init__(self, runtime: ApiRuntime) -> None:
        self._runtime = runtime

    def publish_settings(self, publish: PublishSettings) -> SystemSettings:
        prepared: list[ApiRuntimeBinding] = []
        with self._runtime.lock:
            try:
                settings = publish(
                    lambda revision: prepared.append(self._runtime.prepare(revision))
                )
            except (ConfigurationActivationConflict, ConfigurationVersionConflict):
                self._runtime.refresh_locked()
                raise
            if len(prepared) != 1:
                raise ResourceLibrarySaveError(
                    "resource_library_runtime_failed",
                    "the successor runtime binding was not prepared; the previous Active "
                    "remains in use",
                    status=503,
                    durable_state="active_preserved",
                    side_effects="none; no candidate revision was persisted",
                    next_action="correct the runtime configuration, then apply again",
                )
            self._runtime.adopt(prepared[0])
        return settings

    def publish_document(self, publish: PublishSuccessor) -> ManagedConfigurationRevision:
        prepared: list[ApiRuntimeBinding] = []
        with self._runtime.lock:
            revision = publish(lambda candidate: prepared.append(self._runtime.prepare(candidate)))
            if len(prepared) != 1:
                raise RuntimeSnapshotUnavailable(
                    "the replacement runtime binding was not prepared; no Active was published",
                    reason="runtime_unavailable",
                )
            self._runtime.adopt(prepared[0])
        return revision

    def publish_object(
        self,
        objects: ConfigurationObjectService,
        kind: ConfigurationObjectKind,
        *,
        on_prepared: Callable[[], None] | None = None,
        **kwargs,
    ) -> ManagedConfigurationRevision:
        if kind not in ConfigurationObjectService.LOCAL_PUBLICATION_KINDS:
            return objects.publish_object(kind, **kwargs)

        def publish(
            before_publish: Callable[[ManagedConfigurationRevision], None],
        ) -> ManagedConfigurationRevision:
            def prepare(revision: ManagedConfigurationRevision) -> None:
                before_publish(revision)
                if on_prepared is not None:
                    on_prepared()

            return objects.publish_object(kind, **kwargs, before_publish=prepare)

        return self._publish(publish)

    def publish_automation(
        self, publish: PublishSuccessor, object_id: str | None
    ) -> ManagedConfigurationRevision:
        def preparation_error(
            _revision: ManagedConfigurationRevision,
        ) -> AutomationDefinitionSaveError:
            return AutomationDefinitionSaveError(
                "automation_definition_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                definition_id=object_id,
                stage="activate",
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry",
            )

        return self._publish(
            publish,
            prepare_binding=self._prepare_automation,
            preparation_error=preparation_error,
        )

    def publish_rules(
        self, publish: PublishSuccessor, family: str | None, object_id: str | None
    ) -> ManagedConfigurationRevision:
        def preparation_error(_revision: ManagedConfigurationRevision) -> RulesWorkspaceSaveError:
            return RulesWorkspaceSaveError(
                "rules_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                object_kind=family,
                object_id=object_id,
                stage="activate",
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry Save",
            )

        return self._publish(
            publish,
            prepare_binding=self._prepare_rules,
            preparation_error=preparation_error if family is not None else None,
        )

    def publish_library(
        self, publish: PublishSuccessor, preparation_error: BindingPreparationError
    ) -> ManagedConfigurationRevision:
        return self._publish(
            publish,
            preparation_error=preparation_error,
        )

    def publish_storage(
        self, publish: PublishSuccessor, *, refresh_on_conflict: bool
    ) -> ManagedConfigurationRevision:
        return self._publish(
            publish,
            prepare_binding=self._prepare_storage,
            refresh_on_conflict=refresh_on_conflict,
        )

    def _prepare_automation(self, revision: ManagedConfigurationRevision) -> ApiRuntimeBinding:
        """Bind the Automation successor to runtime, or fail with its own code."""

        try:
            return self._runtime.prepare(revision)
        except ResourceLibrarySaveError as error:
            if error.code != "resource_library_runtime_failed":
                raise
            raise AutomationDefinitionSaveError(
                "automation_definition_runtime_failed",
                str(error),
                status=error.status,
                revision_id=error.revision_id,
                durable_state=error.durable_state,
                side_effects=error.side_effects,
                retry_safe=error.retry_safe,
                next_action=error.next_action,
            ) from error

    def _prepare_rules(self, revision: ManagedConfigurationRevision) -> ApiRuntimeBinding:
        """Bind the rules successor to runtime, or fail with its own code."""

        try:
            return self._runtime.prepare(revision)
        except ResourceLibrarySaveError as error:
            if error.code != "resource_library_runtime_failed":
                raise
            raise RulesWorkspaceSaveError(
                "rules_runtime_failed",
                str(error),
                status=error.status,
                stage="bind",
                revision_id=error.revision_id,
                durable_state=error.durable_state,
                side_effects=error.side_effects,
                retry_safe=error.retry_safe,
                next_action=error.next_action,
            ) from error

    def _prepare_storage(self, revision: ManagedConfigurationRevision) -> ApiRuntimeBinding:
        """Bind the Storage Save successor to runtime, or fail with its own code.

        The shared runtime-binding preparation is authoritative; only the
        bounded failure identity differs, so a Storage Save runtime error
        reports `storage_runtime_failed` instead of borrowing the
        ResourceLibrary code family.
        """

        try:
            return self._runtime.prepare(revision)
        except ResourceLibrarySaveError as error:
            if error.code != "resource_library_runtime_failed":
                raise
            raise ResourceLibrarySaveError(
                "storage_runtime_failed",
                str(error),
                status=error.status,
                revision_id=error.revision_id,
                durable_state=error.durable_state,
                side_effects=error.side_effects,
                retry_safe=error.retry_safe,
                next_action=error.next_action,
            ) from error

    def _publish(
        self,
        publish: PublishSuccessor,
        *,
        prepare_binding: Callable[[ManagedConfigurationRevision], ApiRuntimeBinding] | None = None,
        preparation_error: BindingPreparationError | None = None,
        refresh_on_conflict: bool = True,
    ) -> ManagedConfigurationRevision:
        prepared: list[ApiRuntimeBinding] = []
        build_candidate = prepare_binding if prepare_binding is not None else self._runtime.prepare

        def prepare(revision: ManagedConfigurationRevision) -> None:
            prepared.append(build_candidate(revision))

        with self._runtime.lock:
            self._runtime.refresh_locked()
            try:
                revision = publish(prepare)
            except (ConfigurationActivationConflict, ConfigurationVersionConflict):
                if refresh_on_conflict:
                    self._runtime.refresh_locked()
                raise
            if preparation_error is not None and len(prepared) != 1:
                raise preparation_error(revision)
            self._runtime.adopt(prepared[0])
        return revision
