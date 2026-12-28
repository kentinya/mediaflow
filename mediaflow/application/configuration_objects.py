from __future__ import annotations

import copy
import os
from collections.abc import Callable, Mapping
from threading import RLock
from typing import TYPE_CHECKING

from mediaflow.application.configuration_destination_analysis import (
    ConfigurationDestinationAnalysisMixin,
)
from mediaflow.application.configuration_diagnostics import (
    DEFAULT_SETUP_CHECK_TIMEOUT_SECONDS,
    ConfigurationDiagnostics,
    _TransientEvidenceCollector,
    storage_check_document,
)
from mediaflow.application.configuration_library_objects import (
    ConfigurationLibraryMixin,
)
from mediaflow.application.configuration_object_normalization import (
    ConfigurationObjectNormalization,
)
from mediaflow.application.configuration_policy_analysis import ConfigurationPolicyAnalysisMixin
from mediaflow.application.configuration_rules_inventory import ConfigurationRulesInventory
from mediaflow.application.configuration_snapshot import (
    ManagedConfigurationService,
)
from mediaflow.application.configuration_storage_objects import ConfigurationStorageMixin
from mediaflow.application.configuration_values import (
    canonical_objects,
    storage_options,
    storage_secret_readiness,
)
from mediaflow.application.storage_browser import StorageBrowserService
from mediaflow.domain.automation import AutomationTaskDefinition
from mediaflow.domain.configuration_input import reject_retired_system_paths
from mediaflow.domain.configuration_integrity import canonical_document_digest
from mediaflow.domain.configuration_management import (
    CONFIGURATION_REFERENCE_EVIDENCE_LIMIT,
    ConfigurationActivationConflict,
    ConfigurationDestinationPrecheckStatus,
    ConfigurationObjectKind,
    ConfigurationObjectReferenced,
    ConfigurationReferenceEvidence,
    ConfigurationReferenceItem,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
    ConfigurationVersionConflict,
    DestinationPrecheckEvidence,
    LocalSetupCheckEvidence,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ManagedDocumentRedactor,
    RecognitionStrategyTestEvidence,
    RuntimeSnapshotUnavailable,
    StorageSetupCheckEvidence,
)
from mediaflow.domain.notification import (
    accepted_webhook_definition,
    redact_webhook_url_value,
)
from mediaflow.domain.recognition import (
    AtomicCondition,
    ConditionField,
    RecognitionCondition,
)
from mediaflow.infrastructure.strategy_user_configuration import (
    parse_recognition_condition,
)

if TYPE_CHECKING:
    from mediaflow.application.metadata import MetadataProviderRegistry


def __getattr__(name: str) -> object:
    """Resolve the preserved Provider test double without a static class binding."""

    if name == "MetadataProviderRegistry":
        from mediaflow.application.metadata import MetadataProviderRegistry

        return MetadataProviderRegistry
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


class CandidateValidationFailed(ValueError):
    """A composed configuration candidate failed managed validation.

    The message and validation detail stay server-side: the operator answer and
    the retained receipt carry only this bounded classification, never the raw
    field values a validator rejected.
    """


class WebhookIdentifierInUse(ValueError):
    """The current publication baseline already contains the requested Webhook ID."""


class WebhookDefinitionRemoved(LookupError):
    """A copy/edit target no longer exists in the publication baseline.

    The operator submitted a form that was validated against the exact Active
    the card read. A target that has since left that baseline is a known,
    non-mutating refusal: nothing was written and the served Active is intact.
    It is distinct from an ordinary missing read, where no submission happened.
    """


class ConfigurationObjectService(
    ConfigurationObjectNormalization,
    ConfigurationLibraryMixin,
    ConfigurationStorageMixin,
    ConfigurationPolicyAnalysisMixin,
    ConfigurationDestinationAnalysisMixin,
):
    """Apply managed configuration object commands and publish exact successors."""

    def __init__(
        self,
        managed: ManagedConfigurationService,
        *,
        setup_check_timeout_seconds: float = DEFAULT_SETUP_CHECK_TIMEOUT_SECONDS,
        metadata_provider_registry_factory: (
            Callable[[tuple[str, ...]], MetadataProviderRegistry] | None
        ) = None,
        storage_adapters: Mapping[str, object] | None = None,
        storage_browser_cursor_secret: bytes | str | None = None,
    ) -> None:
        self._storage_adapters = dict(storage_adapters or {})
        self._diagnostics = ConfigurationDiagnostics(
            managed,
            self._storage_adapters,
            self._save_evidence,
            timeout_seconds=setup_check_timeout_seconds,
        )
        self._managed = managed
        self._rules_inventory = ConfigurationRulesInventory(managed)
        self._repository = managed.repository
        self._metadata_provider_registry_factory = metadata_provider_registry_factory
        # The setup Storage picker shares the persisted deployment-internal
        # cursor key with the live runtime browser, so a cursor minted while
        # configuring a Draft is verifiable by the same process generation that
        # later serves the Active revision.  Focused tests may still inject a
        # fixed secret.
        if storage_browser_cursor_secret is None:
            resolver = getattr(managed, "storage_browser_cursor_key", None)
            if callable(resolver):
                storage_browser_cursor_secret = resolver()
        self._storage_browser = StorageBrowserService(
            managed,
            storage_adapters=self._storage_adapters,
            cursor_secret=storage_browser_cursor_secret,
        )
        self._strategy_test_operation_lock = RLock()
        self._publication_operation_lock = RLock()

    @property
    def setup_checks_in_flight(self) -> int:
        return self._diagnostics.in_flight

    def _save_evidence(
        self,
        evidence: object,
        saver: str,
        revision: ManagedConfigurationRevision,
    ) -> object:
        """Persist evidence only for a durable revision or the publish collector.

        A read-only preview composes its exact candidate in memory; that
        ephemeral revision has no repository row, so its evidence is returned
        with the response instead of being written against a nonexistent
        revision. The checked publication path swaps in the transient collector,
        which still receives every item for the final atomic transaction.
        """

        if self._managed.is_transient_revision(revision.revision_id) and not isinstance(
            self._repository, _TransientEvidenceCollector
        ):
            return evidence
        return getattr(self._repository, saver)(evidence)

    def activate_checked(
        self,
        revision_id: str,
        *,
        expected_version: int,
        actor: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
    ) -> ManagedConfigurationRevision:
        revision = self._managed.require(revision_id)
        self.require_current_storage_checks(revision)
        self.require_current_strategy_test(revision)
        self.require_current_destination_precheck(revision)
        if before_publish is None:
            return self._managed.activate(
                revision_id,
                expected_version=expected_version,
                actor=actor,
            )
        return self._managed.activate(
            revision_id,
            expected_version=expected_version,
            actor=actor,
            before_publish=before_publish,
        )

    def publish_document(
        self,
        document: object,
        *,
        actor: str,
        expected_active_revision_id: str | None = None,
        expected_active_version: int | None = None,
        expected_active_digest: str | None = None,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        replace_active: bool = False,
        audit_context: dict[str, object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Publish one complete candidate through the shared local validator."""

        reject_retired_system_paths(document)
        return self._managed.publish_document(
            document,
            actor=actor,
            expected_active_revision_id=expected_active_revision_id,
            expected_active_version=expected_active_version,
            expected_active_digest=expected_active_digest,
            before_publish=before_publish,
            replace_active=replace_active,
            audit_context=audit_context,
        )

    def publish_object(
        self,
        kind: ConfigurationObjectKind,
        **kwargs: object,
    ) -> ManagedConfigurationRevision:
        """Serialize one object publication against competing writers."""

        with self._publication_operation_lock:
            return self._publish_object_unlocked(kind, **kwargs)

    LOCAL_PUBLICATION_KINDS = frozenset(
        {
            ConfigurationObjectKind.STORAGE,
            ConfigurationObjectKind.RESOURCE_LIBRARY,
            ConfigurationObjectKind.MEDIA_LIBRARY,
            ConfigurationObjectKind.METADATA_POLICY,
            ConfigurationObjectKind.NAMING_POLICY,
            ConfigurationObjectKind.CLASSIFICATION_POLICY,
            ConfigurationObjectKind.ORGANIZE_POLICY,
            ConfigurationObjectKind.WEBHOOK_DEFINITION,
        }
    )

    def _publish_object_unlocked(
        self,
        kind: ConfigurationObjectKind,
        *,
        object_id: str | None,
        value: Mapping[str, object] | None,
        expected_version: int,
        actor: str,
        delete: bool = False,
        action: str = "save",
        new_object_id: str | None = None,
        new_name: str | None = None,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        source_revision_id: str | None = None,
        audit_metadata: Mapping[str, object] | None = None,
        copy_fields: Mapping[str, object] | None = None,
        on_rollback: Callable[[], None] | None = None,
    ) -> ManagedConfigurationRevision:
        """Apply one object command and publish the transient successor directly."""

        if not isinstance(kind, ConfigurationObjectKind):
            raise ValueError("configuration object kind is required")
        webhook = kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
        source = None
        if source_revision_id is not None and not webhook:
            try:
                source = self._managed.require(source_revision_id)
            except LookupError:
                source = None
        active = self._managed.active()
        original_source = source
        if source is not None and source.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        }:
            source = None
        if active is None:
            if self._managed.has_managed_activation():
                marker = self._managed.last_known_active() or {}
                raise RuntimeSnapshotUnavailable(
                    "managed Active configuration is unavailable",
                    revision_id=marker.get("revisionId"),
                    version=marker.get("revisionSequence", marker.get("version")),
                    digest=marker.get("digest"),
                    reason="managed_active_unavailable",
                )
            if source is None:
                raise RuntimeSnapshotUnavailable(
                    "no Active configuration exists; complete first setup in Settings",
                    reason="active_missing",
                )
        if active is not None:
            self._managed.verify_integrity(active)
        base_version = (
            source.version if source is not None else (active.version if active is not None else 1)
        )
        current_version = active.version if active is not None else None
        current_id = active.revision_id if active else None
        stale_source = False
        if webhook:
            stale_source = source_revision_id != current_id
        elif kind in self.LOCAL_PUBLICATION_KINDS:
            if source is not None:
                stale_source = source.base_active_revision_id != current_id
            elif original_source is not None and original_source.revision_id != current_id:
                # A legacy finalized source can share the published successor's
                # version. An older Active with the same document version cannot.
                stale_source = expected_version == original_source.version and not (
                    active is not None
                    and original_source.digest == active.digest
                    and original_source.base_active_revision_id == active.base_active_revision_id
                )
        if webhook and object_id is not None and not delete and action in {"save", "copy"}:
            if not any(
                item.get("id") == object_id
                for item in self._webhook_definition_objects(active.document)
            ):
                read_baseline = (
                    self._managed.repository.get_revision(source_revision_id)
                    if stale_source and source_revision_id is not None
                    else active
                )
                if (
                    read_baseline is not None
                    and read_baseline.version == expected_version
                    and (
                        not stale_source
                        or (
                            read_baseline.status is ManagedConfigurationStatus.SUPERSEDED
                            and any(
                                item.get("id") == object_id
                                for item in self._webhook_definition_objects(read_baseline.document)
                            )
                        )
                    )
                ):
                    raise WebhookDefinitionRemoved(
                        "the selected Webhook is not in the current Active configuration"
                    )
        if stale_source or expected_version not in {base_version, current_version}:
            raise ConfigurationVersionConflict(
                "the displayed configuration is stale; reload before saving",
                revision_id=current_id,
                current_version=current_version,
                current_digest=active.digest if active is not None else None,
                durable_state="active_preserved",
                next_action="reload the current Active configuration, then apply the change again",
            )
        draft = self._managed.stage_candidate_document(
            source.document if source is not None else active.document,
            version=(
                source.version
                if source is not None
                else (active.version if active is not None else 1)
            ),
            base_active_revision_id=current_id,
            actor=actor,
        )
        try:
            edited = self._compose_object_action(
                draft.revision_id,
                kind=kind,
                action=action,
                object_id=object_id,
                value=value,
                delete=delete,
                new_object_id=new_object_id,
                new_name=new_name,
                expected_version=draft.version,
                actor=actor,
                audit_metadata=audit_metadata,
                copy_fields=copy_fields,
            )
            validated = self._managed.validate(edited.revision_id, actor=actor)
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                raise CandidateValidationFailed("configuration candidate failed managed validation")
            source_audit_context = self._managed.transient_audit_context(validated.revision_id)
            if kind in self.LOCAL_PUBLICATION_KINDS:
                published = self._managed.publish_validated_successor(
                    validated,
                    active=active,
                    actor=actor,
                    before_publish=before_publish,
                    on_rollback=on_rollback,
                )
            else:
                if kind is not ConfigurationObjectKind.SCHEDULE:
                    self._checked_successor_evidence(validated, actor=actor)
                if before_publish is not None:
                    before_publish(validated)
                published = self._managed.activate(
                    validated.revision_id,
                    expected_version=validated.version,
                    actor=actor,
                )
            if source is not None:
                self._managed.finalize_source_revision(
                    source.revision_id,
                    published,
                    actor=actor,
                    audit_context=source_audit_context,
                )
            return published
        finally:
            self._managed.release_transient_revision(draft.revision_id)

    def _compose_object_action(
        self,
        revision_id: str,
        *,
        kind: ConfigurationObjectKind,
        action: str,
        object_id: str | None,
        value: Mapping[str, object] | None,
        delete: bool,
        new_object_id: str | None,
        new_name: str | None,
        expected_version: int,
        actor: str,
        audit_metadata: Mapping[str, object] | None,
        copy_fields: Mapping[str, object] | None,
    ) -> ManagedConfigurationRevision:
        """Apply this command's one object change to the transient candidate."""

        if action == "copy":
            if object_id is None:
                raise ValueError("configuration object copy requires a source id")
            return self.copy_object(
                revision_id,
                kind,
                object_id=object_id,
                new_object_id=new_object_id,
                new_name=new_name,
                expected_version=expected_version,
                actor=actor,
                form_value=copy_fields,
                audit_metadata=audit_metadata,
            )
        if action in {"enable", "disable"}:
            if object_id is None:
                raise ValueError(f"configuration object {action} requires an object id")
            return self.set_object_enabled(
                revision_id,
                kind,
                object_id=object_id,
                enabled=action == "enable",
                expected_version=expected_version,
                actor=actor,
                audit_metadata=audit_metadata,
            )
        if value is None and not delete:
            raise ValueError("configuration object update requires an object")
        return self.mutate(
            revision_id,
            kind,
            object_id=object_id,
            value=value,
            expected_version=expected_version,
            actor=actor,
            delete=delete,
            audit_metadata=audit_metadata,
        )

    def revision_detail(self, revision_id: str) -> dict[str, object]:
        revision = self._managed.require(revision_id)
        document = revision.document
        return {
            **revision.summary(),
            "objects": {
                "storages": self._objects(document, "storages", redact_remote=True),
                "resourceLibraries": self._objects(document, "resourceLibraries"),
                "mediaLibraries": (
                    self._objects(document, "mediaLibraries")
                    if "mediaLibraries" in document
                    else []
                ),
                "recognitionConfigurations": self._objects(document, "recognitionConfigurations"),
                "metadataPolicies": self._objects(document, "metadataPolicies"),
                "namingPolicies": (
                    self._objects(document, "namingPolicies")
                    if "namingPolicies" in document
                    else []
                ),
                "classificationPolicies": (
                    self._objects(document, "classificationPolicies")
                    if "classificationPolicies" in document
                    else []
                ),
                "organizePolicies": (
                    self._objects(document, "organizePolicies")
                    if "organizePolicies" in document
                    else []
                ),
                "automationTaskDefinitions": self._automation_definition_objects(document),
                "webhooks": self._webhooks_projection(document),
            },
            # Keep every versioned projection on the same immutable revision read.
            # Calling the public helpers here would re-read the repository and could
            # combine objects from one Draft with evidence from a concurrent edit.
            "references": self._references_from_document(document),
            "localSetupCheck": self._check_document(revision),
            "recognitionStrategyTest": self._strategy_test_document(revision),
            "namingPreview": self._naming_preview_document(revision),
            "classificationPreview": self._classification_preview_document(revision),
            "organizeAuthority": self._organize_authority_document(revision),
            "destinationPreview": self._destination_preview_document(revision),
            "destinationPrecheck": self._destination_precheck_document(revision),
            "storageChecks": self._storage_checks_document(revision),
        }

    def references(self, revision_id: str) -> dict[str, dict[str, object]]:
        revision = self._managed.require(revision_id)
        return self._references_from_document(revision.document)

    @classmethod
    def _references_from_document(
        cls, document: Mapping[str, object]
    ) -> dict[str, dict[str, object]]:
        result: dict[str, dict[str, object]] = {}
        for kind, section in cls._SECTIONS.items():
            # Historical lightweight repository doubles may omit newly editable
            # sections; canonical managed runtime documents still require them.
            if section not in document and kind not in {
                ConfigurationObjectKind.SCHEDULE,
                ConfigurationObjectKind.WEBHOOK_DEFINITION,
            }:
                continue
            values = (
                cls._automation_definition_objects(document)
                if kind is ConfigurationObjectKind.SCHEDULE
                else cls._webhook_definition_objects(document)
                if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
                else canonical_objects(document, section)
            )
            for value in values:
                object_id = str(value.get("id", ""))
                result[f"{kind.value}:{object_id}"] = cls._references_for(
                    kind, object_id, document
                ).document()
        return result

    def mutate(
        self,
        revision_id: str,
        kind: ConfigurationObjectKind,
        *,
        object_id: str | None,
        value: Mapping[str, object] | None,
        expected_version: int,
        actor: str,
        delete: bool = False,
        audit_action: str | None = None,
        audit_metadata: Mapping[str, object] | None = None,
        allow_automation_definition_delete: bool = False,
    ) -> ManagedConfigurationRevision:
        section = self._section(kind)
        revision = self._managed.require(revision_id)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        }:
            raise ConfigurationVersionConflict(
                "configuration objects can only be changed in a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version:
            raise ConfigurationVersionConflict(
                "configuration Draft is stale; refresh it before editing",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        current_values = (
            self._automation_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.SCHEDULE
            else self._webhook_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            else canonical_objects(revision.document, section)
        )
        current_by_id = {str(item.get("id", "")): item for item in current_values}
        if delete:
            if kind is ConfigurationObjectKind.SCHEDULE and not allow_automation_definition_delete:
                # The general configuration surface keeps its historical
                # "no definition deletion" boundary; the focused Automation
                # workspace removal passes the explicit flag, and only after its
                # own reference/authority gates have run.
                raise ValueError("Automation Task Definition deletion is not part of this slice")
            if not object_id or object_id not in current_by_id:
                raise LookupError(f"{kind.value} {object_id!r} was not found")
            reference_evidence = self._references_for(kind, object_id, revision.document)
            if reference_evidence.total:
                raise ConfigurationObjectReferenced(
                    kind,
                    object_id,
                    reference_evidence.total,
                    evidence=reference_evidence,
                )
            next_values = [item for item in current_values if item.get("id") != object_id]
            before = current_by_id[object_id]
            after = None
            action = audit_action or (
                "delete" if kind is ConfigurationObjectKind.SCHEDULE else "guided_delete"
            )
        else:
            if not isinstance(value, Mapping):
                raise ValueError("configuration object must be an object")
            normalized = self._normalize(kind, value)
            normalized_id = str(normalized["id"])
            if object_id is not None and normalized_id != object_id:
                raise ValueError("configuration object ID cannot change during update")
            if object_id is None and normalized_id in current_by_id:
                if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION and audit_action is None:
                    raise WebhookIdentifierInUse("the Webhook identifier is already in use")
                raise ValueError(f"{kind.value} {normalized_id!r} already exists")
            if object_id is not None and object_id not in current_by_id:
                raise LookupError(f"{kind.value} {object_id!r} was not found")
            next_values = [
                normalized if item.get("id") == object_id else item for item in current_values
            ]
            if kind is ConfigurationObjectKind.SCHEDULE:
                self._validate_automation_definition_reference(
                    normalized,
                    revision.document,
                )
            if object_id is None:
                next_values.append(normalized)
                before = None
                action = audit_action or (
                    "create" if kind is ConfigurationObjectKind.SCHEDULE else "guided_create"
                )
            else:
                before = current_by_id[object_id]
                action = audit_action or (
                    "edit" if kind is ConfigurationObjectKind.SCHEDULE else "guided_update"
                )
            after = normalized
        next_document = copy.deepcopy(revision.document)
        if kind is ConfigurationObjectKind.SCHEDULE and section not in next_document:
            automation = next_document.get("automation")
            if isinstance(automation, dict):
                automation.pop("taskDefinitions", None)
        if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
            # Canonical managed Webhook definitions always live at the root
            # ``webhooks`` section.  Editing moves any legacy nested spelling
            # (``notifications.webhooks``) into the canonical location.
            notifications = next_document.get("notifications")
            if isinstance(notifications, dict):
                notifications.pop("webhooks", None)
        next_document[section] = next_values
        return self._managed.edit_draft(
            revision_id,
            next_document,
            expected_version=expected_version,
            actor=actor,
            audit_context={
                "kind": kind.value,
                "objectId": object_id or (str(after.get("id")) if after else ""),
                "action": action,
                "before": self._audited_object_value(kind, before),
                "after": self._audited_object_value(kind, after),
                **(audit_metadata or {}),
            },
        )

    @staticmethod
    def _audited_object_value(
        kind: ConfigurationObjectKind,
        value: Mapping[str, object] | None,
    ) -> dict[str, object] | None:
        """Return an audit-safe copy of one changed object document.

        Webhook object audits must never persist an unsafe endpoint URL (for
        example when an operator corrects or deletes an already-persisted
        legacy credential-bearing URL), so the URL value is replaced by the
        bounded redaction marker before it is stored.
        """

        if value is None:
            return None
        if kind is ConfigurationObjectKind.RECOGNITION_CONFIGURATION:
            return {"id": value["id"], "digest": canonical_document_digest(dict(value))}
        safe = copy.deepcopy(dict(value))
        if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
            safe["url"] = redact_webhook_url_value(safe.get("url"))
        return safe

    @staticmethod
    def _accepted_webhook_for_draft_write(
        source: Mapping[str, object],
    ) -> dict[str, object]:
        """Return one stored Webhook document with its accepted events re-spelled.

        Copy and enable/disable are server-assembled Draft writes from a
        definition the stored revision already accepted.  Reading the source
        through the same accepted-definition parser as the runtime loader keeps
        those actions usable for a definition whose persisted events still use
        an earlier spelling.  A user-submitted object is still judged by the
        current input validator, which never admits those names.
        """

        candidate = copy.deepcopy(dict(source))
        accepted = accepted_webhook_definition(candidate)
        candidate["events"] = [event.value for event in accepted.events]
        return candidate

    def copy_object(
        self,
        revision_id: str,
        kind: ConfigurationObjectKind,
        *,
        object_id: str,
        new_object_id: str | None = None,
        new_name: str | None = None,
        expected_version: int,
        actor: str,
        form_value: Mapping[str, object] | None = None,
        audit_metadata: Mapping[str, object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Copy one managed configuration object as a new, disabled object.

        The server-assembled copy keeps the source's values and always stores
        the copy disabled. ``form_value`` is the one Webhook-only exception: the
        editable copy card submits the exact reviewed settings, so those values
        replace the source defaults while the identity, the disabled state and
        the "the source is unchanged" rule still belong to this command.
        """

        section = self._section(kind)
        revision = self._managed.require(revision_id)
        values = (
            self._automation_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.SCHEDULE
            else self._webhook_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            else canonical_objects(revision.document, section)
        )
        source = next((item for item in values if item.get("id") == object_id), None)
        if source is None:
            raise LookupError(f"{section} {object_id!r} was not found")
        candidate = (
            self._accepted_webhook_for_draft_write(source)
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            else copy.deepcopy(source)
        )
        if form_value is not None:
            # The editable copy form is the candidate; the source identity must
            # still exist in this exact baseline, which the lookup above proved.
            candidate = copy.deepcopy(dict(form_value))
        if new_object_id is None:
            existing = {str(item.get("id")) for item in values}
            base = f"{object_id}-copy"
            if len(base) > 64:
                base = f"{object_id[:58]}-copy"
            candidate_id = base
            if candidate_id in existing:
                for index in range(2, 101):
                    suffix = f"-{index}"
                    candidate_id = f"{base[: 64 - len(suffix)]}{suffix}"
                    if candidate_id not in existing:
                        break
                else:
                    raise ValueError(f"could not allocate a unique copied {kind.value} id")
        else:
            candidate_id = new_object_id
        if any(item.get("id") == candidate_id for item in values):
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
                raise WebhookIdentifierInUse("the Webhook identifier is already in use")
            raise ValueError(f"{kind.value} {candidate_id!r} already exists")
        candidate["id"] = candidate_id
        if new_name is not None:
            candidate["name"] = new_name
        elif "name" in source:
            source_name = str(source.get("name") or object_id)
            candidate["name"] = f"{source_name[:115]} copy"
        if kind is not ConfigurationObjectKind.ORGANIZE_POLICY:
            candidate["enabled"] = False
        return self.mutate(
            revision_id,
            kind,
            object_id=None,
            value=candidate,
            expected_version=expected_version,
            actor=actor,
            audit_action="copy",
            audit_metadata={"sourceId": object_id, **dict(audit_metadata or {})},
        )

    def set_object_enabled(
        self,
        revision_id: str,
        kind: ConfigurationObjectKind,
        *,
        object_id: str,
        enabled: bool,
        expected_version: int,
        actor: str,
        audit_metadata: Mapping[str, object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Enable or disable a managed configuration object in the candidate Draft only."""

        if not isinstance(enabled, bool):
            raise ValueError(f"{kind.value} enabled must be boolean")
        if kind is ConfigurationObjectKind.ORGANIZE_POLICY:
            raise ValueError("OrganizePolicy does not support enable/disable")
        section = self._section(kind)
        revision = self._managed.require(revision_id)
        values = (
            self._automation_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.SCHEDULE
            else self._webhook_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            else canonical_objects(revision.document, section)
        )
        source = next((item for item in values if item.get("id") == object_id), None)
        if source is None:
            raise LookupError(f"{section} {object_id!r} was not found")
        candidate = (
            self._accepted_webhook_for_draft_write(source)
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            else copy.deepcopy(source)
        )
        candidate["enabled"] = enabled
        return self.mutate(
            revision_id,
            kind,
            object_id=object_id,
            value=candidate,
            expected_version=expected_version,
            actor=actor,
            audit_action="enable" if enabled else "disable",
            audit_metadata=audit_metadata,
        )

    # --- delegates for existing named helpers ---

    def copy_storage(
        self,
        revision_id: str,
        *,
        object_id: str,
        new_object_id: str | None = None,
        new_name: str | None = None,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.copy_object(
            revision_id,
            ConfigurationObjectKind.STORAGE,
            object_id=object_id,
            new_object_id=new_object_id,
            new_name=new_name,
            expected_version=expected_version,
            actor=actor,
        )

    copy_storage_definition = copy_storage

    def set_storage_enabled(
        self,
        revision_id: str,
        *,
        object_id: str,
        enabled: bool,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.set_object_enabled(
            revision_id,
            ConfigurationObjectKind.STORAGE,
            object_id=object_id,
            enabled=enabled,
            expected_version=expected_version,
            actor=actor,
        )

    set_storage_definition_enabled = set_storage_enabled

    def enable_storage(
        self,
        revision_id: str,
        storage_id: str,
        *,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.set_storage_enabled(
            revision_id,
            object_id=storage_id,
            enabled=True,
            expected_version=expected_version,
            actor=actor,
        )

    def disable_storage(
        self,
        revision_id: str,
        storage_id: str,
        *,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.set_storage_enabled(
            revision_id,
            object_id=storage_id,
            enabled=False,
            expected_version=expected_version,
            actor=actor,
        )

    def copy_automation_task_definition(
        self,
        revision_id: str,
        *,
        object_id: str,
        new_object_id: str | None = None,
        new_name: str | None = None,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.copy_object(
            revision_id,
            ConfigurationObjectKind.SCHEDULE,
            object_id=object_id,
            new_object_id=new_object_id,
            new_name=new_name,
            expected_version=expected_version,
            actor=actor,
        )

    # Public spelling used by adapters and focused tests.
    copy_definition = copy_automation_task_definition

    def create_automation_task_definition(
        self,
        revision_id: str,
        definition: Mapping[str, object],
        *,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.mutate(
            revision_id,
            ConfigurationObjectKind.SCHEDULE,
            object_id=None,
            value=definition,
            expected_version=expected_version,
            actor=actor,
        )

    def edit_automation_task_definition(
        self,
        revision_id: str,
        definition_id: str,
        definition: Mapping[str, object],
        *,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.mutate(
            revision_id,
            ConfigurationObjectKind.SCHEDULE,
            object_id=definition_id,
            value=definition,
            expected_version=expected_version,
            actor=actor,
        )

    def inspect_automation_task_definitions(self, revision_id: str) -> list[dict[str, object]]:
        return self.revision_detail(revision_id)["objects"]["automationTaskDefinitions"]

    def set_automation_task_definition_enabled(
        self,
        revision_id: str,
        *,
        object_id: str,
        enabled: bool,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.set_object_enabled(
            revision_id,
            ConfigurationObjectKind.SCHEDULE,
            object_id=object_id,
            enabled=enabled,
            expected_version=expected_version,
            actor=actor,
        )

    set_definition_enabled = set_automation_task_definition_enabled

    def enable_automation_task_definition(
        self,
        revision_id: str,
        definition_id: str,
        *,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.set_automation_task_definition_enabled(
            revision_id,
            object_id=definition_id,
            enabled=True,
            expected_version=expected_version,
            actor=actor,
        )

    def disable_automation_task_definition(
        self,
        revision_id: str,
        definition_id: str,
        *,
        expected_version: int,
        actor: str,
    ) -> ManagedConfigurationRevision:
        return self.set_automation_task_definition_enabled(
            revision_id,
            object_id=definition_id,
            enabled=False,
            expected_version=expected_version,
            actor=actor,
        )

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
        return self._diagnostics.local_check(
            revision_id,
            expected_version=expected_version,
            expected_digest=expected_digest,
            actor=actor,
            resource_library_id=resource_library_id,
            media_library_id=media_library_id,
        )

    def storage_check(
        self,
        revision_id: str,
        *,
        storage_id: str,
        expected_version: int,
        expected_digest: str,
        actor: str,
    ) -> StorageSetupCheckEvidence:
        return self._diagnostics.storage_check(
            revision_id,
            storage_id=storage_id,
            expected_version=expected_version,
            expected_digest=expected_digest,
            actor=actor,
        )

    def storage_check_evidence(self, revision_id: str, storage_id: str) -> dict[str, object] | None:
        revision = self._managed.require(revision_id)
        getter = getattr(self._repository, "get_storage_setup_check", None)
        evidence = getter(revision_id, storage_id) if getter is not None else None
        return None if evidence is None else storage_check_document(revision, evidence)

    def active_rules_workspace(
        self,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
        limit: int | None = None,
        after: str | None = None,
        exact_id: str | None = None,
    ) -> dict[str, object]:
        return self._rules_inventory.active_rules_workspace(
            family=family,
            query=query,
            enabled=enabled,
            limit=limit,
            after=after,
            exact_id=exact_id,
        )

    def active_rule_readiness(self) -> dict[str, object]:
        return self._rules_inventory.active_rule_readiness()

    def require_current_storage_checks(self, revision: ManagedConfigurationRevision) -> None:
        """Require current read-only per-Storage checks for referenced enabled Storages.

        Checked activation is provider-neutral: every enabled Storage referenced by
        a ResourceLibrary or MediaLibrary must have passed, exact-revision evidence.
        Disabled referenced Storages are not required; a referenced-but-missing
        Storage fails closed.
        """

        storage_values = {
            str(value.get("id")): value
            for value in canonical_objects(revision.document, "storages")
        }
        for storage_id in self.referenced_storage_ids(revision):
            storage = storage_values.get(storage_id)
            if storage is None:
                raise ConfigurationActivationConflict(
                    f"Storage {storage_id!r} referenced by a library is missing from the revision",
                    revision_id=revision.revision_id,
                    next_action=(
                        "add or correct the Storage, then run the read-only Storage "
                        "checks and activate checked"
                    ),
                )
            if storage.get("enabled", True) is False:
                continue
            if self._managed.is_transient_revision(revision.revision_id):
                evidence = next(
                    (
                        item
                        for item in self._managed.transient_evidence(revision.revision_id)
                        if getattr(item, "storage_id", None) == storage_id
                    ),
                    None,
                )
            else:
                getter = getattr(self._repository, "get_storage_setup_check", None)
                evidence = getter(revision.revision_id, storage_id) if getter is not None else None
            if evidence is None:
                raise ConfigurationActivationConflict(
                    "a current read-only Storage check for "
                    f"{storage_id!r} is required before checked activation",
                    revision_id=revision.revision_id,
                    next_action=(
                        f"run the read-only Storage check for {storage_id!r} on this "
                        "revision, then activate checked"
                    ),
                )
            if (
                evidence.revision_version != revision.version
                or evidence.revision_digest != revision.digest
            ):
                raise ConfigurationActivationConflict(
                    f"the read-only Storage check for {storage_id!r} is stale; "
                    "rerun it before checked activation",
                    revision_id=revision.revision_id,
                    next_action=(
                        f"reload this revision and rerun the read-only Storage check "
                        f"for {storage_id!r} on its current version and digest"
                    ),
                )
            if evidence.status is not ConfigurationStorageCheckStatus.PASSED:
                category = self._bounded_utf8(evidence.failure_category or "unknown", 128)
                raise ConfigurationActivationConflict(
                    f"the read-only Storage check for {storage_id!r} failed with "
                    f"category {category}",
                    revision_id=revision.revision_id,
                    next_action=(
                        evidence.next_action
                        or (
                            f"correct Storage {storage_id!r}, rerun its read-only check, "
                            "then activate checked"
                        )
                    ),
                )
            current_readiness = tuple(
                dict(entry)
                for entry in storage_secret_readiness(
                    str(storage.get("type", "")).lower() or "unknown",
                    storage_options(storage),
                )
            )
            if current_readiness != evidence.secret_readiness:
                raise ConfigurationActivationConflict(
                    f"the deployment-owned secret readiness for Storage {storage_id!r} "
                    "changed since its read-only Storage check; the Draft and any prior "
                    "Active remain unchanged and checked activation is blocked",
                    revision_id=revision.revision_id,
                    next_action=(
                        "restore the referenced deployment-owned credentials to the "
                        f"readiness recorded when the read-only Storage check for "
                        f"{storage_id!r} passed, rerun that check on this revision, "
                        "then activate checked"
                    ),
                )
            if any(entry["state"] != "SET" for entry in current_readiness):
                raise ConfigurationActivationConflict(
                    f"a required deployment-owned credential for Storage {storage_id!r} "
                    "is unset; the Draft and any prior Active remain unchanged and "
                    "checked activation is blocked",
                    revision_id=revision.revision_id,
                    next_action=(
                        f"set the referenced deployment-owned credential for Storage "
                        f"{storage_id!r}, rerun its read-only check on this revision, "
                        "then activate checked"
                    ),
                )

    def require_current_strategy_test(self, revision: ManagedConfigurationRevision) -> None:
        if not any(
            item.get("enabled", True) is True
            for item in canonical_objects(revision.document, "resourceLibraries")
        ):
            # A disabled ResourceLibrary may be saved as a truthful, non-browseable
            # configuration while an operator repairs the next enabled source.
            # There is no executable library against which an offline strategy
            # test could be run, so this gate is not applicable in that state.
            return
        if self._managed.is_transient_revision(revision.revision_id):
            evidence = next(
                (
                    item
                    for item in self._managed.transient_evidence(revision.revision_id)
                    if isinstance(item, RecognitionStrategyTestEvidence)
                ),
                None,
            )
        else:
            evidence = self._repository.get_recognition_strategy_test(revision.revision_id)
        if evidence is None or evidence.status is not ConfigurationStrategyTestStatus.COMPLETED:
            raise ConfigurationActivationConflict(
                "a completed Recognition Strategy Test is required before checked activation",
                revision_id=revision.revision_id,
            )
        if (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        ):
            raise ConfigurationActivationConflict(
                "Recognition Strategy Test is stale; validate and test the Draft again",
                revision_id=revision.revision_id,
            )

    def require_current_destination_precheck(self, revision: ManagedConfigurationRevision) -> None:
        if not self._destination_precheck_applicable(revision.document):
            return
        if self._managed.is_transient_revision(revision.revision_id):
            evidence = next(
                (
                    item
                    for item in self._managed.transient_evidence(revision.revision_id)
                    if isinstance(item, DestinationPrecheckEvidence)
                ),
                None,
            )
        else:
            evidence = self._repository.get_destination_precheck(revision.revision_id)
        if evidence is None:
            raise ConfigurationActivationConflict(
                "a current read-only destination precheck is required before checked activation",
                revision_id=revision.revision_id,
                next_action=(
                    "run the read-only destination precheck on this revision, then activate checked"
                ),
            )
        if (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        ):
            raise ConfigurationActivationConflict(
                "Destination precheck is stale; rerun it before checked activation",
                revision_id=revision.revision_id,
                next_action=(
                    "reload this revision and rerun the destination precheck on its "
                    "current version and digest"
                ),
            )
        if evidence.status is not ConfigurationDestinationPrecheckStatus.COMPLETED:
            category = self._bounded_utf8(evidence.failure_category or "unavailable", 128)
            raise ConfigurationActivationConflict(
                f"Destination precheck failed with category {category}",
                revision_id=revision.revision_id,
                next_action=(
                    evidence.next_action
                    or "correct the destination configuration, then rerun the precheck"
                ),
            )
        result = evidence.result or {}
        if result.get("verdict") == "capability_gap":
            raise ConfigurationActivationConflict(
                "Destination precheck completed with a capability_gap verdict",
                revision_id=revision.revision_id,
                next_action=(
                    "change the configured operation or destination Storage, "
                    "then rerun the precheck"
                ),
            )

    @classmethod
    def _destination_precheck_applicable(cls, document: Mapping[str, object]) -> bool:
        """Return whether a destination has a usable media-processing chain."""

        def objects(section: str) -> list[dict[str, object]]:
            if section not in document:
                return []
            return canonical_objects(document, section)

        libraries = [
            item for item in objects("mediaLibraries") if item.get("enabled", True) is True
        ]
        if not libraries:
            return False
        library_ids = {str(item.get("id")) for item in libraries}
        naming_ids = {
            str(item.get("id"))
            for item in objects("namingPolicies")
            if item.get("enabled", True) is True
        }
        organize_ids = {
            str(item.get("id"))
            for item in objects("organizePolicies")
            if item.get("enabled", True) is True
        }
        classification_ids = {
            str(item["id"])
            for item in objects("classificationPolicies")
            if item.get("enabled", True)
            and any(rule.get("enabled", True) for rule in item["rules"])
        }
        return any(
            item.get("enabled", True)
            and item.get("mediaLibraryId") in library_ids
            and item.get("namingPolicy") in naming_ids
            and item.get("organizePolicy") in organize_ids
            and item.get("classificationPolicy") in classification_ids
            for item in objects("recognitionConfigurations")
        )

    def _strategy_test_document(
        self, revision: ManagedConfigurationRevision
    ) -> dict[str, object] | None:
        evidence = self._repository.get_recognition_strategy_test(revision.revision_id)
        if evidence is None:
            return None
        value = evidence.document()
        value["stale"] = (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        )
        return value

    def _naming_preview_document(
        self, revision: ManagedConfigurationRevision
    ) -> dict[str, object] | None:
        getter = getattr(self._repository, "get_naming_preview", None)
        evidence = getter(revision.revision_id) if getter is not None else None
        if evidence is None:
            return None
        value = evidence.document()
        value["stale"] = (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        )
        return value

    def _classification_preview_document(
        self, revision: ManagedConfigurationRevision
    ) -> dict[str, object] | None:
        getter = getattr(self._repository, "get_classification_preview", None)
        evidence = getter(revision.revision_id) if getter is not None else None
        if evidence is None:
            return None
        value = evidence.document()
        value["stale"] = (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        )
        return value

    def _organize_authority_document(
        self, revision: ManagedConfigurationRevision
    ) -> dict[str, object] | None:
        getter = getattr(self._repository, "get_organize_authority", None)
        evidence = getter(revision.revision_id) if getter is not None else None
        if evidence is None:
            return None
        value = evidence.document()
        value["stale"] = (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        )
        return value

    def _destination_preview_document(
        self, revision: ManagedConfigurationRevision
    ) -> dict[str, object] | None:
        getter = getattr(self._repository, "get_destination_preview", None)
        evidence = getter(revision.revision_id) if getter is not None else None
        if evidence is None:
            return None
        value = evidence.document()
        value["stale"] = (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        )
        return value

    def _destination_precheck_document(
        self, revision: ManagedConfigurationRevision
    ) -> dict[str, object] | None:
        getter = getattr(self._repository, "get_destination_precheck", None)
        evidence = getter(revision.revision_id) if getter is not None else None
        if evidence is None:
            return None
        value = evidence.document()
        value["stale"] = (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        )
        return value

    def _check_document(self, revision: ManagedConfigurationRevision) -> dict[str, object] | None:
        evidence = self._repository.get_local_setup_check(revision.revision_id)
        if evidence is None:
            return None
        value = evidence.document()
        value["stale"] = (
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        )
        return value

    @classmethod
    def _section(cls, kind: ConfigurationObjectKind) -> str:
        try:
            return cls._SECTIONS[kind]
        except KeyError as error:
            raise ValueError(
                "this configuration object kind is not editable in the current slice"
            ) from error

    @classmethod
    def _objects(cls, document: Mapping[str, object], section: str, *, redact_remote: bool = False):
        result = canonical_objects(document, section)
        redacted = []
        for item in result:
            if redact_remote:
                item = cls._storage_object_document(item)
                item["secretReadiness"] = storage_secret_readiness(
                    str(item.get("type", "")).lower(), item["options"]
                )
            redacted.append(item)
        return redacted

    @classmethod
    def _storage_object_document(cls, item: Mapping[str, object]) -> dict[str, object]:
        projected = {
            "readOnly": False,
            "enabled": True,
            **item,
            "options": storage_options(item),
            "editability": "guided",
        }
        return ManagedDocumentRedactor.redact(
            projected,
            {
                "token",
                "password",
                "secret",
                "secretkey",
                "accesskey",
                "access_key",
                "secret_key",
                "sessiontoken",
                "session_token",
                "authorization",
                "username",
                "cookie",
                "api_key",
            },
        )

    @classmethod
    def _automation_definition_objects(
        cls, document: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """Read the canonical definition section, accepting the early nested spelling."""

        if "automationTaskDefinitions" in document:
            return cls._objects(document, "automationTaskDefinitions")
        automation = document.get("automation")
        if isinstance(automation, Mapping) and "taskDefinitions" in automation:
            nested = {"automationTaskDefinitions": automation["taskDefinitions"]}
            return cls._objects(nested, "automationTaskDefinitions")
        return []

    @classmethod
    def _webhook_definition_objects(cls, document: Mapping[str, object]) -> list[dict[str, object]]:
        """Read the canonical Webhook section, accepting the legacy nested spelling."""

        if "webhooks" in document:
            return cls._objects(document, "webhooks")
        notifications = document.get("notifications")
        if isinstance(notifications, Mapping) and "webhooks" in notifications:
            nested = {"webhooks": notifications["webhooks"]}
            return cls._objects(nested, "webhooks")
        return []

    @classmethod
    def _webhooks_projection(cls, document: Mapping[str, object]) -> list[dict[str, object]]:
        """Project managed Webhook definitions with deployment readiness.

        The projection is deliberately separate from the canonical document:
        readiness reflects the current process environment without becoming
        persisted configuration.  Only the deployment-owned environment
        variable name and a SET/UNSET state are returned, never a secret value.
        Any already-persisted/legacy Webhook URL that carries a credential
        channel is replaced by the bounded redaction marker on every projection
        while the item stays visibly invalid and correctable.
        """

        projected = []
        for item in cls._webhook_definition_objects(document):
            candidate = copy.deepcopy(dict(item))
            structural_valid = True
            validation_error: str | None = None
            try:
                # The projection reads an already accepted revision, so a
                # Webhook accepted with the earlier event names is still a
                # readable, deliverable definition; the shared accepted
                # parser maps those stored bytes to the current event names
                # for this read projection only. Editing the definition is
                # what has to persist the current names.
                accepted = accepted_webhook_definition(candidate)
            except ValueError as error:
                structural_valid = False
                validation_error = cls._bounded_utf8(str(error), 384)
            else:
                candidate["events"] = [event.value for event in accepted.events]
            env_name = candidate.get("secretEnv")
            readiness = []
            if isinstance(env_name, str) and env_name:
                readiness.append(
                    {
                        "field": "secretEnv",
                        "env": env_name,
                        "state": "SET" if os.environ.get(env_name) else "UNSET",
                    }
                )
            if "url" in candidate:
                candidate["url"] = redact_webhook_url_value(candidate.get("url"))
            candidate["secretReadiness"] = readiness
            candidate["structuralValid"] = structural_valid
            candidate["validationError"] = validation_error
            projected.append(candidate)
        return projected

    @classmethod
    def _validate_automation_definition_reference(
        cls,
        value: Mapping[str, object],
        document: Mapping[str, object],
    ) -> None:
        resources = (
            canonical_objects(document, "resourceLibraries")
            if "resourceLibraries" in document
            else []
        )
        AutomationTaskDefinition.from_document(value, resource_libraries=resources)

    @classmethod
    def _references_for(
        cls,
        kind: ConfigurationObjectKind,
        object_id: str,
        document: Mapping[str, object],
        *,
        enabled_recognition_only: bool = False,
    ) -> ConfigurationReferenceEvidence:
        collector = _ReferenceEvidenceCollector()
        if kind is ConfigurationObjectKind.STORAGE:
            for section in ("resourceLibraries", "mediaLibraries"):
                if section not in document:
                    continue
                for index, item in enumerate(canonical_objects(document, section)):
                    storage_id = cls._required_reference_id(
                        item,
                        section=section,
                        index=index,
                        field="storageId",
                    )
                    if storage_id == object_id:
                        collector.add(
                            ConfigurationReferenceItem(
                                section=section,
                                object_id=str(item["id"]),
                                field="storageId",
                            )
                        )
        elif kind is ConfigurationObjectKind.RESOURCE_LIBRARY:
            for configuration in canonical_objects(document, "recognitionConfigurations"):
                if any(
                    cls._contains_resource_reference(
                        parse_recognition_condition(group.get("condition")), object_id
                    )
                    for group in canonical_objects(configuration, "matches")
                ):
                    collector.add(
                        ConfigurationReferenceItem(
                            section="recognitionConfigurations",
                            object_id=str(configuration["id"]),
                            field="resourceLibraryId",
                        )
                    )
            for index, item in enumerate(cls._automation_definition_objects(document)):
                reference = cls._required_reference_value(
                    item.get("resourceLibraryId"),
                    section="automationTaskDefinitions",
                    index=index,
                    field="resourceLibraryId",
                )
                if reference == object_id:
                    collector.add(
                        ConfigurationReferenceItem(
                            section="automationTaskDefinitions",
                            object_id=str(item["id"]),
                            field="resourceLibraryId",
                        )
                    )
        else:
            field = {
                ConfigurationObjectKind.MEDIA_LIBRARY: "mediaLibraryId",
                ConfigurationObjectKind.METADATA_POLICY: "metadataPolicy",
                ConfigurationObjectKind.NAMING_POLICY: "namingPolicy",
                ConfigurationObjectKind.CLASSIFICATION_POLICY: "classificationPolicy",
                ConfigurationObjectKind.ORGANIZE_POLICY: "organizePolicy",
            }.get(kind)
            if field is not None:
                for configuration in canonical_objects(document, "recognitionConfigurations"):
                    if configuration.get(field) == object_id and (
                        not enabled_recognition_only or configuration.get("enabled", True)
                    ):
                        collector.add(
                            ConfigurationReferenceItem(
                                section="recognitionConfigurations",
                                object_id=str(configuration["id"]),
                                field=field,
                            )
                        )
        return collector.evidence()

    @staticmethod
    def _required_reference_value(
        value: object,
        *,
        section: str,
        index: int,
        field: str,
    ) -> str:
        if not isinstance(value, str) or not value.strip() or len(value) > 128 or "\x00" in value:
            raise ValueError(f"{section}[{index}].{field} must be a bounded non-empty string")
        return value

    @classmethod
    def _required_reference_id(
        cls,
        item: Mapping[str, object],
        *,
        section: str,
        index: int,
        field: str,
    ) -> str:
        return cls._required_reference_value(
            item.get(field), section=section, index=index, field=field
        )

    @classmethod
    def _contains_resource_reference(cls, condition: RecognitionCondition, object_id: str) -> bool:
        if isinstance(condition, AtomicCondition):
            if condition.field is not ConditionField.RESOURCE_LIBRARY_ID:
                return False
            operand = condition.value
            values = operand if isinstance(operand, list) else [operand]
            if condition.case_sensitive:
                return object_id in values
            return any(value.casefold() == object_id.casefold() for value in values)
        return any(
            cls._contains_resource_reference(child, object_id) for child in condition.children
        )


class _ReferenceEvidenceCollector:
    """Build exact reference counts while retaining only bounded evidence."""

    _MAX_ITEMS = CONFIGURATION_REFERENCE_EVIDENCE_LIMIT

    def __init__(self) -> None:
        self._total = 0
        self._items: list[ConfigurationReferenceItem] = []

    def add(self, item: ConfigurationReferenceItem) -> None:
        self._total += 1
        if len(self._items) < self._MAX_ITEMS:
            self._items.append(item)

    def evidence(self) -> ConfigurationReferenceEvidence:
        return ConfigurationReferenceEvidence(
            total=self._total,
            items=tuple(self._items),
            truncated=self._total > len(self._items),
            max_items=self._MAX_ITEMS,
        )
