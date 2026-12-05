from __future__ import annotations

import copy
import json
import math
import os
import posixpath
import re
import time
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeoutError
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import PurePath
from threading import BoundedSemaphore, Lock, RLock
from typing import TYPE_CHECKING

from mediaflow.application import organizer as organizer_application
from mediaflow.application.classification import (
    ClassificationPolicyRegistry,
    ClassificationPreviewService,
)
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.conflict_resolution import ConflictResolutionError, ConflictResolver
from mediaflow.application.media_parser import MediaParserService
from mediaflow.application.naming import (
    NamingPolicyRegistry,
    NamingPreviewService,
    validate_naming_policy,
)
from mediaflow.application.policies import RecognitionTypePolicyResolver
from mediaflow.application.read_only_storage import (
    ReadOnlyStorageGuard,
    ReadOnlyStorageMutationError,
)
from mediaflow.application.storage_browser import StorageBrowserService
from mediaflow.application.strategy_test import (
    StrategyConfigurationError,
    StrategyTestResult,
    strategy_runner_from_configuration,
)
from mediaflow.domain.automation import AutomationTaskDefinition
from mediaflow.domain.classification import (
    ClassificationContext,
    ClassificationError,
    ClassificationErrorCode,
    ClassificationPolicy,
    ClassificationResult,
    ClassificationRule,
)
from mediaflow.domain.configuration_management import (
    CONFIGURATION_REFERENCE_EVIDENCE_LIMIT,
    CONFIGURATION_SETUP_CHECK_PATH_LIMIT,
    CONFIGURATION_STRATEGY_RESULT_LIMIT,
    ClassificationPreviewEvidence,
    ConfigurationActivationConflict,
    ConfigurationClassificationPreviewStatus,
    ConfigurationDestinationPrecheckStatus,
    ConfigurationDestinationPreviewStatus,
    ConfigurationNamingPreviewStatus,
    ConfigurationObjectKind,
    ConfigurationObjectReferenced,
    ConfigurationOrganizeAuthorityStatus,
    ConfigurationReferenceEvidence,
    ConfigurationReferenceItem,
    ConfigurationSetupCheckStatus,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
    ConfigurationVersionConflict,
    DestinationPrecheckEvidence,
    DestinationPreviewEvidence,
    LocalSetupCheckEvidence,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ManagedDocumentRedactor,
    ManagedStorageConfiguration,
    NamingPreviewEvidence,
    OrganizeAuthorityEvidence,
    RecognitionStrategyTestEvidence,
    ResourceLibrarySaveError,
    RuntimeSnapshotUnavailable,
    StorageConfigurationType,
    StorageConfigurationValidator,
    StorageSetupCheckEvidence,
    validate_storage_configuration,
)
from mediaflow.domain.library import MediaLibrary, ScanRule, ScanRuleKind
from mediaflow.domain.metadata import (
    METADATA_POLICY_CONFIGURATION_FIELDS,
    CachePolicy,
    MediaIdentity,
    MediaQueryType,
    MediaType,
    MetadataErrorCode,
    MetadataIdentificationStatus,
    MetadataPolicy,
    RetryPolicy,
)
from mediaflow.domain.metadata_correction import MetadataCorrectionSelection
from mediaflow.domain.metadata_review import MetadataSelection
from mediaflow.domain.naming import (
    MissingVariableStrategy,
    NamingContext,
    NamingError,
    NamingErrorCode,
    NamingMediaTypeMode,
    NamingPolicy,
    NamingResult,
)
from mediaflow.domain.notification import (
    WebhookDefinition,
    accepted_webhook_definition,
    redact_webhook_url_value,
)
from mediaflow.domain.organizer import (
    ConflictStrategy,
    ConflictType,
    DestinationComposition,
    DirectoryCleanupMode,
    OrganizeOperationType,
    OrganizePolicy,
    compose_destination,
)
from mediaflow.domain.parser import FileContext, ParseResult
from mediaflow.domain.recognition import (
    COLLECTION_FIELDS,
    NUMERIC_FIELDS,
    STRING_FIELDS,
    AtomicCondition,
    ConditionField,
    ConditionOperator,
    LogicalCondition,
    LogicalOperator,
    PolicyReference,
    PolicyResolutionError,
    RecognitionResult,
    RecognitionStatus,
    RecognitionType,
    RecognitionTypePolicy,
    ResolvedRecognitionPolicy,
)
from mediaflow.domain.storage import (
    StorageCapabilities,
    StorageEntry,
    StorageError,
    StorageErrorCode,
)
from mediaflow.infrastructure.metadata_provider_bootstrap import MetadataProviderBootstrapError
from mediaflow.infrastructure.runtime_configuration import (
    create_storage_from_definition,
    load_managed_runtime_configuration,
    load_runtime_configuration,
    load_storage_definition,
)
from mediaflow.infrastructure.strategy_user_configuration import (
    parse_classification_policy,
    parse_organize_policy,
)

if TYPE_CHECKING:
    from mediaflow.application.metadata import MetadataProviderRegistry


def __getattr__(name: str) -> object:
    """Resolve the preserved Provider test double without a static class binding."""

    if name == "MetadataProviderRegistry":
        from mediaflow.application.metadata import MetadataProviderRegistry

        return MetadataProviderRegistry
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


# The current settings page owns first-Draft creation/resume, the setup flow,
# checked validation and checked activation.  The Storage workspace only
# continues that journey, so it links to this one fixed canonical same-origin
# route.  It is a constant, never an operator-supplied redirect target, and it
# carries no token, claim or revision identifier.
_V2_SETTINGS_PATH = "/configuration"


class _DestinationPreviewFailure(ValueError):
    def __init__(self, category: str, message: str) -> None:
        super().__init__(message)
        self.category = category


class _DestinationPrecheckMutationError(ReadOnlyStorageMutationError):
    pass


class _ReadOnlyDestinationStorage(ReadOnlyStorageGuard):
    _MAX_RECORDED_READS = 128

    def __init__(self, storage) -> None:
        super().__init__(storage)
        self.read_operations: list[str] = []
        self.read_operation_count = 0
        self.last_storage_error: StorageError | None = None

    def _record(self, operation: str, path: str) -> None:
        self.read_operation_count += 1
        if len(self.read_operations) < self._MAX_RECORDED_READS:
            self.read_operations.append(f"{operation}:{path}")

    def exists(self, path: str) -> bool:
        self._record("exists", path)
        try:
            return super().exists(path)
        except StorageError as error:
            self.last_storage_error = error
            raise

    def stat(self, path: str):
        self._record("stat", path)
        try:
            return super().stat(path)
        except StorageError as error:
            self.last_storage_error = error
            raise

    def _mutation_error(self, operation: str) -> _DestinationPrecheckMutationError:
        return _DestinationPrecheckMutationError(
            f"destination precheck forbids Storage mutation: {operation}"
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


@dataclass(frozen=True)
class _DestinationResolution:
    normalized_input: dict[str, object]
    resolved: ResolvedRecognitionPolicy
    organize_policy: OrganizePolicy
    naming: NamingResult
    classification: ClassificationResult
    library: dict[str, object]
    composition: DestinationComposition


class ConfigurationObjectService:
    """Edit the three Phase 22.3 objects inside one managed Draft document."""

    _SECTIONS = {
        ConfigurationObjectKind.STORAGE: "storages",
        ConfigurationObjectKind.RESOURCE_LIBRARY: "resourceLibraries",
        ConfigurationObjectKind.MEDIA_LIBRARY: "mediaLibraries",
        ConfigurationObjectKind.RECOGNITION_TYPE: "recognitionTypes",
        ConfigurationObjectKind.RECOGNITION_RULE: "recognitionRules",
        ConfigurationObjectKind.RECOGNITION_TYPE_POLICY: "recognitionTypePolicies",
        ConfigurationObjectKind.METADATA_POLICY: "metadataPolicies",
        ConfigurationObjectKind.NAMING_POLICY: "namingPolicies",
        ConfigurationObjectKind.CLASSIFICATION_POLICY: "classificationPolicies",
        ConfigurationObjectKind.ORGANIZE_POLICY: "organizePolicies",
        ConfigurationObjectKind.SCHEDULE: "automationTaskDefinitions",
        ConfigurationObjectKind.WEBHOOK_DEFINITION: "webhooks",
    }
    _MAX_OBJECT_BYTES = 64 * 1024
    _SETUP_CHECK_TIMEOUT_SECONDS = 10.0
    _SETUP_CHECK_CAPACITY = 1
    _STORAGE_FIELDS = {
        "id",
        "name",
        "type",
        "rootPath",
        "readOnly",
        "enabled",
        "options",
    }
    #: Historical provider fields kept at the Storage object level.  They are
    #: read back for an old projection and merged into ``options`` when that
    #: object is edited, but they are never accepted on a new Save.
    _STORAGE_LEGACY_OPTION_FIELDS = {
        "tokenEnv",
        "baseUrl",
        "usernameEnv",
        "passwordEnv",
        "host",
        "share",
        "domain",
        "port",
        "operationTimeout",
        "accessKeyEnv",
        "secretKeyEnv",
        "sessionTokenEnv",
        "bucket",
        "endpoint",
        "region",
        "forcePathStyle",
        "connectTimeout",
        "requestTimeout",
        "maxConcurrency",
        "maxRetries",
        "pageSize",
        "multipartThreshold",
        "multipartPartSize",
    }
    _STORAGE_SECRET_ENV_FIELDS = {
        "openlist": ("tokenEnv",),
        "smb": ("usernameEnv", "passwordEnv"),
        "s3": ("accessKeyEnv", "secretKeyEnv", "sessionTokenEnv"),
        "r2": ("accessKeyEnv", "secretKeyEnv", "sessionTokenEnv"),
        "s3-compatible": ("accessKeyEnv", "secretKeyEnv", "sessionTokenEnv"),
    }
    _RESOURCE_FIELDS = {
        "id",
        "name",
        "storageId",
        "storagePath",
        "displayRootPath",
        "enabled",
        "extensions",
        "maxDepth",
        "includeRules",
        "excludeRules",
        "stability",
    }
    _RESOURCE_LIBRARY_SAVE_FIELDS = {"id", "name", "storageId", "storagePath", "enabled"}
    #: The supported include/exclude/stability policy a ResourceLibrary Save or
    #: edit may carry.  The Files drawer exposes these deliberately as an
    #: *optional* set: omitting them preserves the exact legacy defaults and
    #: every unexposed field of an existing object.
    _RESOURCE_LIBRARY_POLICY_FIELDS = ("includeRules", "excludeRules", "stability")
    _RESOURCE_STABILITY_FIELDS = {
        "minimumAgeSeconds",
        "modifiedThresholdSeconds",
        "stableSizeDurationSeconds",
    }
    _RESOURCE_SCAN_RULE_FIELDS = {"kind", "pattern"}
    _RESOURCE_LIBRARY_SAVE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
    _MEDIA_FIELDS = {"id", "name", "storageId", "rootPath", "enabled"}
    _MEDIA_LIBRARY_SAVE_FIELDS = {"id", "name", "storageId", "rootPath", "enabled"}
    _MEDIA_LIBRARY_SAVE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
    _STORAGE_SAVE_FIELDS = {"id", "name", "type", "rootPath", "readOnly", "enabled", "options"}
    _STORAGE_SAVE_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
    _RECOGNITION_TYPE_FIELDS = {"id", "name", "description", "enabled"}
    _RECOGNITION_RULE_FIELDS = {
        "id",
        "name",
        "condition",
        "outputRecognitionType",
        "enabled",
        "priority",
        "score",
        "stopOnMatch",
        "description",
    }
    _RECOGNITION_TYPE_POLICY_FIELDS = {
        "id",
        "name",
        "recognitionType",
        "metadataPolicy",
        "namingPolicy",
        "classificationPolicy",
        "organizePolicy",
        "enabled",
        "priority",
    }
    _METADATA_POLICY_FIELDS = METADATA_POLICY_CONFIGURATION_FIELDS
    _NAMING_POLICY_FIELDS = {
        "id",
        "name",
        "description",
        "enabled",
        "mediaTypeMode",
        "directoryTemplate",
        "filenameTemplate",
        "seriesDirectoryTemplate",
        "seasonDirectoryTemplate",
        "episodeFilenameTemplate",
        "multiEpisodeFileTemplate",
        "missingVariableStrategy",
        "maxComponentLength",
    }
    _NAMING_SAMPLE_FIELDS = {
        "path",
        "title",
        "originalTitle",
        "mediaType",
        "recognitionType",
        "provider",
        "providerId",
        "year",
        "season",
        "episode",
        "episodes",
        "episodeTitle",
        "resolution",
        "source",
        "videoCodec",
        "audio",
        "hdr",
        "version",
        "releaseGroup",
        "extension",
    }
    _CLASSIFICATION_POLICY_FIELDS = {
        "id",
        "name",
        "description",
        "enabled",
        "priority",
        "rules",
    }
    _CLASSIFICATION_RULE_FIELDS = {
        "id",
        "name",
        "priority",
        "enabled",
        "confidence",
        "description",
        "conditions",
        "result",
    }
    _CLASSIFICATION_CONDITION_FIELDS = {
        "mediaType",
        "mediaTypes",
        "genres",
        "countries",
        "languages",
        "canonicalYear",
        "yearMin",
        "yearMax",
        "keywords",
    }
    _CLASSIFICATION_RESULT_FIELDS = {
        "mediaLibraryId",
        "path",
    }
    _CLASSIFICATION_SAMPLE_FIELDS = {
        "path",
        "title",
        "originalTitle",
        "mediaType",
        "recognitionType",
        "year",
        "genres",
        "countries",
        "languages",
        "keywords",
        "overview",
    }
    _ORGANIZE_POLICY_FIELDS = {
        "id",
        "operation",
        "conflictStrategy",
        "duplicateDetection",
        "rollback",
        "sourceDirectoryCleanup",
        "attachments",
    }
    _AUTOMATION_TASK_DEFINITION_FIELDS = {
        "id",
        "name",
        "enabled",
        "resourceLibraryId",
        "sourceScope",
        "mode",
        "runMode",
        "intervalSeconds",
        "cron",
        "timezone",
        "itemLimit",
        "limit",
        "schedule",
    }
    _WEBHOOK_FIELDS = {
        "id",
        "url",
        "secretEnv",
        "events",
        "enabled",
        "timeoutSeconds",
        "maxAttempts",
        "baseRetrySeconds",
        "maxRetrySeconds",
    }

    def __init__(
        self,
        managed: ManagedConfigurationService,
        *,
        setup_check_timeout_seconds: float = _SETUP_CHECK_TIMEOUT_SECONDS,
        metadata_provider_registry_factory: (
            Callable[[tuple[str, ...]], MetadataProviderRegistry] | None
        ) = None,
        storage_adapters: Mapping[str, object] | None = None,
        storage_browser_cursor_secret: bytes | str | None = None,
    ) -> None:
        if (
            isinstance(setup_check_timeout_seconds, bool)
            or not isinstance(setup_check_timeout_seconds, (int, float))
            or setup_check_timeout_seconds <= 0
            or setup_check_timeout_seconds > 60
        ):
            raise ValueError("setup check timeout must be greater than 0 and at most 60 seconds")
        self._managed = managed
        self._repository = managed.repository
        self._setup_check_timeout_seconds = float(setup_check_timeout_seconds)
        self._metadata_provider_registry_factory = metadata_provider_registry_factory
        self._storage_adapters = dict(storage_adapters or {})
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
        self._setup_check_capacity = BoundedSemaphore(self._SETUP_CHECK_CAPACITY)
        self._setup_check_state_lock = Lock()
        self._setup_checks_in_flight = 0
        self._setup_check_executor = ThreadPoolExecutor(
            max_workers=self._SETUP_CHECK_CAPACITY,
            thread_name_prefix="mediaflow-setup-check",
        )

    @property
    def setup_checks_in_flight(self) -> int:
        with self._setup_check_state_lock:
            return self._setup_checks_in_flight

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

    def _acquire_setup_check(self) -> bool:
        if not self._setup_check_capacity.acquire(blocking=False):
            return False
        with self._setup_check_state_lock:
            self._setup_checks_in_flight += 1
        return True

    def _release_setup_check(self) -> None:
        with self._setup_check_state_lock:
            self._setup_checks_in_flight -= 1
        self._setup_check_capacity.release()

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
        run_checks: bool = True,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        replace_active: bool = False,
        audit_context: dict[str, object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Publish one complete candidate through the shared checked boundary."""

        def readiness(revision: ManagedConfigurationRevision) -> None:
            if run_checks:
                self._checked_successor_evidence(revision, actor=actor)

        return self._managed.publish_document(
            document,
            actor=actor,
            expected_active_revision_id=expected_active_revision_id,
            expected_active_version=expected_active_version,
            expected_active_digest=expected_active_digest,
            readiness=readiness,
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
    ) -> ManagedConfigurationRevision:
        """Apply one object command and publish the checked successor directly.

        The candidate staging revision is not an operator-recoverable draft: a
        validation, evidence or activation refusal removes it and its dedicated
        evidence while the previous Active remains authoritative.
        """

        if not isinstance(kind, ConfigurationObjectKind):
            raise ValueError("configuration object kind is required")
        source = None
        if source_revision_id is not None:
            try:
                source = self._managed.require(source_revision_id)
            except LookupError:
                source = None
        if source is not None and source.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        }:
            source = None
        active = self._managed.active()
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
        if expected_version not in {base_version, current_version}:
            raise ConfigurationVersionConflict(
                "the displayed configuration is stale; reload before saving",
                revision_id=source.revision_id
                if source is not None
                else (active.revision_id if active is not None else None),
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
            base_active_revision_id=active.revision_id if active is not None else None,
            actor=actor,
        )
        discard = getattr(self._repository, "discard_revision", None)

        def _discard() -> None:
            if callable(discard):
                audit = self._managed._audit(
                    draft,
                    "publish_candidate_discarded",
                    actor,
                    {"revisionId": draft.revision_id, "status": "discarded"},
                )
                discard(draft.revision_id, audit)

        try:
            if action == "copy":
                edited = self.copy_object(
                    draft.revision_id,
                    kind,
                    object_id=str(object_id),
                    new_object_id=new_object_id,
                    new_name=new_name,
                    expected_version=draft.version,
                    actor=actor,
                )
            elif action in {"enable", "disable"}:
                edited = self.set_object_enabled(
                    draft.revision_id,
                    kind,
                    object_id=str(object_id),
                    enabled=action == "enable",
                    expected_version=draft.version,
                    actor=actor,
                )
            else:
                if value is None and not delete:
                    raise ValueError("configuration object update requires an object")
                edited = self.mutate(
                    draft.revision_id,
                    kind,
                    object_id=object_id,
                    value=value,
                    expected_version=draft.version,
                    actor=actor,
                    delete=delete,
                    audit_metadata=audit_metadata,
                )
            validated = self._managed.validate(edited.revision_id, actor=actor)
            if validated.status is not ManagedConfigurationStatus.VALIDATED:
                detail = "; ".join(validated.validation_errors) or "validation failed"
                raise ValueError(f"configuration candidate failed validation: {detail}")
            if kind not in {
                ConfigurationObjectKind.WEBHOOK_DEFINITION,
                ConfigurationObjectKind.SCHEDULE,
            }:
                self._checked_successor_evidence(validated, actor=actor)
            if before_publish is not None:
                before_publish(validated)
            source_audit_context = self._managed.transient_audit_context(validated.revision_id)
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
        except Exception:
            _discard()
            raise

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
        from that immutable document, runs the existing read-only admission gates,
        and delegates publication to the normal checked activation boundary.  It
        never creates workflow work or calls a mutating Storage operation.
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
            str(item.get("id")): item
            for item in self._canonical_objects(active.document, "storages")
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

        current_resources = self._canonical_objects(active.document, "resourceLibraries")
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

        self._checked_successor_evidence(
            validated, actor=actor, preferred_resource_id=str(normalized["id"])
        )

        try:
            return self.activate_checked(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
            )
        except ResourceLibrarySaveError:
            raise
        except ConfigurationActivationConflict as error:
            if error.current_revision_id is not None:
                raise
            raise ResourceLibrarySaveError(
                "resource_library_evidence_failed",
                "checked activation admission failed; the previous Active remains in use",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action=(
                    error.next_action or "refresh the current Active configuration and retry Save"
                ),
            ) from error
        except ConfigurationVersionConflict:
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
                            for item in self._canonical_objects(validated.document, "storages")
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
                for item in self._canonical_objects(validated.document, "resourceLibraries")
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
                    recognition_types = self._canonical_objects(
                        validated.document, "recognitionTypes"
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
            str(item.get("id")): item
            for item in self._canonical_objects(active.document, "storages")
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
            for storage in cls._canonical_objects(active.document, "storages")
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

        self._checked_successor_evidence(validated, actor=actor, preferred_resource_id=None)

        try:
            return self.activate_checked(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
            )
        except ResourceLibrarySaveError:
            raise
        except ConfigurationActivationConflict as error:
            if error.current_revision_id is not None:
                raise
            raise ResourceLibrarySaveError(
                "resource_library_evidence_failed",
                "checked activation admission failed; the previous Active remains in use",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action=(
                    error.next_action
                    or "refresh the current Active configuration and retry removal"
                ),
            ) from error
        except ConfigurationVersionConflict:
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

    def _active_resource_library(self, active: ManagedConfigurationRevision, resource_library_id):
        resource = next(
            (
                item
                for item in self._canonical_objects(active.document, "resourceLibraries")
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

        The command mirrors the ResourceLibrary Save boundary for the
        MediaLibrary configuration section: it captures Active once, composes a
        fresh successor from that immutable document, runs the shared read-only
        admission gates, and publishes only through the checked activation
        boundary.  It never creates workflow work, never calls a mutating
        Storage operation, and never touches the ResourceLibrary section.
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
            str(item.get("id")): item
            for item in self._canonical_objects(active.document, "storages")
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

        current_libraries = self._canonical_objects(active.document, "mediaLibraries")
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

        self._checked_successor_evidence(
            validated, actor=actor, preferred_resource_id=None, code_prefix="media_library"
        )

        try:
            return self.activate_checked(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
            )
        except ResourceLibrarySaveError:
            raise
        except ConfigurationActivationConflict as error:
            if error.current_revision_id is not None:
                raise
            raise ResourceLibrarySaveError(
                "media_library_evidence_failed",
                "checked activation admission failed; the previous Active remains in use",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action=(
                    error.next_action or "refresh the current Active configuration and retry Save"
                ),
            ) from error
        except ConfigurationVersionConflict:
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
            str(item.get("id")): item
            for item in self._canonical_objects(active.document, "storages")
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
                "the successor without the MediaLibrary failed complete configuration validation",
                status=422,
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action="inspect the validation errors, then retry the removal",
            )

        self._checked_successor_evidence(
            validated, actor=actor, preferred_resource_id=None, code_prefix="media_library"
        )

        try:
            return self.activate_checked(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
            )
        except ResourceLibrarySaveError:
            raise
        except ConfigurationActivationConflict as error:
            if error.current_revision_id is not None:
                raise
            raise ResourceLibrarySaveError(
                "media_library_evidence_failed",
                "checked activation admission failed; the previous Active remains in use",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action=(
                    error.next_action
                    or "refresh the current Active configuration and retry removal"
                ),
            ) from error
        except ConfigurationVersionConflict:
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

    def _active_media_library(self, active: ManagedConfigurationRevision, media_library_id):
        library = next(
            (
                item
                for item in self._canonical_objects(active.document, "mediaLibraries")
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

    def _active_storage(self, active: ManagedConfigurationRevision, storage_id: str):
        storage = next(
            (
                item
                for item in self._canonical_objects(active.document, "storages")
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
    def storage_form_document(cls, storage: Mapping[str, object]) -> dict[str, object]:
        """Project one Storage object into the typed Add/Edit form contract.

        Only the allowlisted form fields and the supported provider options
        travel to the operator.  Option values are deployment-owned environment
        variable *names* plus bounded provider settings; a literal credential
        is rejected by the domain validator, so no secret value can appear in
        prefill, confirmation or a Save response.  ``secretReadiness`` reports
        each reference's SET/UNSET deployment state, never its value.
        """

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
            "secretReadiness": cls._storage_secret_readiness(storage_type, options),
        }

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

        base = cls._storage_options(current)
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
            "active": active.summary(),
            "sideEffects": "none",
        }

    def save_storage(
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
        """Save one Storage Add/Edit candidate as a managed successor.

        The command mirrors the page-local ResourceLibrary and MediaLibrary
        Save boundary for the Storage workspace: it captures the exact Active
        snapshot used to open the form, composes one complete successor from
        that immutable document, runs full dependency-graph validation plus
        the applicable exact-successor read-only Storage checks, offline
        Recognition Strategy Test and destination precheck, prepares the
        runtime binding and publishes only through checked atomic activation.
        It never creates workflow work, never calls a mutating Storage
        operation and never returns a secret value.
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
            raise ConfigurationVersionConflict(
                "Storage Save is stale; refresh the Active configuration before saving",
                revision_id=active.revision_id,
                current_version=active.revision_sequence or active.version,
                current_digest=active.digest,
            )

        existing = next(
            (
                item
                for item in self._canonical_objects(active.document, "storages")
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
            edited = self.mutate(
                draft.revision_id,
                ConfigurationObjectKind.STORAGE,
                object_id=storage_id if edit else None,
                value=normalized,
                expected_version=draft.version,
                actor=actor,
                audit_action="storage_edit" if edit else "storage_save",
                audit_metadata={"surface": "storage", "candidate": normalized},
            )
        except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
            raise
        except Exception as error:
            raise ResourceLibrarySaveError(
                "storage_persistence_failed",
                "the Storage candidate could not be persisted; the previous Active remains in use",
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

        self._checked_successor_evidence(
            validated,
            actor=actor,
            code_prefix="storage",
            additional_storage_ids=(storage_id,) if enabled else (),
        )

        try:
            return self.activate_checked(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
            )
        except ResourceLibrarySaveError:
            raise
        except ConfigurationActivationConflict as error:
            if error.current_revision_id is not None:
                raise
            raise ResourceLibrarySaveError(
                "storage_evidence_failed",
                "checked activation admission failed; the previous Active remains in use",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action=(
                    error.next_action or "refresh the current Active configuration and retry Save"
                ),
            ) from error
        except ConfigurationVersionConflict:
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
        projected = self.storage_form_document(candidate)
        save_candidate = {
            key: projected[key]
            for key in ("id", "name", "type", "rootPath", "readOnly", "enabled", "options")
        }
        return self.save_storage(
            save_candidate,
            actor=actor,
            before_publish=before_publish,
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
        )
        source = self._active_storage(active, storage_id)
        if not enabled:
            for section in ("resourceLibraries", "mediaLibraries"):
                for item in self._canonical_objects(active.document, section):
                    if item.get("storageId") == storage_id and item.get("enabled", True) is True:
                        raise ResourceLibrarySaveError(
                            "storage_disable_referenced",
                            (
                                f"cannot disable Storage {storage_id!r} while an enabled "
                                f"{section} depends on it"
                            ),
                            status=409,
                            durable_state="active_preserved",
                            next_action=f"repoint or disable the affected {section}, then retry",
                        )
        projected = self.storage_form_document(source)
        candidate = {
            key: projected[key]
            for key in ("id", "name", "type", "rootPath", "readOnly", "enabled", "options")
        }
        candidate["enabled"] = enabled
        return self.save_storage(
            candidate,
            actor=actor,
            before_publish=before_publish,
            expected_revision_id=active.revision_id,
            expected_version=active.revision_sequence or active.version,
            expected_digest=active.digest,
            edit=True,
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
    ) -> ManagedConfigurationRevision:
        """Remove only an unreferenced Storage configuration through checked activation."""
        active = self._require_storage_command_active(
            storage_id,
            expected_revision_id=expected_revision_id,
            expected_version=expected_version,
            expected_digest=expected_digest,
            action="remove",
        )
        source = self._active_storage(active, storage_id)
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
        self._checked_successor_evidence(validated, actor=actor, code_prefix="storage_removal")
        try:
            return self.activate_checked(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
            )
        except ConfigurationActivationConflict:
            raise
        except Exception as error:
            raise ResourceLibrarySaveError(
                "storage_persistence_failed",
                "the Storage successor could not be published; the previous Active remains in use",
                status=503,
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry removal",
            ) from error

    def _require_storage_command_active(
        self,
        storage_id: str,
        *,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        action: str,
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
            raise ResourceLibrarySaveError(
                f"storage_{action}_stale",
                f"the Storage {action} decision is stale; the current Active remains in use",
                status=409,
                durable_state="active_preserved",
                next_action="refresh the Active Storage inventory and review the action again",
            )
        self._active_storage(active, storage_id)
        return active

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
                "recognitionTypes": self._objects(document, "recognitionTypes"),
                "recognitionRules": self._objects(document, "recognitionRules"),
                "recognitionTypePolicies": self._objects(document, "recognitionTypePolicies"),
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

    storage_browser = browse_storage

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
        values = self._canonical_objects(revision.document, section)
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
            for item in self._canonical_objects(updated.document, section)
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

    select_storage_path = select_storage_directory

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
                else cls._canonical_objects(document, section)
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
            else self._canonical_objects(revision.document, section)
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
    ) -> ManagedConfigurationRevision:
        """Copy one managed configuration object as a new, disabled Draft object."""

        section = self._section(kind)
        revision = self._managed.require(revision_id)
        values = (
            self._automation_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.SCHEDULE
            else self._webhook_definition_objects(revision.document)
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            else self._canonical_objects(revision.document, section)
        )
        source = next((item for item in values if item.get("id") == object_id), None)
        if source is None:
            raise LookupError(f"{section} {object_id!r} was not found")
        candidate = (
            self._accepted_webhook_for_draft_write(source)
            if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            else copy.deepcopy(source)
        )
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
            audit_metadata={"sourceId": object_id},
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
            else self._canonical_objects(revision.document, section)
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

    def recognition_strategy_test(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        resource_library_id: str,
        synthetic_path: str,
        live_metadata: bool = False,
        allow_active: bool = False,
    ) -> RecognitionStrategyTestEvidence:
        with self._strategy_test_operation_lock:
            return self._run_recognition_strategy_test(
                revision_id,
                expected_version=expected_version,
                expected_digest=expected_digest,
                actor=actor,
                resource_library_id=resource_library_id,
                synthetic_path=synthetic_path,
                live_metadata=live_metadata,
                allow_active=allow_active,
            )

    def naming_preview(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        policy_id: str,
        sample: Mapping[str, object],
        allow_active: bool = False,
    ) -> NamingPreviewEvidence:
        revision = self._managed.require(revision_id)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        } and not (allow_active and revision.status is ManagedConfigurationStatus.ACTIVE):
            raise ConfigurationVersionConflict(
                "naming preview requires a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "naming preview requires the exact current revision; reload before previewing",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="current_draft_and_prior_preview_preserved",
                next_action="reload the revision and explicitly rerun naming preview",
            )
        normalized_input: dict[str, object] = {}
        try:
            if not isinstance(policy_id, str) or not policy_id.strip() or len(policy_id) > 64:
                raise ValueError("NamingPolicy ID must be bounded and non-empty")
            normalized_input, context = self._naming_context(sample)
            policies = tuple(
                self._naming_policy(value)
                for value in self._canonical_objects(revision.document, "namingPolicies")
            )
            result = NamingPreviewService(NamingPolicyRegistry(policies)).preview(
                context, policy_id
            )
            missing = [
                warning.split(":", 1)[1]
                for warning in result.warnings
                if warning.startswith("missing_variable:")
            ]
            policy = next(item for item in policies if item.policy_id == policy_id)
            result_document = {
                "appliedPolicyId": result.policy_id,
                "recognitionType": result.recognition_type_id,
                "mediaType": result.media_type.value if result.media_type else None,
                "directory": "/".join(result.directory_segments),
                "directorySegments": list(result.directory_segments),
                "filename": result.filename,
                "renderedVariables": {
                    key: self._bounded_utf8(value, 512)
                    for key, value in result.rendered_variables
                    if key != "episode_numbers"
                },
                "sanitizationChanges": list(result.sanitization_changes),
                "missingVariableStrategy": policy.missing_variable_strategy.value,
                "missingVariableDecisions": [
                    {
                        "variable": name,
                        "decision": policy.missing_variable_strategy.value,
                    }
                    for name in missing
                ],
                "warnings": [self._bounded_utf8(value, 384) for value in result.warnings[:32]],
            }
            evidence = NamingPreviewEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationNamingPreviewStatus.COMPLETED,
                datetime.now(UTC),
                actor,
                policy_id,
                normalized_input,
                result_document,
                message="Naming preview completed through the configured production naming engine",
                next_action=(
                    "review the rendered name, then correct and rerun or validate the Draft"
                ),
            )
        except (NamingError, ValueError) as error:
            category = error.code.value if isinstance(error, NamingError) else "invalid_input"
            evidence = NamingPreviewEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationNamingPreviewStatus.FAILED,
                datetime.now(UTC),
                actor,
                (
                    policy_id
                    if isinstance(policy_id, str) and policy_id.strip() and len(policy_id) <= 64
                    else "invalid"
                ),
                normalized_input or {"mode": "invalid"},
                failure_category=category,
                message=f"Naming preview failed ({category})",
                next_action=(
                    "correct the named policy field or sample, then explicitly rerun preview"
                ),
            )
        return self._save_evidence(evidence, "save_naming_preview", revision)

    @classmethod
    def _section_kind(cls, section: str) -> ConfigurationObjectKind:
        """The managed object kind that owns one document section.

        Object-scoped analysis resolves a submitted family back to the exact
        authority its normalization uses, so it can never apply a different
        field allowlist or bound than Save.
        """

        for kind, owned in cls._SECTIONS.items():
            if owned == section:
                return kind
        raise ValueError(f"{section!r} is not an editable configuration section")

    @classmethod
    def _metadata_policy_from_value(cls, value: Mapping[str, object]) -> MetadataPolicy:
        """Build one runtime MetadataPolicy from the exact normalized document value."""

        normalized = cls._normalize(ConfigurationObjectKind.METADATA_POLICY, value)
        return MetadataPolicy(
            str(normalized["id"]),
            str(normalized["providerId"]),
            None,
            normalized.get("language"),
            normalized.get("region"),
            str(normalized["name"]),
            MediaQueryType(normalized["mediaQueryType"])
            if normalized.get("mediaQueryType")
            else None,
            float(normalized["automaticThreshold"]),
            float(normalized["confirmationThreshold"]),
            float(normalized["minimumScoreGap"]),
            float(normalized["timeout"]),
            RetryPolicy(int(normalized["retryCount"])),
            CachePolicy(),
            int(normalized["maxCandidates"]),
            int(normalized["maxSearchPages"]),
            int(normalized["maxProviderRequests"]),
            int(normalized["maxCandidateEnrichments"]),
            bool(normalized["enabled"]),
        )

    @staticmethod
    def _organize_policy_warnings(policy: OrganizePolicy) -> list[str]:
        """The explicit high-risk/destructive warnings one OrganizePolicy declares."""

        warnings: list[str] = []
        if policy.conflict_strategy is ConflictStrategy.OVERWRITE:
            warnings.append(
                "conflictStrategy=overwrite grants explicit destination replacement authority"
            )
        if policy.source_directory_cleanup.mode is not DirectoryCleanupMode.NONE:
            warnings.append(
                "sourceDirectoryCleanup grants explicit source-directory delete authority"
            )
        if policy.operation is OrganizeOperationType.MOVE and not policy.rollback.enabled:
            warnings.append("rollback is disabled for Move; partial effects may remain")
        if policy.operation in {
            OrganizeOperationType.HARD_LINK,
            OrganizeOperationType.SOFT_LINK,
        }:
            warnings.append(
                f"{policy.operation.value} has no fallback to Copy or Move; unsupported "
                "capability is a failure"
            )
        return warnings

    def _load_runtime_for_analysis(self, revision: ManagedConfigurationRevision):
        """Load the validated managed runtime for the complete-flow check only.

        This is the *complete* graph, so a whole-runtime load is exactly what the
        complete-flow entry must perform; the independent object analysis never
        calls it.  The check consumes an already published Active snapshot, so it
        uses the same published-snapshot boundary as every other runtime consumer:
        after an explicit offline restore the immutable snapshot may still carry
        the pre-restore locator, while the effective runtime always opens the
        database the bootstrap selected.  New candidate input remains on the
        strict managed loader used by publication.
        """

        return self._managed.load_published_runtime(revision.document)

    @classmethod
    def _naming_policy(cls, value: Mapping[str, object]) -> NamingPolicy:
        normalized = cls._normalize(ConfigurationObjectKind.NAMING_POLICY, value)
        return NamingPolicy(
            str(normalized["id"]),
            str(normalized["name"]),
            str(normalized["directoryTemplate"]),
            str(normalized["filenameTemplate"]),
            str(normalized["seriesDirectoryTemplate"]),
            str(normalized["seasonDirectoryTemplate"]),
            str(normalized["episodeFilenameTemplate"]),
            str(normalized["multiEpisodeFileTemplate"]),
            str(normalized["description"]),
            bool(normalized["enabled"]),
            NamingMediaTypeMode(str(normalized["mediaTypeMode"])),
            MissingVariableStrategy(str(normalized["missingVariableStrategy"])),
            max_component_length=int(normalized["maxComponentLength"]),
        )

    @classmethod
    def _naming_context(
        cls, sample: Mapping[str, object]
    ) -> tuple[dict[str, object], NamingContext]:
        if not isinstance(sample, Mapping):
            raise ValueError("naming preview sample must be an object")
        unknown = set(sample).difference(cls._NAMING_SAMPLE_FIELDS)
        if unknown:
            raise ValueError(
                f"naming preview sample contains unsupported field {sorted(unknown)[0]!r}"
            )
        path = sample.get("path")
        if path is not None:
            if (
                len(sample) != 1
                or not isinstance(path, str)
                or not path.strip()
                or len(path) > 4096
            ):
                raise ValueError("path mode requires one bounded non-empty path field")
            if "\x00" in path:
                raise ValueError("naming preview path must not contain NUL")
            pure = PurePath(path.replace("\\", "/"))
            filename = pure.name
            parsed = MediaParserService().parse(
                FileContext(
                    "offline-preview",
                    "offline-preview",
                    path,
                    filename,
                    tuple(pure.parts[:-1]),
                    filename.rsplit(".", 1)[1] if "." in filename else "",
                    str(pure.parent),
                )
            )
            media_type = (
                MediaType.TV
                if parsed.season is not None or parsed.episode is not None
                else MediaType.MOVIE
            )
            # Persist only the basename/parse mode. The operator-supplied path is
            # used locally by the parser and is not retained as preview evidence.
            normalized = {"mode": "path", "filename": filename}
            title = parsed.title_candidate
            recognition_type = "preview-tv" if media_type is MediaType.TV else "preview-movie"
            identity = MediaIdentity(
                "offline-preview",
                "synthetic",
                media_type,
                title,
                year=parsed.year,
                season=parsed.season,
                episode=parsed.episode,
                episodes=parsed.episodes,
                recognition_type_id=recognition_type,
            )
            return normalized, NamingContext(
                recognition_type, identity, parsed, filename, parsed.extension
            )
        title = cls._preview_text(sample.get("title"), "title", 512, required=True)
        media_type_value = sample.get("mediaType", "movie")
        try:
            media_type = MediaType(media_type_value)
        except (TypeError, ValueError) as error:
            raise ValueError("naming preview mediaType must be movie or tv") from error
        if media_type not in {MediaType.MOVIE, MediaType.TV}:
            raise ValueError("naming preview mediaType must be movie or tv")
        recognition_type = cls._preview_text(
            sample.get("recognitionType", "preview"), "recognitionType", 64, required=True
        )
        extension = cls._preview_text(
            sample.get("extension", "mkv"), "extension", 16, required=True
        )
        if not re.fullmatch(r"[A-Za-z0-9]{1,16}", extension):
            raise ValueError("naming preview extension is invalid")
        episodes_value = sample.get("episodes", [])
        if not isinstance(episodes_value, list) or len(episodes_value) > 32:
            raise ValueError("naming preview episodes must be a bounded array")
        episodes = tuple(cls._preview_int(item, "episode", 0, 9999) for item in episodes_value)
        year = cls._preview_optional_int(sample.get("year"), "year", 0, 9999)
        season = cls._preview_optional_int(sample.get("season"), "season", 0, 9999)
        episode = cls._preview_optional_int(sample.get("episode"), "episode", 0, 9999)
        parsed = ParseResult(
            title,
            year=year,
            season=season,
            episode=episode,
            episodes=episodes,
            resolution_tag=cls._preview_text(sample.get("resolution"), "resolution", 64),
            source_tag=cls._preview_text(sample.get("source"), "source", 64),
            video_codec_tag=cls._preview_text(sample.get("videoCodec"), "videoCodec", 64),
            audio_tag=cls._preview_text(sample.get("audio"), "audio", 64),
            hdr_tag=cls._preview_text(sample.get("hdr"), "hdr", 64),
            version_tag=cls._preview_text(sample.get("version"), "version", 64),
            release_group=cls._preview_text(sample.get("releaseGroup"), "releaseGroup", 128),
            original_filename=f"{title}.{extension}",
            extension=extension.lower(),
        )
        identity = MediaIdentity(
            cls._preview_text(
                sample.get("provider", "offline-preview"), "provider", 64, required=True
            ),
            cls._preview_text(
                sample.get("providerId", "synthetic"), "providerId", 128, required=True
            ),
            media_type,
            title,
            original_title=cls._preview_text(sample.get("originalTitle"), "originalTitle", 512),
            year=year,
            season=season,
            episode=episode,
            episodes=episodes,
            episode_title=cls._preview_text(sample.get("episodeTitle"), "episodeTitle", 512),
            recognition_type_id=recognition_type,
        )
        normalized = {"mode": "synthetic", **copy.deepcopy(dict(sample))}
        return normalized, NamingContext(
            recognition_type, identity, parsed, parsed.original_filename, parsed.extension
        )

    @staticmethod
    def _preview_text(
        value: object, label: str, maximum: int, *, required: bool = False
    ) -> str | None:
        if value is None and not required:
            return None
        if (
            not isinstance(value, str)
            or (required and not value.strip())
            or len(value) > maximum
            or "\x00" in value
        ):
            raise ValueError(f"naming preview {label} must be bounded text")
        return value

    @staticmethod
    def _preview_int(value: object, label: str, minimum: int, maximum: int) -> int:
        if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
            raise ValueError(f"naming preview {label} is out of bounds")
        return value

    @classmethod
    def _preview_optional_int(
        cls, value: object, label: str, minimum: int, maximum: int
    ) -> int | None:
        return None if value is None else cls._preview_int(value, label, minimum, maximum)

    def classification_preview(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        policy_id: str,
        sample: Mapping[str, object],
        allow_active: bool = False,
    ) -> ClassificationPreviewEvidence:
        revision = self._managed.require(revision_id)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        } and not (allow_active and revision.status is ManagedConfigurationStatus.ACTIVE):
            raise ConfigurationVersionConflict(
                "classification preview requires a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "classification preview requires the exact current revision; "
                "reload before previewing",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="current_draft_and_prior_preview_preserved",
                next_action="reload the revision and explicitly rerun classification preview",
            )
        normalized_input: dict[str, object] = {}
        try:
            if not isinstance(policy_id, str) or not policy_id.strip() or len(policy_id) > 64:
                raise ValueError("ClassificationPolicy ID must be bounded and non-empty")
            normalized_input, context = self._classification_context(sample)
            policies = tuple(
                self._classification_policy(value)
                for value in self._canonical_objects(revision.document, "classificationPolicies")
            )
            result = ClassificationPreviewService(ClassificationPolicyRegistry(policies)).preview(
                context, policy_id
            )
            media_library_ids = {
                str(item.get("id"))
                for item in self._canonical_objects(revision.document, "mediaLibraries")
            }
            resolved = (
                bool(result.media_library_id) and result.media_library_id in media_library_ids
            )
            warnings = list(result.warnings)
            if result.media_library_id and not resolved:
                warnings.append(f"unresolved_media_library:{result.media_library_id}")
            result_document = {
                "appliedPolicyId": result.policy_id,
                "recognitionType": result.recognition_type_id,
                "status": result.status.value,
                "matchedRuleId": result.matched_rule_id,
                "matchedRuleName": result.matched_rule_name,
                "mediaLibraryId": result.media_library_id or None,
                "mediaLibraryResolved": resolved,
                "relativePath": result.relative_path or None,
                "library": result.library,
                "category": result.category,
                "subcategory": result.subcategory,
                "destinationContract": (
                    "legacy_library_prefix" if result.legacy_destination else "media_library_path"
                ),
                "confidence": result.confidence,
                "matchEvidence": [self._bounded_utf8(value, 384) for value in result.evidence[:32]],
                "warnings": [self._bounded_utf8(value, 384) for value in warnings[:32]],
                "reason": (
                    "no enabled classification rule matched the sample"
                    if result.status.value == "unclassified"
                    else "highest-priority matching rule selected"
                ),
            }
            next_action = (
                "adjust the rule conditions or sample, then explicitly rerun classification preview"
                if result.status.value == "unclassified"
                else (
                    "add or correct the MediaLibrary in this Draft, then rerun "
                    "classification preview"
                    if not resolved
                    else "review the classification explanation, then correct and rerun "
                    "or validate the Draft"
                )
            )
            evidence = ClassificationPreviewEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationClassificationPreviewStatus.COMPLETED,
                datetime.now(UTC),
                actor,
                policy_id,
                normalized_input,
                result_document,
                message="Classification preview completed through the configured production engine",
                next_action=next_action,
            )
        except (ClassificationError, ValueError) as error:
            category = (
                error.code.value if isinstance(error, ClassificationError) else "invalid_input"
            )
            evidence = ClassificationPreviewEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationClassificationPreviewStatus.FAILED,
                datetime.now(UTC),
                actor,
                (
                    policy_id
                    if isinstance(policy_id, str) and policy_id.strip() and len(policy_id) <= 64
                    else "invalid"
                ),
                normalized_input or {"mode": "invalid"},
                failure_category=category,
                message=f"Classification preview failed ({category})",
                next_action=(
                    "correct the policy or sample, then explicitly rerun classification preview"
                ),
            )
        return self._save_evidence(evidence, "save_classification_preview", revision)

    def organize_authority(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        recognition_type: str,
        allow_active: bool = False,
    ) -> OrganizeAuthorityEvidence:
        revision = self._managed.require(revision_id)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        } and not (allow_active and revision.status is ManagedConfigurationStatus.ACTIVE):
            raise ConfigurationVersionConflict(
                "organize authority explanation requires a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "organize authority explanation requires the exact current revision; "
                "reload before explaining",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="current_draft_and_prior_organize_authority_preserved",
                next_action="reload the revision and explicitly rerun organize authority",
            )
        if (
            not isinstance(recognition_type, str)
            or not recognition_type.strip()
            or len(recognition_type) > 64
            or "\x00" in recognition_type
        ):
            raise ValueError("organize authority RecognitionType must be bounded and non-empty")

        try:
            resolver, organize_policies = self._policy_resolution_catalog(revision.document)
            resolved = resolver.resolve(RecognitionType(recognition_type, recognition_type))
            policy = organize_policies[resolved.organize_policy_id]
            cleanup_enabled = policy.source_directory_cleanup.mode is not DirectoryCleanupMode.NONE
            overwrite = policy.conflict_strategy is ConflictStrategy.OVERWRITE
            delete_authorized = overwrite or cleanup_enabled
            required_capabilities = self._required_storage_capabilities(policy)
            warnings: list[str] = []
            if overwrite:
                warnings.append(
                    "conflictStrategy=overwrite grants explicit destination replacement authority"
                )
            if cleanup_enabled:
                warnings.append(
                    "sourceDirectoryCleanup grants explicit source-directory delete authority"
                )
            if policy.operation is OrganizeOperationType.MOVE and not policy.rollback.enabled:
                warnings.append("rollback is disabled for Move; partial effects may remain")
            if policy.operation in {
                OrganizeOperationType.HARD_LINK,
                OrganizeOperationType.SOFT_LINK,
            }:
                warnings.append(
                    f"{policy.operation.value} has no fallback to Copy or Move; unsupported "
                    "capability is a failure"
                )
            result = {
                "recognitionType": resolved.recognition_type_id,
                "recognitionTypePolicyId": resolved.type_policy_id,
                "organizePolicyId": policy.policy_id,
                "operation": policy.operation.value,
                "conflictStrategy": policy.conflict_strategy.value,
                "overwriteAuthorized": overwrite,
                "deleteAuthorized": delete_authorized,
                "attachments": self._attachment_document(policy),
                "duplicateDetection": self._hash_document(policy),
                "rollback": self._rollback_document(policy),
                "sourceDirectoryCleanup": self._cleanup_document(policy),
                "requiredStorageCapabilities": required_capabilities,
                "fallback": "none; unsupported capability is a failure",
                "warnings": warnings,
            }
            evidence = OrganizeAuthorityEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationOrganizeAuthorityStatus.COMPLETED,
                datetime.now(UTC),
                actor,
                recognition_type,
                result,
                message="Organize authority resolved through the production policy resolver",
                next_action=(
                    "review each destructive warning, then correct and rerun or validate the Draft"
                    if warnings
                    else (
                        "review the declared authority, then correct and rerun or validate "
                        "the Draft"
                    )
                ),
            )
        except PolicyResolutionError as error:
            evidence = OrganizeAuthorityEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationOrganizeAuthorityStatus.FAILED,
                datetime.now(UTC),
                actor,
                recognition_type,
                failure_category=error.code.value,
                message=self._bounded_utf8(str(error), 384),
                next_action=(
                    "add, enable, deduplicate or repoint the RecognitionTypePolicy in this Draft, "
                    "then explicitly rerun organize authority"
                ),
            )
        return self._save_evidence(evidence, "save_organize_authority", revision)

    def destination_preview(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        recognition_type: str,
        sample: Mapping[str, object],
    ) -> DestinationPreviewEvidence:
        revision = self._managed.require(revision_id)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        }:
            raise ConfigurationVersionConflict(
                "destination preview requires a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "destination preview requires the exact current revision; reload before previewing",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="current_draft_and_prior_destination_preview_preserved",
                next_action="reload the revision and explicitly rerun destination preview",
            )
        self._validate_destination_request(recognition_type, sample, "destination preview")

        normalized_input: dict[str, object] = {}
        resolution_state: dict[str, object] = {}
        try:
            resolution = self._resolve_destination(
                revision.document,
                recognition_type,
                sample,
                normalized_input,
                resolution_state,
            )
            resolved = resolution.resolved
            naming = resolution.naming
            classification = resolution.classification
            library = resolution.library
            composition = resolution.composition
            result = {
                "recognitionType": resolved.recognition_type_id,
                "recognitionTypePolicyId": resolved.type_policy_id,
                "namingPolicyId": resolved.naming_policy_id,
                "classificationPolicyId": resolved.classification_policy_id,
                "mediaLibraryId": classification.media_library_id,
                "mediaLibraryStorageId": str(library.get("storageId", "")),
                "mediaLibraryRootPath": composition.media_library_root,
                "classificationRuleId": classification.matched_rule_id,
                "classificationLibrary": classification.library,
                "classificationRelativePath": classification.relative_path,
                "destinationContract": (
                    "legacy_library_prefix"
                    if classification.legacy_destination
                    else "media_library_path"
                ),
                "classificationPathContributes": composition.classification_contribution,
                "namingDirectorySegments": list(naming.directory_segments),
                "namingFilename": naming.filename,
                "rootRelativeDestination": composition.relative_destination,
                "composedStorageRelativeDestination": composition.target,
            }
            evidence = DestinationPreviewEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationDestinationPreviewStatus.COMPLETED,
                datetime.now(UTC),
                actor,
                recognition_type,
                normalized_input,
                result,
                message="Destination preview completed through the production composition rules",
                next_action=(
                    "review every attributed contribution, then correct and rerun or validate "
                    "the Draft"
                ),
            )
        except (PolicyResolutionError, NamingError, ClassificationError, ValueError) as error:
            resolved = resolution_state.get("resolved")
            if isinstance(error, (PolicyResolutionError, NamingError, ClassificationError)):
                category = error.code.value
            elif isinstance(error, _DestinationPreviewFailure):
                category = error.category
            else:
                category = "invalid_input"
            if isinstance(error, _DestinationPreviewFailure):
                message = str(error)
            elif isinstance(error, NamingError):
                message = f"NamingPolicy {resolved.naming_policy_id!r} failed ({category})"
            elif isinstance(error, ClassificationError):
                message = (
                    f"ClassificationPolicy {resolved.classification_policy_id!r} "
                    f"failed ({category})"
                )
            elif isinstance(error, PolicyResolutionError):
                message = f"RecognitionTypePolicy resolution failed ({category})"
            else:
                message = f"Destination preview failed ({category})"
            evidence = DestinationPreviewEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationDestinationPreviewStatus.FAILED,
                datetime.now(UTC),
                actor,
                recognition_type,
                normalized_input or {"mode": "invalid"},
                failure_category=category,
                message=self._bounded_utf8(message, 384),
                next_action=(
                    "correct the named mapping, policy, MediaLibrary, sample or path contribution "
                    "in this Draft, then explicitly rerun destination preview"
                ),
            )
        return self._save_evidence(evidence, "save_destination_preview", revision)

    def _validate_destination_request(
        self, recognition_type: str, sample: Mapping[str, object], label: str
    ) -> None:
        if (
            not isinstance(recognition_type, str)
            or not recognition_type.strip()
            or len(recognition_type) > 64
            or "\x00" in recognition_type
        ):
            raise ValueError(f"{label} RecognitionType must be bounded and non-empty")
        if not isinstance(sample, Mapping):
            raise ValueError(f"{label} sample must be an object")
        allowed = self._NAMING_SAMPLE_FIELDS | self._CLASSIFICATION_SAMPLE_FIELDS
        if any(not isinstance(key, str) or len(key) > 64 for key in sample):
            raise ValueError(f"{label} sample field names must be bounded text")
        if unknown := set(sample).difference(allowed):
            raise ValueError(f"{label} sample contains unsupported field {sorted(unknown)[0]!r}")
        if "path" in sample and len(sample) != 1:
            raise ValueError(f"{label} path mode accepts only the path field")

    def _resolve_destination(
        self,
        document: Mapping[str, object],
        recognition_type: str,
        sample: Mapping[str, object],
        normalized_input: dict[str, object],
        resolution_state: dict[str, object] | None = None,
    ) -> _DestinationResolution:
        resolver, organize_policies = self._policy_resolution_catalog(document)
        resolved = resolver.resolve(RecognitionType(recognition_type, recognition_type))
        if resolution_state is not None:
            resolution_state["resolved"] = resolved
        if "path" in sample:
            naming_sample = classification_sample = dict(sample)
        else:
            naming_sample = {
                key: copy.deepcopy(value)
                for key, value in sample.items()
                if key in self._NAMING_SAMPLE_FIELDS
            }
            classification_sample = {
                key: copy.deepcopy(value)
                for key, value in sample.items()
                if key in self._CLASSIFICATION_SAMPLE_FIELDS
            }
            naming_sample["recognitionType"] = recognition_type
            classification_sample["recognitionType"] = recognition_type
        naming_input, naming_context = self._naming_context(naming_sample)
        _, classification_context = self._classification_context(classification_sample)
        normalized_input.update(
            naming_input
            if "path" in sample
            else {"mode": "synthetic", **copy.deepcopy(dict(sample))}
        )
        naming_identity = replace(
            naming_context.media_identity, recognition_type_id=recognition_type
        )
        naming_context = replace(
            naming_context,
            recognition_type_id=recognition_type,
            media_identity=naming_identity,
        )
        classification_identity = replace(
            classification_context.media_identity, recognition_type_id=recognition_type
        )
        classification_context = replace(
            classification_context,
            recognition_type=resolved.recognition_type,
            media_identity=classification_identity,
        )
        naming_policies = tuple(
            self._naming_policy(value)
            for value in self._canonical_objects(document, "namingPolicies")
        )
        naming = NamingPreviewService(NamingPolicyRegistry(naming_policies)).preview(
            naming_context, resolved.naming_policy_id
        )
        classification_policies = tuple(
            self._classification_policy(value)
            for value in self._canonical_objects(document, "classificationPolicies")
        )
        classification = ClassificationPreviewService(
            ClassificationPolicyRegistry(classification_policies)
        ).preview(classification_context, resolved.classification_policy_id)
        if classification.status.value != "classified":
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                "no enabled classification rule matched the destination sample",
            )
        libraries = {
            str(value.get("id")): value
            for value in self._canonical_objects(document, "mediaLibraries")
        }
        library = libraries.get(classification.media_library_id)
        if library is None:
            raise _DestinationPreviewFailure(
                "unresolved_media_library",
                f"MediaLibrary {classification.media_library_id!r} is unresolved",
            )
        root_path = library.get("rootPath")
        if not isinstance(root_path, str):
            raise _DestinationPreviewFailure(
                "unsafe_destination",
                f"MediaLibrary {classification.media_library_id!r}.rootPath is unsafe",
            )
        composition = compose_destination(
            root_path,
            classification.relative_path,
            naming.directory,
            naming.directory_segments,
            naming.filename,
            classification_library_prefix=classification.destination_prefix,
        )
        if not composition.safe:
            owners = {
                "mediaLibrary.rootPath": f"MediaLibrary:{classification.media_library_id}",
                "classification.library": (
                    f"ClassificationPolicy:{resolved.classification_policy_id}"
                ),
                "classification.relativePath": (
                    f"ClassificationPolicy:{resolved.classification_policy_id}"
                ),
                "naming.directory": f"NamingPolicy:{resolved.naming_policy_id}",
                "naming.filename": f"NamingPolicy:{resolved.naming_policy_id}",
            }
            contribution = composition.unsafe_contribution or "destination"
            owner = owners.get(contribution, f"NamingPolicy:{resolved.naming_policy_id}")
            raise _DestinationPreviewFailure(
                "unsafe_destination", f"unsafe contribution {contribution!r} owned by {owner}"
            )
        return _DestinationResolution(
            normalized_input,
            resolved,
            organize_policies[resolved.organize_policy_id],
            naming,
            classification,
            library,
            composition,
        )

    def destination_precheck(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        recognition_type: str,
        sample: Mapping[str, object] | None = None,
        samples: Sequence[Mapping[str, object]] | None = None,
    ) -> DestinationPrecheckEvidence:
        if (sample is None) == (samples is None):
            raise ValueError("destination precheck requires exactly one of sample or samples")
        revision = self._managed.require(revision_id)
        if revision.status not in {
            ManagedConfigurationStatus.DRAFT,
            ManagedConfigurationStatus.VALIDATED,
        }:
            raise ConfigurationVersionConflict(
                "destination precheck requires a Draft or Validated revision",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "destination precheck requires the exact current revision; reload before checking",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
                durable_state="current_draft_and_prior_destination_precheck_preserved",
                next_action="reload the revision and explicitly rerun destination precheck",
            )
        request_samples: list[Mapping[str, object]] = (
            [sample] if sample is not None else list(samples or ())
        )
        if not 1 <= len(request_samples) <= 8:
            raise ValueError("destination precheck accepts one to eight sample objects")
        for index, item in enumerate(request_samples):
            self._validate_destination_request(
                recognition_type, item, f"destination precheck sample[{index}]"
            )
        normalized_input: dict[str, object] = {}
        resolutions: list[tuple[int, _DestinationResolution]] = []
        precomposed_rows: list[tuple[int, dict[str, object]]] = []
        for index, item in enumerate(request_samples):
            sample_input: dict[str, object] = {}
            resolution_state: dict[str, object] = {}
            try:
                resolution = self._resolve_destination(
                    revision.document,
                    recognition_type,
                    item,
                    sample_input,
                    resolution_state,
                )
            except (PolicyResolutionError, NamingError, ClassificationError, ValueError) as error:
                if not normalized_input:
                    normalized_input = sample_input
                resolved = resolution_state.get("resolved")
                category, message = self._destination_failure_details(
                    error,
                    resolved if isinstance(resolved, ResolvedRecognitionPolicy) else None,
                )
                precomposed_rows.append(
                    (index, self._destination_sample_failure_row(index, category, message))
                )
            else:
                if not normalized_input:
                    normalized_input = sample_input
                resolutions.append((index, resolution))
        if not resolutions:
            first_index, first_row = precomposed_rows[0]
            evidence = self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                str(first_row["failureCategory"]),
                str(first_row["message"]),
                "fix the composition in this Draft, rerun destination preview, then rerun precheck",
                result=self._destination_multi_result(
                    len(request_samples),
                    [row for _, row in sorted(precomposed_rows)],
                    [],
                ),
            )
            return self._save_evidence(evidence, "save_destination_precheck", revision)

        storage_values = {
            str(value.get("id")): value
            for value in self._canonical_objects(revision.document, "storages")
        }
        storage_ids = [
            str(resolution.library.get("storageId", "")) for _, resolution in resolutions
        ]
        if any(storage_id not in storage_values for storage_id in storage_ids):
            evidence = self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                "invalid_configuration",
                "destination Storage is unresolved",
                "add or correct the destination Storage in this Draft, then rerun precheck",
            )
            return self._save_evidence(evidence, "save_destination_precheck", revision)

        # Provider-neutral pre-flight: a destination Storage that could never be
        # probed read-only fails before any adapter is constructed.
        for storage_id in sorted(set(storage_ids)):
            storage_value = storage_values[storage_id]
            if storage_value.get("enabled", True) is False:
                evidence = self._destination_precheck_failure(
                    revision,
                    actor,
                    recognition_type,
                    normalized_input,
                    "disabled",
                    f"destination Storage {storage_id!r} is disabled",
                    (
                        "enable the Storage or point the MediaLibrary at an enabled "
                        "Storage, then rerun precheck"
                    ),
                )
                return self._save_evidence(evidence, "save_destination_precheck", revision)
            storage_type = str(storage_value.get("type", "")).lower()
            readiness = self._storage_secret_readiness(
                storage_type, self._storage_options(storage_value)
            )
            if any(entry["state"] == "UNSET" for entry in readiness):
                evidence = self._destination_precheck_failure(
                    revision,
                    actor,
                    recognition_type,
                    normalized_input,
                    "missing_secret",
                    f"destination Storage {storage_id!r} has an unset secret reference",
                    (
                        "set the deployment-owned environment value for the credential "
                        "reference, then rerun precheck"
                    ),
                )
                return self._save_evidence(evidence, "save_destination_precheck", revision)
        if len(set(storage_ids)) != 1:
            labels = ", ".join(
                f"{storage_id}:{str(storage_values[storage_id].get('type', '')).lower()}"
                for storage_id in sorted(set(storage_ids))
            )
            rows = [row for _, row in sorted(precomposed_rows)] + [
                self._destination_sample_resolution_row(index, resolution)
                for index, resolution in sorted(resolutions)
            ]
            rows = sorted(rows, key=lambda row: int(row["index"]))
            evidence = self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                "multiple_destination_storages",
                (
                    "destination samples route to multiple destination Storages "
                    f"({labels}); precheck one destination Storage at a time"
                ),
                (
                    "narrow the samples to one destination Storage and precheck each "
                    "destination Storage separately, then rerun"
                ),
                result=self._destination_multi_result(len(request_samples), rows, []),
            )
            return self._save_evidence(evidence, "save_destination_precheck", revision)
        storage_id = storage_ids[0]
        if not self._acquire_setup_check():
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                "capacity_unavailable",
                "destination precheck capacity is occupied by an unfinished check",
                "wait for the in-flight check to finish, then rerun destination precheck",
            )
        try:
            future = self._setup_check_executor.submit(
                self._run_destination_precheck,
                revision,
                actor,
                recognition_type,
                tuple(resolutions),
                storage_id,
                precomposed_rows,
                normalized_input,
            )
        except Exception:
            self._release_setup_check()
            evidence = self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                "unavailable",
                "destination precheck worker is unavailable",
                "inspect service health, then rerun destination precheck",
            )
            return self._save_evidence(evidence, "save_destination_precheck", revision)
        lease = _SetupCheckLease(self._release_setup_check)
        future.add_done_callback(lambda _future: lease.worker_finished())
        try:
            try:
                evidence = future.result(timeout=self._setup_check_timeout_seconds)
            except FutureTimeoutError:
                evidence = self._destination_precheck_failure(
                    revision,
                    actor,
                    recognition_type,
                    normalized_input,
                    "timeout",
                    "destination precheck exceeded its overall deadline",
                    "wait for the in-flight check to finish, fix availability, then rerun",
                )
            except Exception:
                evidence = self._destination_precheck_failure(
                    revision,
                    actor,
                    recognition_type,
                    normalized_input,
                    "unavailable",
                    "destination precheck worker failed (details redacted)",
                    "inspect service health and configuration, then rerun precheck",
                )
            return self._save_evidence(evidence, "save_destination_precheck", revision)
        finally:
            lease.response_finished()

    def _run_destination_precheck(
        self,
        revision: ManagedConfigurationRevision,
        actor: str,
        recognition_type: str,
        resolutions: Sequence[tuple[int, _DestinationResolution]],
        storage_id: str,
        precomposed_rows: Sequence[tuple[int, dict[str, object]]] = (),
        normalized_input: dict[str, object] | None = None,
    ) -> DestinationPrecheckEvidence:
        if len(resolutions) == 1 and not precomposed_rows:
            return self._run_single_destination_precheck(
                revision,
                actor,
                recognition_type,
                resolutions[0][1],
                storage_id,
            )
        return self._run_multi_destination_precheck(
            revision,
            actor,
            recognition_type,
            resolutions,
            storage_id,
            precomposed_rows,
            normalized_input or {},
        )

    def _run_single_destination_precheck(
        self,
        revision: ManagedConfigurationRevision,
        actor: str,
        recognition_type: str,
        resolution: _DestinationResolution,
        storage_id: str,
    ) -> DestinationPrecheckEvidence:
        guard: _ReadOnlyDestinationStorage | None = None
        try:
            if self._managed.bootstrap_database_path is not None:
                runtime = load_managed_runtime_configuration(
                    revision.document,
                    bootstrap_database_path=self._managed.bootstrap_database_path,
                )
            else:
                runtime = load_runtime_configuration(revision.document)
            created = runtime.create_storages(storage_ids={storage_id})
            adapter = created.get(storage_id)
            if adapter is None:
                raise _DestinationPreviewFailure(
                    "invalid_configuration", "destination Storage was not created"
                )
            capabilities = adapter.capabilities
            guard = _ReadOnlyDestinationStorage(adapter)
            root = resolution.composition.media_library_root
            root_exists = guard.exists(root)
            if not root_exists:
                return self._destination_precheck_failure(
                    revision,
                    actor,
                    recognition_type,
                    resolution.normalized_input,
                    "missing_destination_root",
                    "configured MediaLibrary root does not exist",
                    "create the root out of band or correct MediaLibrary.rootPath, then rerun",
                    result=self._destination_probe_identity(resolution, storage_id, False, False),
                )
            root_entry = guard.stat(root)
            if not root_entry.is_directory:
                return self._destination_precheck_failure(
                    revision,
                    actor,
                    recognition_type,
                    resolution.normalized_input,
                    "destination_root_not_directory",
                    "configured MediaLibrary root is not a directory",
                    "correct MediaLibrary.rootPath, then rerun destination precheck",
                    result=self._destination_probe_identity(resolution, storage_id, True, False),
                )
            parent = posixpath.dirname(resolution.composition.relative_destination)
            segments = [] if not parent else parent.split("/")
            if len(segments) > 64:
                raise _DestinationPreviewFailure(
                    "invalid_path", "destination ancestor depth exceeds 64 segments"
                )
            deepest = root
            directories_to_create: list[str] = []
            for index, segment in enumerate(segments):
                candidate = posixpath.join(root, *segments[: index + 1])
                if guard.exists(candidate):
                    if not guard.stat(candidate).is_directory:
                        raise _DestinationPreviewFailure(
                            "invalid_path", "an existing destination ancestor is not a directory"
                        )
                    deepest = candidate
                    continue
                directories_to_create = [
                    posixpath.join(root, *segments[: offset + 1])
                    for offset in range(index, len(segments))
                ]
                break
            policy = resolution.organize_policy
            type_policy = RecognitionTypePolicy(
                resolution.resolved.type_policy_id,
                resolution.resolved.recognition_type,
                resolution.resolved.metadata_policy_id,
                resolution.resolved.naming_policy_id,
                resolution.resolved.classification_policy_id,
                policy,
            )
            plan = organizer_application.OrganizePlanner().plan(
                source_storage_id="destination-precheck-source",
                source="destination-precheck-source.mkv",
                recognition=RecognitionResult(
                    resolution.resolved.recognition_type, "destination-precheck"
                ),
                type_policy=type_policy,
                media_library=MediaLibrary(
                    str(resolution.library.get("id")),
                    str(resolution.library.get("name") or resolution.library.get("id")),
                    storage_id,
                    root,
                ),
                naming=resolution.naming,
                classification=resolution.classification,
                media_identity=None,
                target_storage=guard,
                claimed_destinations=None,
                known_media=None,
            )
            if guard.last_storage_error is not None:
                raise guard.last_storage_error
            if any(
                conflict.type is ConflictType.INVALID_DESTINATION for conflict in plan.conflicts
            ):
                raise _DestinationPreviewFailure(
                    "unsafe_destination",
                    "planner rejected the composed destination as unsafe",
                )
            conflicts = [conflict.type.value for conflict in plan.conflicts]
            target_exists = ConflictType.DESTINATION_EXISTS in {
                conflict.type for conflict in plan.conflicts
            }
            resolved_plan = ConflictResolver().apply_configured(plan, policy, guard)
            if guard.last_storage_error is not None:
                raise guard.last_storage_error
            if not plan.conflicts:
                projected = "ready"
            elif policy.conflict_strategy is ConflictStrategy.SKIP:
                projected = "skip"
            elif policy.conflict_strategy is ConflictStrategy.RENAME:
                projected = "rename"
            elif policy.conflict_strategy is ConflictStrategy.OVERWRITE:
                projected = "overwrite_requires_confirmation"
            else:
                projected = "manual_confirmation_required"
            proposed = (
                resolved_plan.relative_destination
                if projected == "rename" and resolved_plan is not None
                else None
            )
            required = self._required_storage_capabilities(policy)
            declared = self._capability_names(capabilities)
            missing = [value for value in required if value not in declared]
            verdict = "capability_gap" if missing else projected
            if guard is not None and any(guard.mutation_calls.values()):
                raise _DestinationPrecheckMutationError("guard counted a forbidden mutation")
            result = {
                **self._destination_probe_identity(resolution, storage_id, True, True),
                "relativeDestination": resolution.composition.relative_destination,
                "destinationPath": resolution.composition.target,
                "deepestExistingAncestor": deepest,
                "directoriesToCreate": directories_to_create,
                "targetExists": target_exists,
                "conflictProjection": {
                    "configuredStrategy": policy.conflict_strategy.value,
                    "plannerConflicts": conflicts,
                    "projectedOutcome": projected,
                    "proposedRelativeDestination": proposed,
                },
                "requiredStorageCapabilities": required,
                "destinationStorageCapabilities": declared,
                "missingStorageCapabilities": missing,
                "requiredByOperation": policy.operation.value,
                "fallback": "none; an unsupported capability is a failure",
                "probeOperations": list(guard.read_operations),
                "probeOperationCount": guard.read_operation_count,
                "probeOperationsTruncated": (
                    guard.read_operation_count > len(guard.read_operations)
                ),
                "guardMutationCalls": dict(guard.mutation_calls),
                "verdict": verdict,
                "authorityGranted": "none",
                "sampleCount": 1,
                "items": [
                    {
                        "index": 0,
                        "relativeDestination": resolution.composition.relative_destination,
                        "destinationPath": resolution.composition.target,
                        "targetExists": target_exists,
                        "plannerConflicts": conflicts,
                        "projectedOutcome": projected,
                        "proposedRelativeDestination": proposed,
                        "failureCategory": None,
                        "message": None,
                        "nextAction": None,
                    }
                ],
                "collisions": [],
            }
            return DestinationPrecheckEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationDestinationPrecheckStatus.COMPLETED,
                datetime.now(UTC),
                actor,
                recognition_type,
                resolution.normalized_input,
                result,
                message=(
                    "Destination capability gap detected; there is no fallback"
                    if missing
                    else "Destination precheck completed with read-only observations"
                ),
                next_action=(
                    "change the operation or destination Storage, then rerun precheck"
                    if missing
                    else "review the projected outcome, then correct and rerun or validate"
                ),
            )
        except StorageError as error:
            category = self._storage_failure_category(error.code)
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                resolution.normalized_input,
                category,
                "destination precheck could not read the configured destination path",
                "correct availability, permissions or path, then rerun destination precheck",
            )
        except _DestinationPrecheckMutationError:
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                resolution.normalized_input,
                "read_only_violation",
                "destination precheck attempted a forbidden Storage mutation",
                "do not activate; inspect the destination-precheck implementation",
            )
        except (ConflictResolutionError, _DestinationPreviewFailure) as error:
            category = (
                error.category if isinstance(error, _DestinationPreviewFailure) else "invalid"
            )
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                resolution.normalized_input,
                category,
                "destination precheck could not safely project the destination",
                "correct the destination or conflict policy, then rerun precheck",
            )
        except Exception:
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                resolution.normalized_input,
                "unavailable",
                "destination precheck failed (details redacted)",
                "inspect service health and configuration, then rerun precheck",
            )

    def _run_multi_destination_precheck(
        self,
        revision: ManagedConfigurationRevision,
        actor: str,
        recognition_type: str,
        resolutions: Sequence[tuple[int, _DestinationResolution]],
        storage_id: str,
        precomposed_rows: Sequence[tuple[int, dict[str, object]]],
        normalized_input: dict[str, object],
    ) -> DestinationPrecheckEvidence:
        guard: _ReadOnlyDestinationStorage | None = None
        rows: list[tuple[int, dict[str, object]]] = list(precomposed_rows)
        first_details: dict[str, object] | None = None
        any_missing = False
        claimed: dict[str, str] = {}
        claimed_indexes: dict[str, int] = {}
        collision_indexes: dict[str, list[int]] = {}
        try:
            if self._managed.bootstrap_database_path is not None:
                runtime = load_managed_runtime_configuration(
                    revision.document,
                    bootstrap_database_path=self._managed.bootstrap_database_path,
                )
            else:
                runtime = load_runtime_configuration(revision.document)
            created = runtime.create_storages(storage_ids={storage_id})
            adapter = created.get(storage_id)
            if adapter is None:
                raise _DestinationPreviewFailure(
                    "invalid_configuration", "destination Storage was not created"
                )
            capabilities = adapter.capabilities
            guard = _ReadOnlyDestinationStorage(adapter)
            for index, resolution in resolutions:
                try:
                    row, details = self._probe_destination_sample(
                        resolution,
                        storage_id,
                        guard,
                        capabilities,
                        claimed,
                        claimed_indexes,
                        collision_indexes,
                        index,
                    )
                except StorageError as error:
                    category = self._storage_failure_category(error.code)
                    row = self._destination_sample_failure_row(
                        index,
                        category,
                        "destination precheck could not read the configured destination path",
                    )
                except _DestinationPrecheckMutationError:
                    raise
                except (ConflictResolutionError, _DestinationPreviewFailure) as error:
                    category = (
                        error.category
                        if isinstance(error, _DestinationPreviewFailure)
                        else "invalid"
                    )
                    row = self._destination_sample_failure_row(
                        index,
                        category,
                        "destination precheck could not safely project the destination",
                    )
                except Exception:
                    row = self._destination_sample_failure_row(
                        index,
                        "unavailable",
                        "destination precheck failed (details redacted)",
                    )
                rows.append((index, row))
                if row["failureCategory"] is None:
                    if first_details is None:
                        first_details = details
                    if details["missingStorageCapabilities"]:
                        any_missing = True
            if guard is not None and any(guard.mutation_calls.values()):
                raise _DestinationPrecheckMutationError("guard counted a forbidden mutation")
        except StorageError as error:
            category = self._storage_failure_category(error.code)
            items = [row for _, row in sorted(rows)]
            guard_calls = dict(guard.mutation_calls) if guard is not None else {}
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                category,
                "destination precheck could not read the configured destination path",
                "correct availability, permissions or path, then rerun destination precheck",
                result={
                    **self._destination_multi_result(len(items), items, []),
                    "guardMutationCalls": guard_calls,
                    "authorityGranted": "none",
                },
            )
        except _DestinationPrecheckMutationError:
            items = [row for _, row in sorted(rows)]
            guard_calls = dict(guard.mutation_calls) if guard is not None else {}
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                "read_only_violation",
                "destination precheck attempted a forbidden Storage mutation",
                "do not activate; inspect the destination-precheck implementation",
                result={
                    **self._destination_multi_result(len(items), items, []),
                    "guardMutationCalls": guard_calls,
                    "authorityGranted": "none",
                },
            )
        except Exception:
            items = [row for _, row in sorted(rows)]
            guard_calls = dict(guard.mutation_calls) if guard is not None else {}
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                "unavailable",
                "destination precheck failed (details redacted)",
                "inspect service health and configuration, then rerun precheck",
                result={
                    **self._destination_multi_result(len(items), items, []),
                    "guardMutationCalls": guard_calls,
                    "authorityGranted": "none",
                },
            )

        items = [row for _, row in sorted(rows)]
        collisions = [
            {"destinationPath": target, "itemIndexes": indexes}
            for target, indexes in sorted(collision_indexes.items())
        ]
        guard_calls = dict(guard.mutation_calls) if guard is not None else {}
        if collisions:
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                "duplicate_destination",
                (
                    f"{len(collisions)} cross-item destination collision(s) detected; "
                    "distinct samples compose the same destination"
                ),
                (
                    "add a distinguishing naming variable or correct the naming/classification "
                    "policy so distinct inputs compose distinct destinations, then rerun "
                    "the precheck"
                ),
                result={
                    **self._destination_multi_result(len(items), items, collisions),
                    "guardMutationCalls": guard_calls,
                    "authorityGranted": "none",
                },
            )
        failures = sorted(
            (index, str(row["failureCategory"]), str(row["message"]))
            for index, row in rows
            if row["failureCategory"] is not None
        )
        if failures:
            index, category, message = failures[0]
            return self._destination_precheck_failure(
                revision,
                actor,
                recognition_type,
                normalized_input,
                category,
                message,
                self._destination_sample_next_action(category),
                result={
                    **self._destination_multi_result(len(items), items, collisions),
                    "guardMutationCalls": guard_calls,
                    "authorityGranted": "none",
                },
            )
        first_index, first_resolution = resolutions[0]
        assert first_details is not None
        severity = {
            "ready": 0,
            "skip": 1,
            "rename": 2,
            "overwrite_requires_confirmation": 3,
            "manual_confirmation_required": 4,
        }
        outcomes = [
            str(row["projectedOutcome"]) for _, row in rows if row["projectedOutcome"] is not None
        ]
        verdict = (
            "capability_gap" if any_missing else max(outcomes, key=lambda value: severity[value])
        )
        result = {
            **self._destination_probe_identity(first_resolution, storage_id, True, True),
            **first_details,
            "verdict": verdict,
            "sampleCount": len(items),
            "items": items,
            "collisions": collisions,
        }
        return DestinationPrecheckEvidence(
            revision.revision_id,
            revision.version,
            revision.digest,
            ConfigurationDestinationPrecheckStatus.COMPLETED,
            datetime.now(UTC),
            actor,
            recognition_type,
            normalized_input,
            result,
            message=(
                "Destination capability gap detected; there is no fallback"
                if any_missing
                else "Destination precheck completed with read-only observations"
            ),
            next_action=(
                "change the operation or destination Storage, then rerun precheck"
                if any_missing
                else "review the projected outcome, then correct and rerun or validate"
            ),
        )

    def _probe_destination_sample(
        self,
        resolution: _DestinationResolution,
        storage_id: str,
        guard: _ReadOnlyDestinationStorage,
        capabilities: StorageCapabilities,
        claimed: dict[str, str],
        claimed_indexes: dict[str, int],
        collision_indexes: dict[str, list[int]],
        index: int,
    ) -> tuple[dict[str, object], dict[str, object]]:
        root = resolution.composition.media_library_root
        if not guard.exists(root):
            raise _DestinationPreviewFailure(
                "missing_destination_root", "configured MediaLibrary root does not exist"
            )
        root_entry = guard.stat(root)
        if not root_entry.is_directory:
            raise _DestinationPreviewFailure(
                "destination_root_not_directory",
                "configured MediaLibrary root is not a directory",
            )
        parent = posixpath.dirname(resolution.composition.relative_destination)
        segments = [] if not parent else parent.split("/")
        if len(segments) > 64:
            raise _DestinationPreviewFailure(
                "invalid_path", "destination ancestor depth exceeds 64 segments"
            )
        deepest = root
        directories_to_create: list[str] = []
        for segment_index, segment in enumerate(segments):
            candidate = posixpath.join(root, *segments[: segment_index + 1])
            if guard.exists(candidate):
                if not guard.stat(candidate).is_directory:
                    raise _DestinationPreviewFailure(
                        "invalid_path", "an existing destination ancestor is not a directory"
                    )
                deepest = candidate
                continue
            directories_to_create = [
                posixpath.join(root, *segments[: offset + 1])
                for offset in range(segment_index, len(segments))
            ]
            break
        policy = resolution.organize_policy
        type_policy = RecognitionTypePolicy(
            resolution.resolved.type_policy_id,
            resolution.resolved.recognition_type,
            resolution.resolved.metadata_policy_id,
            resolution.resolved.naming_policy_id,
            resolution.resolved.classification_policy_id,
            policy,
        )
        source = f"destination-precheck-source-{index}.mkv"
        plan = organizer_application.OrganizePlanner().plan(
            source_storage_id="destination-precheck-source",
            source=source,
            recognition=RecognitionResult(
                resolution.resolved.recognition_type, "destination-precheck"
            ),
            type_policy=type_policy,
            media_library=MediaLibrary(
                str(resolution.library.get("id")),
                str(resolution.library.get("name") or resolution.library.get("id")),
                storage_id,
                root,
            ),
            naming=resolution.naming,
            classification=resolution.classification,
            media_identity=None,
            target_storage=guard,
            claimed_destinations=claimed,
            known_media=None,
        )
        if guard.last_storage_error is not None:
            raise guard.last_storage_error
        if any(conflict.type is ConflictType.INVALID_DESTINATION for conflict in plan.conflicts):
            raise _DestinationPreviewFailure(
                "unsafe_destination",
                "planner rejected the composed destination as unsafe",
            )
        target = plan.target
        conflicts = [conflict.type.value for conflict in plan.conflicts]
        target_exists = ConflictType.DESTINATION_EXISTS in {
            conflict.type for conflict in plan.conflicts
        }
        resolved_plan = ConflictResolver().apply_configured(plan, policy, guard)
        if guard.last_storage_error is not None:
            raise guard.last_storage_error
        if not plan.conflicts:
            projected = "ready"
        elif policy.conflict_strategy is ConflictStrategy.SKIP:
            projected = "skip"
        elif policy.conflict_strategy is ConflictStrategy.RENAME:
            projected = "rename"
        elif policy.conflict_strategy is ConflictStrategy.OVERWRITE:
            projected = "overwrite_requires_confirmation"
        else:
            projected = "manual_confirmation_required"
        proposed = (
            resolved_plan.relative_destination
            if projected == "rename" and resolved_plan is not None
            else None
        )
        required = self._required_storage_capabilities(policy)
        declared = self._capability_names(capabilities)
        missing = [value for value in required if value not in declared]
        verdict = "capability_gap" if missing else projected
        if any(guard.mutation_calls.values()):
            raise _DestinationPrecheckMutationError("guard counted a forbidden mutation")
        prior = claimed_indexes.get(target)
        if prior is None:
            claimed[target] = source
            claimed_indexes[target] = index
        else:
            collision_indexes.setdefault(target, [prior]).append(index)
        row: dict[str, object] = {
            "index": index,
            "relativeDestination": resolution.composition.relative_destination,
            "destinationPath": target,
            "targetExists": target_exists,
            "plannerConflicts": conflicts,
            "projectedOutcome": projected,
            "proposedRelativeDestination": proposed,
            "failureCategory": None,
            "message": None,
            "nextAction": None,
        }
        details: dict[str, object] = {
            "relativeDestination": resolution.composition.relative_destination,
            "destinationPath": target,
            "deepestExistingAncestor": deepest,
            "directoriesToCreate": directories_to_create,
            "targetExists": target_exists,
            "conflictProjection": {
                "configuredStrategy": policy.conflict_strategy.value,
                "plannerConflicts": conflicts,
                "projectedOutcome": projected,
                "proposedRelativeDestination": proposed,
            },
            "requiredStorageCapabilities": required,
            "destinationStorageCapabilities": declared,
            "missingStorageCapabilities": missing,
            "requiredByOperation": policy.operation.value,
            "fallback": "none; an unsupported capability is a failure",
            "probeOperations": list(guard.read_operations),
            "probeOperationCount": guard.read_operation_count,
            "probeOperationsTruncated": (guard.read_operation_count > len(guard.read_operations)),
            "guardMutationCalls": dict(guard.mutation_calls),
            "verdict": verdict,
            "authorityGranted": "none",
        }
        return row, details

    @staticmethod
    def _destination_sample_failure_row(
        index: int, category: str, message: str
    ) -> dict[str, object]:
        return {
            "index": index,
            "relativeDestination": None,
            "destinationPath": None,
            "targetExists": None,
            "plannerConflicts": [],
            "projectedOutcome": None,
            "proposedRelativeDestination": None,
            "failureCategory": category,
            "message": ConfigurationObjectService._bounded_utf8(message, 384),
            "nextAction": ConfigurationObjectService._destination_sample_next_action(category),
        }

    @staticmethod
    def _destination_sample_resolution_row(
        index: int, resolution: _DestinationResolution
    ) -> dict[str, object]:
        return {
            "index": index,
            "relativeDestination": resolution.composition.relative_destination,
            "destinationPath": resolution.composition.target,
            "targetExists": None,
            "plannerConflicts": [],
            "projectedOutcome": None,
            "proposedRelativeDestination": None,
            "failureCategory": None,
            "message": None,
            "nextAction": None,
        }

    @staticmethod
    def _destination_multi_result(
        sample_count: int,
        items: list[dict[str, object]],
        collisions: list[dict[str, object]],
    ) -> dict[str, object]:
        return {
            "sampleCount": sample_count,
            "items": items,
            "collisions": collisions,
        }

    @classmethod
    def _destination_sample_next_action(cls, category: str) -> str:
        return {
            "missing_destination_root": (
                "create the root out of band or correct MediaLibrary.rootPath, then rerun"
            ),
            "destination_root_not_directory": (
                "correct MediaLibrary.rootPath, then rerun destination precheck"
            ),
            "read_only_violation": (
                "do not activate; inspect the destination-precheck implementation"
            ),
            "permission_denied": (
                "correct availability, permissions or path, then rerun destination precheck"
            ),
            "unavailable": ("inspect service health and configuration, then rerun precheck"),
            "timeout": ("wait for the in-flight check to finish, fix availability, then rerun"),
        }.get(category, "correct the destination or conflict policy, then rerun precheck")

    @staticmethod
    def _destination_probe_identity(
        resolution: _DestinationResolution,
        storage_id: str,
        root_exists: bool,
        root_is_directory: bool,
    ) -> dict[str, object]:
        return {
            "recognitionType": resolution.resolved.recognition_type_id,
            "recognitionTypePolicyId": resolution.resolved.type_policy_id,
            "organizePolicyId": resolution.organize_policy.policy_id,
            "destinationStorageId": storage_id,
            "destinationStorageType": "local",
            "storageSupport": "local_only",
            "mediaLibraryId": str(resolution.library.get("id")),
            "mediaLibraryRootPath": resolution.composition.media_library_root,
            "destinationRootExists": root_exists,
            "destinationRootIsDirectory": root_is_directory,
        }

    @staticmethod
    def _required_storage_capabilities(policy: OrganizePolicy) -> list[str]:
        values = {
            OrganizeOperationType.MOVE: ["can_move"],
            OrganizeOperationType.COPY: ["can_copy"],
            OrganizeOperationType.HARD_LINK: ["can_hard_link"],
            OrganizeOperationType.SOFT_LINK: ["can_soft_link"],
        }[policy.operation]
        cleanup = policy.source_directory_cleanup.mode is not DirectoryCleanupMode.NONE
        if policy.conflict_strategy is ConflictStrategy.OVERWRITE or cleanup:
            values.append("can_delete")
        return values

    @staticmethod
    def _capability_names(capabilities: StorageCapabilities) -> list[str]:
        return [
            name
            for name in (
                "can_move",
                "can_copy",
                "can_delete",
                "can_hard_link",
                "can_soft_link",
            )
            if getattr(capabilities, name)
        ]

    @staticmethod
    def _storage_failure_category(code: StorageErrorCode) -> str:
        return {
            StorageErrorCode.PERMISSION_DENIED: "permission_denied",
            StorageErrorCode.TIMEOUT: "timeout",
            StorageErrorCode.CONNECTION_FAILED: "unavailable",
            StorageErrorCode.CONNECTION_LOST: "unavailable",
            StorageErrorCode.INVALID_PATH: "invalid_path",
            StorageErrorCode.PATH_TRAVERSAL: "invalid_path",
        }.get(code, "unavailable")

    @classmethod
    def _destination_precheck_failure(
        cls,
        revision: ManagedConfigurationRevision,
        actor: str,
        recognition_type: str,
        normalized_input: dict[str, object],
        category: str,
        message: str,
        next_action: str,
        *,
        result: dict[str, object] | None = None,
    ) -> DestinationPrecheckEvidence:
        return DestinationPrecheckEvidence(
            revision.revision_id,
            revision.version,
            revision.digest,
            ConfigurationDestinationPrecheckStatus.FAILED,
            datetime.now(UTC),
            actor,
            recognition_type,
            normalized_input or {"mode": "invalid"},
            result,
            failure_category=category,
            message=cls._bounded_utf8(message, 384),
            next_action=cls._bounded_utf8(next_action, 500),
        )

    @staticmethod
    def _destination_failure_details(
        error: Exception, resolved: ResolvedRecognitionPolicy | None
    ) -> tuple[str, str]:
        if isinstance(error, (PolicyResolutionError, NamingError, ClassificationError)):
            category = error.code.value
        elif isinstance(error, _DestinationPreviewFailure):
            category = error.category
        else:
            category = "invalid_input"
        if isinstance(error, _DestinationPreviewFailure):
            message = str(error)
        elif isinstance(error, NamingError) and resolved is not None:
            message = f"NamingPolicy {resolved.naming_policy_id!r} failed ({category})"
        elif isinstance(error, ClassificationError) and resolved is not None:
            message = (
                f"ClassificationPolicy {resolved.classification_policy_id!r} failed ({category})"
            )
        elif isinstance(error, PolicyResolutionError):
            message = f"RecognitionTypePolicy resolution failed ({category})"
        else:
            message = f"Destination composition failed ({category})"
        return category, message

    def _policy_resolution_catalog(
        self, document: Mapping[str, object]
    ) -> tuple[RecognitionTypePolicyResolver, dict[str, OrganizePolicy]]:
        types = {
            str(value["id"]): RecognitionType(
                str(value["id"]),
                str(value.get("name") or value["id"]),
                str(value.get("description", "")),
                bool(value.get("enabled", True)),
            )
            for value in self._canonical_objects(document, "recognitionTypes")
        }
        organize_policies = {
            policy.policy_id: policy
            for policy in (
                self._organize_policy(value)
                for value in self._canonical_objects(document, "organizePolicies")
            )
        }
        type_policies: list[RecognitionTypePolicy] = []
        for value in self._canonical_objects(document, "recognitionTypePolicies"):
            normalized = self._normalize(ConfigurationObjectKind.RECOGNITION_TYPE_POLICY, value)
            type_id = str(normalized["recognitionType"])
            known_type = types.get(type_id, RecognitionType(type_id, type_id))
            organize_id = str(normalized["organizePolicy"])
            organize = organize_policies.get(
                organize_id, OrganizePolicy(organize_id, OrganizeOperationType.MOVE)
            )
            type_policies.append(
                RecognitionTypePolicy(
                    str(normalized["id"]),
                    known_type,
                    str(normalized["metadataPolicy"]),
                    str(normalized["namingPolicy"]),
                    str(normalized["classificationPolicy"]),
                    organize,
                    str(normalized["name"]),
                    bool(normalized["enabled"]),
                    int(normalized["priority"]),
                )
            )

        def references(section: str) -> dict[str, PolicyReference]:
            return {
                str(value["id"]): PolicyReference(
                    str(value["id"]), bool(value.get("enabled", True))
                )
                for value in self._canonical_objects(document, section)
            }

        return (
            RecognitionTypePolicyResolver(
                type_policies,
                metadata_policies=references("metadataPolicies"),
                naming_policies=references("namingPolicies"),
                classification_policies=references("classificationPolicies"),
                organize_policies={key: PolicyReference(key) for key in organize_policies},
            ),
            organize_policies,
        )

    @classmethod
    def _organize_policy(cls, value: Mapping[str, object]) -> OrganizePolicy:
        # This reads a whole managed revision, including an unchanged historical
        # object accepted before the current input boundary existed.  The domain
        # reader owns the accepted meaning; new submissions are still restricted
        # by the object-normalization and configuration-input boundaries.
        return parse_organize_policy(copy.deepcopy(dict(value)))

    @staticmethod
    def _attachment_document(policy: OrganizePolicy) -> dict[str, object]:
        value = policy.attachments
        return {
            "enabled": value.enabled,
            "subtitles": value.subtitles,
            "nfo": value.nfo,
            "artwork": value.artwork,
            "trailers": value.trailers,
            "otherSameStem": value.other_same_stem,
        }

    @staticmethod
    def _hash_document(policy: OrganizePolicy) -> dict[str, object]:
        value = policy.duplicate_detection
        return {
            "mode": value.mode.value,
            "fastSampleBytes": value.fast_sample_bytes,
            "fullMaxFileSize": value.full_max_file_size,
            "chunkSize": value.chunk_size,
        }

    @staticmethod
    def _rollback_document(policy: OrganizePolicy) -> dict[str, object]:
        value = policy.rollback
        return {
            "enabled": value.enabled,
            "cleanupCreatedDirectories": value.cleanup_created_directories,
        }

    @staticmethod
    def _cleanup_document(policy: OrganizePolicy) -> dict[str, object]:
        value = policy.source_directory_cleanup
        return {
            "mode": value.mode.value,
            "maxParentDirectories": value.max_parent_directories,
            "ignorePatterns": list(value.ignore_patterns),
            "maxEntries": value.max_entries,
        }

    @classmethod
    def _classification_context(
        cls, sample: Mapping[str, object]
    ) -> tuple[dict[str, object], ClassificationContext]:
        if not isinstance(sample, Mapping):
            raise ValueError("classification preview sample must be an object")
        unknown = set(sample).difference(cls._CLASSIFICATION_SAMPLE_FIELDS)
        if unknown:
            raise ValueError(
                f"classification preview sample contains unsupported field {sorted(unknown)[0]!r}"
            )
        path = sample.get("path")
        if path is not None:
            if not isinstance(path, str) or not path.strip() or len(path) > 4096 or "\x00" in path:
                raise ValueError("classification preview path must be bounded non-empty text")
            pure = PurePath(path.replace("\\", "/"))
            parsed_path = MediaParserService().parse(
                FileContext(
                    "offline-preview",
                    "offline-preview",
                    path,
                    pure.name,
                    tuple(pure.parts[:-1]),
                    pure.name.rsplit(".", 1)[1] if "." in pure.name else "",
                    str(pure.parent),
                )
            )
            normalized: dict[str, object] = {
                "mode": "path",
                "filename": pure.name,
            }
            title_default = parsed_path.title_candidate
            year_default = parsed_path.year
        else:
            parsed_path = None
            normalized = {"mode": "synthetic", **copy.deepcopy(dict(sample))}
            title_default = None
            year_default = None
        title = cls._preview_text(sample.get("title", title_default), "title", 512, required=True)
        media_type_value = sample.get("mediaType", "movie")
        try:
            media_type = MediaType(media_type_value)
        except (TypeError, ValueError) as error:
            raise ValueError("classification preview mediaType must be movie or tv") from error
        if media_type not in {MediaType.MOVIE, MediaType.TV}:
            raise ValueError("classification preview mediaType must be movie or tv")
        recognition_id = cls._preview_text(
            sample.get("recognitionType", "preview"),
            "recognitionType",
            64,
            required=True,
        )
        year = cls._preview_optional_int(sample.get("year", year_default), "year", 0, 9999)

        def strings(field: str) -> tuple[str, ...]:
            value = sample.get(field, [])
            if not isinstance(value, list) or len(value) > 64:
                raise ValueError(f"classification preview {field} must be a bounded array")
            return tuple(cls._preview_text(item, field, 200, required=True) or "" for item in value)

        parsed = parsed_path or ParseResult(
            title or "",
            year=year,
            original_filename=f"{title}.mkv",
            extension="mkv",
        )
        identity = MediaIdentity(
            "offline-preview",
            "synthetic",
            media_type,
            title or "",
            original_title=cls._preview_text(sample.get("originalTitle"), "originalTitle", 512),
            year=year,
            genres=strings("genres"),
            countries=strings("countries"),
            languages=strings("languages"),
            keywords=strings("keywords"),
            overview=cls._preview_text(sample.get("overview"), "overview", 2000),
            recognition_type_id=recognition_id,
        )
        recognition_type = RecognitionType(recognition_id or "preview", recognition_id or "preview")
        return normalized, ClassificationContext(recognition_type, identity, parsed)

    @classmethod
    def _classification_policy(cls, value: Mapping[str, object]) -> ClassificationPolicy:
        # Like _organize_policy, this reads an exact managed revision rather than
        # authoring it.  The domain reader preserves a legacy library prefix,
        # category/subcategory or flat output only for objects that were already
        # accepted; a new submission cannot contain those spellings because the
        # typed Save/import/validate boundaries reject the changed object first.
        return parse_classification_policy(copy.deepcopy(dict(value)))

    def recognition_strategy_select_candidate(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        expected_tested_at: str,
        candidate_rank: int,
        actor: str,
    ) -> RecognitionStrategyTestEvidence:
        if (
            isinstance(candidate_rank, bool)
            or not isinstance(candidate_rank, int)
            or candidate_rank < 1
            or candidate_rank > 5
        ):
            raise ValueError("candidate rank must be between 1 and 5")
        if not isinstance(expected_tested_at, str) or not expected_tested_at.strip():
            raise ValueError("expected Strategy Test evidence time is required")
        with self._strategy_test_operation_lock:
            revision = self._managed.require(revision_id)
            if (
                revision.status is not ManagedConfigurationStatus.VALIDATED
                or revision.version != expected_version
                or revision.digest != expected_digest
            ):
                raise ConfigurationVersionConflict(
                    "candidate confirmation requires the exact current Validated revision",
                    revision_id=revision_id,
                    current_version=revision.version,
                    current_digest=revision.digest,
                )
            evidence = self._repository.get_recognition_strategy_test(revision_id)
            if (
                evidence is None
                or evidence.revision_version != revision.version
                or evidence.revision_digest != revision.digest
                or evidence.tested_at.isoformat() != expected_tested_at
            ):
                raise ConfigurationVersionConflict(
                    "Strategy Test evidence changed; reload before confirming a candidate",
                    revision_id=revision_id,
                    current_version=revision.version,
                    current_digest=revision.digest,
                )
            result = evidence.result
            if not isinstance(result, dict) or result.get("mode") != "live":
                raise ValueError("candidate confirmation requires current live Metadata evidence")
            metadata = result.get("metadata")
            match = metadata.get("match") if isinstance(metadata, dict) else None
            if (
                not isinstance(metadata, dict)
                or metadata.get("status") not in {"need_confirm", "ambiguous"}
                or not isinstance(match, dict)
                or match.get("status") not in {"need_confirm", "ambiguous"}
            ):
                raise ValueError(
                    "candidate confirmation requires NeedConfirm or Ambiguous Metadata evidence"
                )
            candidates = match.get("candidates")
            if not isinstance(candidates, list) or candidate_rank > len(candidates):
                raise ValueError("candidate rank is not present in the persisted evidence")
            candidate = candidates[candidate_rank - 1]
            recognition = result.get("recognition")
            policy = result.get("policy")
            if not all(isinstance(item, dict) for item in (candidate, recognition, policy)):
                raise ValueError("persisted candidate evidence is malformed")
            provider = candidate.get("provider")
            provider_id = candidate.get("providerId")
            media_type = candidate.get("mediaType")
            recognition_type = recognition.get("recognitionType")
            metadata_policy_id = policy.get("metadataPolicy")
            if not all(
                isinstance(value, str) and value
                for value in (
                    provider,
                    provider_id,
                    media_type,
                    recognition_type,
                    metadata_policy_id,
                )
            ) or media_type not in {"movie", "tv"}:
                raise ValueError("persisted candidate evidence is malformed")
            selection = MetadataSelection(
                recognition_type,
                metadata_policy_id,
                provider,
                provider_id,
                media_type,
            )
            selection_document = {
                "rank": candidate_rank,
                "sourceOutcome": metadata["status"],
                "provider": provider,
                "providerId": provider_id,
                "mediaType": media_type,
            }
            correction_context = metadata.get("correction")
            if correction_context is not None and not isinstance(correction_context, dict):
                raise ValueError("persisted Metadata correction evidence is malformed")
            return self._run_recognition_strategy_test(
                revision_id,
                expected_version=expected_version,
                expected_digest=expected_digest,
                actor=actor,
                resource_library_id=evidence.resource_library_id,
                synthetic_path=evidence.synthetic_path,
                live_metadata=True,
                metadata_selection=selection,
                candidate_selection=selection_document,
                correction_context=correction_context,
                expected_evidence_tested_at=evidence.tested_at,
            )

    def recognition_strategy_correct_metadata(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        expected_tested_at: str,
        media_type: str,
        query: str | None,
        year: int | None,
        provider_id: str | None,
        actor: str,
    ) -> RecognitionStrategyTestEvidence:
        normalized_query = self._correction_text(query, 500, "corrected query")
        normalized_provider_id = self._correction_text(provider_id, 200, "direct Provider ID")
        if bool(normalized_query) == bool(normalized_provider_id):
            raise ValueError("provide exactly one corrected query or direct Provider ID")
        if normalized_provider_id and not re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9._:-]{0,199}", normalized_provider_id
        ):
            raise ValueError("direct Provider ID is invalid")
        if year is not None and (
            normalized_provider_id
            or isinstance(year, bool)
            or not isinstance(year, int)
            or not 1870 <= year <= 2100
        ):
            raise ValueError(
                "corrected year must be between 1870 and 2100 and is valid only with a query"
            )
        if not isinstance(media_type, str) or media_type not in {
            MediaType.MOVIE.value,
            MediaType.TV.value,
        }:
            raise ValueError("corrected media type must be movie or tv")
        if (
            not isinstance(expected_tested_at, str)
            or not expected_tested_at.strip()
            or len(expected_tested_at) > 64
            or "\x00" in expected_tested_at
        ):
            raise ValueError("expected Strategy Test evidence time is required")

        with self._strategy_test_operation_lock:
            revision = self._managed.require(revision_id)
            if (
                revision.status is not ManagedConfigurationStatus.VALIDATED
                or revision.version != expected_version
                or revision.digest != expected_digest
            ):
                raise ConfigurationVersionConflict(
                    "Metadata correction requires the exact current Validated revision",
                    revision_id=revision_id,
                    current_version=revision.version,
                    current_digest=revision.digest,
                )
            evidence = self._repository.get_recognition_strategy_test(revision_id)
            if (
                evidence is None
                or evidence.revision_version != revision.version
                or evidence.revision_digest != revision.digest
                or evidence.tested_at.isoformat() != expected_tested_at
            ):
                raise ConfigurationVersionConflict(
                    "Strategy Test evidence changed; reload before running Metadata correction",
                    revision_id=revision_id,
                    current_version=revision.version,
                    current_digest=revision.digest,
                )
            result = evidence.result
            metadata = result.get("metadata") if isinstance(result, dict) else None
            recognition = result.get("recognition") if isinstance(result, dict) else None
            policy = result.get("policy") if isinstance(result, dict) else None
            effective = result.get("effectiveMetadataPolicy") if isinstance(result, dict) else None
            if not isinstance(result, dict) or result.get("mode") != "live":
                raise ValueError("Metadata correction requires current live Metadata evidence")
            correctable_outcomes = {
                "not_found",
                "need_confirm",
                "ambiguous",
            }
            metadata_status = metadata.get("status") if isinstance(metadata, dict) else None
            prior_correction = metadata.get("correction") if isinstance(metadata, dict) else None
            correction_failure = (
                metadata_status in {"provider_error", "configuration_error"}
                and isinstance(prior_correction, dict)
                and prior_correction.get("sourceOutcome") in correctable_outcomes
            )
            if metadata_status not in correctable_outcomes and not correction_failure:
                raise ValueError(
                    "Metadata correction requires a current correctable outcome or a persisted "
                    "correction Provider failure"
                )
            if not all(isinstance(item, dict) for item in (recognition, policy, effective)):
                raise ValueError("persisted Metadata correction evidence is malformed")
            recognition_type = recognition.get("recognitionType")
            metadata_policy_id = policy.get("metadataPolicy")
            provider = effective.get("providerId")
            if (
                not all(
                    isinstance(value, str) and value
                    for value in (recognition_type, metadata_policy_id, provider)
                )
                or effective.get("id") != metadata_policy_id
                or (correction_failure and prior_correction.get("provider") != provider)
            ):
                raise ValueError("persisted Metadata correction policy evidence is malformed")
            try:
                runtime = load_managed_runtime_configuration(
                    revision.document,
                    bootstrap_database_path=self._managed.bootstrap_database_path
                    or self._repository.database_path,
                )
                library = next(
                    (
                        item
                        for item in runtime.resource_libraries
                        if item.library_id == evidence.resource_library_id and item.enabled
                    ),
                    None,
                )
                if library is None:
                    raise ValueError
                current = strategy_runner_from_configuration(runtime.strategy).run_path(
                    evidence.synthetic_path,
                    resource_library_id=library.library_id,
                    storage_id=library.storage_id,
                )
            except (StrategyConfigurationError, ValueError) as error:
                raise ValueError(
                    "current revision no longer supports the persisted Metadata correction"
                ) from error
            if (
                current.policy is None
                or current.metadata_policy is None
                or current.recognition.recognition_type_id != recognition_type
                or current.policy.metadata_policy_id != metadata_policy_id
                or current.metadata_policy.provider_id != provider
                or current.metadata_policy.query_type is MediaQueryType.NONE
            ):
                raise ValueError(
                    "persisted Metadata correction no longer matches the effective policy"
                )
            selection = MetadataCorrectionSelection(
                recognition_type,
                metadata_policy_id,
                provider,
                normalized_query,
                year,
                media_type,
                normalized_provider_id,
            )
            context: dict[str, object] = {
                "mode": "direct_provider_id" if normalized_provider_id else "query",
                "sourceOutcome": (
                    prior_correction["sourceOutcome"] if correction_failure else metadata_status
                ),
                "mediaType": media_type,
                "provider": provider,
            }
            if normalized_provider_id:
                context["providerId"] = normalized_provider_id
            else:
                context["query"] = normalized_query
                context["year"] = year
            return self._run_recognition_strategy_test(
                revision_id,
                expected_version=expected_version,
                expected_digest=expected_digest,
                actor=actor,
                resource_library_id=evidence.resource_library_id,
                synthetic_path=evidence.synthetic_path,
                live_metadata=True,
                metadata_correction=selection,
                correction_context=context,
                expected_evidence_tested_at=evidence.tested_at,
            )

    @staticmethod
    def _correction_text(value: str | None, maximum: int, label: str) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError(f"{label} must be text")
        normalized = value.strip()
        if not normalized:
            return None
        if len(normalized) > maximum or "\x00" in normalized:
            raise ValueError(f"{label} must be bounded and NUL-free")
        return normalized

    def _run_recognition_strategy_test(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        resource_library_id: str,
        synthetic_path: str,
        live_metadata: bool = False,
        metadata_selection: MetadataSelection | None = None,
        metadata_correction: MetadataCorrectionSelection | None = None,
        candidate_selection: dict[str, object] | None = None,
        correction_context: dict[str, object] | None = None,
        expected_evidence_tested_at: datetime | None = None,
        allow_active: bool = False,
    ) -> RecognitionStrategyTestEvidence:
        revision = self._managed.require(revision_id)
        if revision.status is not ManagedConfigurationStatus.VALIDATED and not (
            allow_active and revision.status is ManagedConfigurationStatus.ACTIVE
        ):
            raise ConfigurationVersionConflict(
                "Recognition Strategy Test requires a Validated Draft",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if revision.version != expected_version or revision.digest != expected_digest:
            raise ConfigurationVersionConflict(
                "Recognition Strategy Test is stale; validate the current Draft again",
                revision_id=revision_id,
                current_version=revision.version,
                current_digest=revision.digest,
            )
        if (
            not isinstance(resource_library_id, str)
            or not resource_library_id.strip()
            or len(resource_library_id) > 128
            or "\x00" in resource_library_id
        ):
            raise ValueError("Strategy Test ResourceLibrary ID must be bounded and non-empty")
        if (
            not isinstance(synthetic_path, str)
            or not synthetic_path.strip()
            or len(synthetic_path) > 4096
            or "\x00" in synthetic_path
        ):
            raise ValueError("Strategy Test path must be bounded, non-empty, and NUL-free")
        if not isinstance(live_metadata, bool):
            raise ValueError("Strategy Test liveMetadata must be a boolean")
        result: dict[str, object] | None = None
        try:
            runtime = load_managed_runtime_configuration(
                revision.document,
                bootstrap_database_path=self._managed.bootstrap_database_path
                or self._repository.database_path,
            )
            library = next(
                (
                    item
                    for item in runtime.resource_libraries
                    if item.library_id == resource_library_id and item.enabled
                ),
                None,
            )
            if library is None:
                raise ValueError("selected ResourceLibrary is unknown or disabled")
            # The offline pass is intentional: it obtains the exact effective policy without
            # constructing a Provider. It is also the complete behavior when liveMetadata is false.
            strategy = strategy_runner_from_configuration(runtime.strategy).run_path(
                synthetic_path,
                resource_library_id=library.library_id,
                storage_id=library.storage_id,
            )
            result = self._strategy_result_document(strategy, live_metadata=False)
            if live_metadata:
                result["mode"] = "live"
            if (
                live_metadata
                and metadata_correction is not None
                and strategy.metadata_policy is None
            ):
                raise StrategyConfigurationError(
                    "persisted Metadata correction no longer resolves an effective policy"
                )
            if live_metadata and strategy.metadata_policy is not None:
                if metadata_correction is not None and (
                    strategy.policy is None
                    or metadata_correction.recognition_type
                    != strategy.recognition.recognition_type_id
                    or metadata_correction.metadata_policy_id != strategy.policy.metadata_policy_id
                    or metadata_correction.provider != strategy.metadata_policy.provider_id
                    or strategy.metadata_policy.query_type is MediaQueryType.NONE
                ):
                    raise StrategyConfigurationError(
                        "persisted Metadata correction no longer matches the effective policy"
                    )
                if self._metadata_provider_registry_factory is None:
                    raise MetadataProviderBootstrapError(
                        "provider_not_configured",
                        "Live Metadata testing is not configured by this service.",
                        "configure the referenced Provider, then explicitly rerun the live "
                        "Metadata test",
                    )
                providers = self._metadata_provider_registry_factory(
                    (strategy.metadata_policy.provider_id,)
                )
                strategy = strategy_runner_from_configuration(runtime.strategy, providers).run_path(
                    synthetic_path,
                    live_metadata=True,
                    resource_library_id=library.library_id,
                    storage_id=library.storage_id,
                    metadata_selection=metadata_selection,
                    metadata_correction=metadata_correction,
                )
                result = self._strategy_result_document(strategy, live_metadata=True)
                if isinstance(result.get("metadata"), dict):
                    if candidate_selection is not None:
                        result["metadata"]["candidateSelection"] = candidate_selection
                    if correction_context is not None:
                        result["metadata"]["correction"] = correction_context
                    result = self._fit_strategy_result_document(result)
            recognition = strategy.recognition
            metadata = strategy.metadata
            status = ConfigurationStrategyTestStatus.COMPLETED
            failure_category = None
            message = (
                "Live Metadata test completed through CandidateMatcher"
                if live_metadata and metadata is not None
                else "Synthetic path completed through Parser, Recognition, and policy resolution"
            )
            next_action = self._strategy_test_next_action(recognition.status)
            if live_metadata and metadata is not None:
                failure_category, message, next_action = self._metadata_outcome_guidance(metadata)
                if correction_context is not None:
                    if metadata.status in {
                        MetadataIdentificationStatus.NEED_CONFIRM,
                        MetadataIdentificationStatus.AMBIGUOUS,
                    }:
                        next_action = (
                            "review the persisted corrected candidates and explicitly confirm one, "
                            "or adjust the correction and run the Metadata correction test again"
                        )
                    elif metadata.status is MetadataIdentificationStatus.NOT_FOUND:
                        next_action = (
                            "review the persisted correction input, adjust it, and explicitly run "
                            "the Metadata correction test again"
                        )
                    elif metadata.status is MetadataIdentificationStatus.PROVIDER_ERROR:
                        next_action = (
                            f"{next_action}; preserve or adjust the correction input, then "
                            "explicitly rerun the Metadata correction test"
                        )
                if metadata.status is MetadataIdentificationStatus.PROVIDER_ERROR:
                    status = ConfigurationStrategyTestStatus.FAILED
            evidence = RecognitionStrategyTestEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                status,
                datetime.now(UTC),
                actor,
                resource_library_id,
                synthetic_path,
                result,
                failure_category=failure_category,
                message=message,
                next_action=next_action,
            )
        except MetadataProviderBootstrapError as error:
            if result is not None:
                result["mode"] = "live"
                result["metadata"] = {
                    "status": "configuration_error",
                    "failureCategory": error.category,
                }
                if candidate_selection is not None:
                    result["metadata"]["candidateSelection"] = candidate_selection
                if correction_context is not None:
                    result["metadata"]["correction"] = correction_context
                result = self._fit_strategy_result_document(result)
            evidence = RecognitionStrategyTestEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationStrategyTestStatus.FAILED,
                datetime.now(UTC),
                actor,
                resource_library_id,
                synthetic_path,
                result,
                failure_category=error.category,
                message=error.message,
                next_action=error.next_action,
            )
        except StrategyConfigurationError:
            if result is not None and correction_context is not None:
                result["mode"] = "live"
                result["metadata"] = {
                    "status": "configuration_error",
                    "failureCategory": "provider_not_configured",
                    "correction": correction_context,
                }
                result = self._fit_strategy_result_document(result)
            evidence = RecognitionStrategyTestEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationStrategyTestStatus.FAILED,
                datetime.now(UTC),
                actor,
                resource_library_id,
                synthetic_path,
                result,
                failure_category="provider_not_configured"
                if live_metadata
                else "invalid_configuration",
                message=(
                    "The Provider referenced by the effective MetadataPolicy is not configured."
                    if live_metadata
                    else "Recognition Strategy Test failed (StrategyConfigurationError)"
                ),
                next_action=(
                    "configure the referenced Provider, then explicitly rerun the live "
                    "Metadata test"
                    if live_metadata
                    else "correct and validate the Draft, then explicitly rerun Strategy Test"
                ),
            )
        except Exception as error:
            message = f"Recognition Strategy Test failed ({type(error).__name__})"
            evidence = RecognitionStrategyTestEvidence(
                revision.revision_id,
                revision.version,
                revision.digest,
                ConfigurationStrategyTestStatus.FAILED,
                datetime.now(UTC),
                actor,
                resource_library_id,
                synthetic_path,
                failure_category="invalid_configuration",
                message=message,
                next_action=("correct and validate the Draft, then explicitly rerun Strategy Test"),
            )
        if expected_evidence_tested_at is None:
            return self._save_evidence(evidence, "save_recognition_strategy_test", revision)
        if self._managed.is_transient_revision(revision.revision_id) and not isinstance(
            self._repository, _TransientEvidenceCollector
        ):
            return evidence
        return self._repository.replace_recognition_strategy_test(
            evidence,
            expected_revision_version=expected_version,
            expected_revision_digest=expected_digest,
            expected_tested_at=expected_evidence_tested_at,
        )

    def metadata_policy_test(
        self,
        revision_id: str,
        *,
        expected_version: int,
        expected_digest: str,
        actor: str,
        policy_id: str,
        resource_library_id: str,
        synthetic_path: str,
        live_metadata: bool = False,
        allow_active: bool = False,
    ) -> RecognitionStrategyTestEvidence:
        """Test one selected MetadataPolicy through the existing provider boundary.

        Recognition still supplies the parsed input and type identity, but the
        requested policy is checked against the effective graph before the test
        is returned. Offline mode therefore remains a pure validation pass and
        live mode is the only path that constructs a Provider registry.
        """
        if not isinstance(policy_id, str) or not policy_id.strip() or len(policy_id) > 64:
            raise ValueError("MetadataPolicy ID must be bounded and non-empty")
        evidence = self._run_recognition_strategy_test(
            revision_id,
            expected_version=expected_version,
            expected_digest=expected_digest,
            actor=actor,
            resource_library_id=resource_library_id,
            synthetic_path=synthetic_path,
            live_metadata=live_metadata,
            allow_active=allow_active,
        )
        result = evidence.result if isinstance(evidence.result, dict) else {}
        effective = result.get("effectiveMetadataPolicy")
        effective_id = effective.get("id") if isinstance(effective, dict) else None
        if effective_id != policy_id:
            raise ConfigurationVersionConflict(
                "MetadataPolicy test does not match the effective policy selected by the candidate",
                revision_id=evidence.revision_id,
                current_version=evidence.revision_version,
                current_digest=evidence.revision_digest,
                durable_state="metadata_test_preserved",
                next_action=(
                    "select the MetadataPolicy resolved by the RecognitionType binding, then rerun"
                ),
            )
        return evidence

    def _strategy_result_document(
        self, strategy: StrategyTestResult, *, live_metadata: bool
    ) -> dict[str, object]:
        recognition = strategy.recognition
        policy = strategy.policy
        metadata_policy = strategy.metadata_policy
        document = {
            "mode": "live" if live_metadata else "offline",
            "parsed": {
                "titleCandidate": self._bounded_utf8(strategy.parsed.title_candidate, 512),
                "evidenceTruncated": len(strategy.parsed.title_candidate.encode("utf-8")) > 512,
                "year": strategy.parsed.year,
                "season": strategy.parsed.season,
                "episode": strategy.parsed.episode,
                "episodes": list(strategy.parsed.episodes),
                "extension": strategy.parsed.extension,
            },
            "recognition": {
                "status": recognition.status.value,
                "recognitionType": recognition.recognition_type_id,
                "ruleId": recognition.rule_id or None,
                "confidence": recognition.confidence,
                "score": recognition.score,
                "matchedRules": [
                    {
                        "ruleId": item.rule_id,
                        "recognitionType": item.recognition_type_id,
                        "priority": item.priority,
                        "score": item.score,
                    }
                    for item in recognition.matched_rules[:32]
                ],
                "alternatives": [
                    {
                        "recognitionType": item.recognition_type_id,
                        "priority": item.priority,
                        "score": item.score,
                    }
                    for item in recognition.alternatives[:32]
                ],
                "reasons": [
                    {
                        "code": self._bounded_utf8(item.code, 96),
                        "message": self._bounded_utf8(item.message, 384),
                    }
                    for item in recognition.reasons[:32]
                ],
                "warnings": [
                    self._bounded_utf8(str(item), 384) for item in recognition.warnings[:32]
                ],
            },
            "policy": {
                "typePolicyId": policy.type_policy_id,
                "recognitionType": policy.recognition_type_id,
                "metadataPolicy": policy.metadata_policy_id,
                "namingPolicy": policy.naming_policy_id,
                "classificationPolicy": policy.classification_policy_id,
                "organizePolicy": policy.organize_policy_id,
            }
            if policy
            else None,
            "effectiveMetadataPolicy": self._metadata_policy_document(metadata_policy)
            if metadata_policy
            else None,
            "metadata": self._metadata_result_document(strategy) if live_metadata else None,
            "recognitionTypePreserved": strategy.recognition_type_preserved,
        }
        return self._fit_strategy_result_document(document)

    @classmethod
    def _metadata_result_document(cls, strategy: StrategyTestResult) -> dict[str, object] | None:
        metadata = strategy.metadata
        if metadata is None:
            return None
        identity = metadata.identity
        match = metadata.match
        candidate_total = len(match.candidate_scores) if match else 0
        metadata_truncated = len(metadata.query.encode("utf-8")) > 512
        if identity:
            metadata_truncated = metadata_truncated or any(
                len(value.encode("utf-8")) > maximum
                for value, maximum in (
                    (identity.provider, 96),
                    (identity.provider_id, 128),
                    (identity.title, 512),
                    (identity.original_title or "", 512),
                )
            )
        candidates = []
        match_text_truncated = False
        if match:
            match_text_truncated = any(
                len(str(item).encode("utf-8")) > 384
                for item in (*match.reasons[:8], *match.warnings[:8])
            )
            for scored in match.candidate_scores[:5]:
                component_total = len(scored.components)
                candidate_text_truncated = any(
                    len(value.encode("utf-8")) > maximum
                    for value, maximum in (
                        (scored.candidate.provider, 96),
                        (scored.candidate.provider_id, 128),
                        (scored.candidate.title, 512),
                        (scored.candidate.original_title or "", 512),
                        (scored.matched_local_title or "", 512),
                        (scored.matched_provider_title or "", 512),
                        (scored.matched_title_source or "", 96),
                    )
                ) or any(
                    len(value.encode("utf-8")) > maximum
                    for component in scored.components[:6]
                    for value, maximum in (
                        (component.name, 96),
                        (component.reason, 384),
                    )
                )
                components = [
                    {
                        "name": cls._bounded_utf8(component.name, 96),
                        "score": component.score,
                        "reason": cls._bounded_utf8(component.reason, 384),
                    }
                    for component in scored.components[:6]
                ]
                candidates.append(
                    {
                        "provider": cls._bounded_utf8(scored.candidate.provider, 96),
                        "providerId": cls._bounded_utf8(scored.candidate.provider_id, 128),
                        "mediaType": scored.candidate.media_type.value,
                        "title": cls._bounded_utf8(scored.candidate.title, 512),
                        "originalTitle": cls._bounded_utf8(scored.candidate.original_title, 512),
                        "canonicalYear": scored.candidate.canonical_year,
                        "regionalYear": scored.candidate.regional_year,
                        "totalScore": scored.total_score,
                        "matchedLocalTitle": cls._bounded_utf8(scored.matched_local_title, 512),
                        "matchedProviderTitle": cls._bounded_utf8(
                            scored.matched_provider_title, 512
                        ),
                        "matchedTitleSource": cls._bounded_utf8(scored.matched_title_source, 96),
                        "componentTotal": component_total,
                        "componentProjected": len(components),
                        "truncated": component_total > len(components) or candidate_text_truncated,
                        "components": components,
                    }
                )
        return {
            "status": metadata.status.value,
            "query": cls._bounded_utf8(metadata.query, 512),
            "cacheStatus": "not_reported",
            "truncated": metadata_truncated
            or candidate_total > len(candidates)
            or any(candidate["truncated"] for candidate in candidates),
            "identity": {
                "provider": cls._bounded_utf8(identity.provider, 96),
                "providerId": cls._bounded_utf8(identity.provider_id, 128),
                "mediaType": identity.media_type.value,
                "title": cls._bounded_utf8(identity.title, 512),
                "originalTitle": cls._bounded_utf8(identity.original_title, 512),
                "canonicalYear": identity.canonical_year,
                "regionalYear": identity.regional_year,
                "confidence": identity.confidence,
                "matchedBy": cls._bounded_utf8(identity.matched_by, 96),
            }
            if identity
            else None,
            "match": {
                "status": match.status.value,
                "score": match.score,
                "reasons": [cls._bounded_utf8(str(item), 384) for item in match.reasons[:8]],
                "warnings": [cls._bounded_utf8(str(item), 384) for item in match.warnings[:8]],
                "candidateTotal": candidate_total,
                "candidateProjected": len(candidates),
                "truncated": match_text_truncated
                or candidate_total > len(candidates)
                or any(candidate["truncated"] for candidate in candidates),
                "candidates": candidates,
            }
            if match
            else None,
        }

    @staticmethod
    def _bounded_utf8(value: str | None, maximum_bytes: int) -> str | None:
        if value is None:
            return None
        encoded = value.encode("utf-8")
        if len(encoded) <= maximum_bytes:
            return value
        return encoded[:maximum_bytes].decode("utf-8", errors="ignore")

    @classmethod
    def _fit_strategy_result_document(cls, value: dict[str, object]) -> dict[str, object]:
        """Deterministically retain high-value evidence within the domain byte limit."""

        result = copy.deepcopy(value)

        def size() -> int:
            return len(
                json.dumps(
                    result,
                    ensure_ascii=False,
                    separators=(",", ":"),
                    allow_nan=False,
                ).encode("utf-8")
            )

        metadata = result.get("metadata")
        metadata_object = metadata if isinstance(metadata, dict) else None
        match_value = metadata_object.get("match") if metadata_object else None
        match = match_value if isinstance(match_value, dict) else None
        candidates_value = match.get("candidates") if match else None
        candidates = candidates_value if isinstance(candidates_value, list) else []

        def mark_metadata_truncated() -> None:
            if metadata_object is not None:
                metadata_object["truncated"] = True
            if match is not None:
                match["truncated"] = True
                match["candidateProjected"] = len(candidates)

        # Lower-ranked candidates are removed before evidence from the highest-ranked candidate.
        while size() > CONFIGURATION_STRATEGY_RESULT_LIMIT and len(candidates) > 1:
            candidates.pop()
            mark_metadata_truncated()

        # Preserve title/year components first; discard lower-value components from the tail.
        while size() > CONFIGURATION_STRATEGY_RESULT_LIMIT and candidates:
            changed = False
            for candidate in reversed(candidates):
                components = candidate.get("components")
                if isinstance(components, list) and len(components) > 2:
                    components.pop()
                    candidate["componentProjected"] = len(components)
                    candidate["truncated"] = True
                    changed = True
                    mark_metadata_truncated()
                    if size() <= CONFIGURATION_STRATEGY_RESULT_LIMIT:
                        break
            if not changed:
                break

        # Bounded summaries are less valuable than the winner and its title/year score evidence.
        for container, key in (
            (match, "warnings"),
            (match, "reasons"),
            (result.get("recognition"), "warnings"),
            (result.get("recognition"), "reasons"),
            (result.get("recognition"), "alternatives"),
            (result.get("recognition"), "matchedRules"),
        ):
            if not isinstance(container, dict):
                continue
            values = container.get(key)
            while (
                size() > CONFIGURATION_STRATEGY_RESULT_LIMIT
                and isinstance(values, list)
                and (len(values) > (1 if key == "matchedRules" else 0))
            ):
                values.pop()
                if container is match:
                    mark_metadata_truncated()
                else:
                    container["evidenceTruncated"] = True

        if size() > CONFIGURATION_STRATEGY_RESULT_LIMIT:
            # All projected free text is already individually bounded. Halving it in a stable
            # path order is a final guard for unusually dense but valid recognition evidence.
            text_paths: list[tuple[dict[str, object], str]] = []
            parsed = result.get("parsed")
            if isinstance(parsed, dict):
                text_paths.append((parsed, "titleCandidate"))
            if metadata_object is not None:
                text_paths.append((metadata_object, "query"))
                identity = metadata_object.get("identity")
                if isinstance(identity, dict):
                    text_paths.extend((identity, key) for key in ("title", "originalTitle"))
            if candidates:
                text_paths.extend(
                    (candidates[0], key)
                    for key in (
                        "title",
                        "originalTitle",
                        "matchedLocalTitle",
                        "matchedProviderTitle",
                    )
                )
            for container, key in text_paths:
                current = container.get(key)
                while (
                    size() > CONFIGURATION_STRATEGY_RESULT_LIMIT
                    and isinstance(current, str)
                    and len(current.encode("utf-8")) > 32
                ):
                    current = cls._bounded_utf8(current, len(current.encode("utf-8")) // 2)
                    container[key] = current
                    mark_metadata_truncated()

        if size() > CONFIGURATION_STRATEGY_RESULT_LIMIT:
            raise ValueError("bounded strategy test result exceeds the evidence byte limit")
        return result

    @staticmethod
    def _metadata_outcome_guidance(metadata) -> tuple[str | None, str, str]:
        if metadata.status is MetadataIdentificationStatus.MATCHED:
            return (
                None,
                "Live Metadata test matched one identity",
                (
                    "review the selected identity and candidate explanation, then explicitly "
                    "checked-activate this revision if the existing checks are current"
                ),
            )
        if metadata.status is MetadataIdentificationStatus.NEED_CONFIRM:
            return (
                "need_confirm",
                "Live Metadata test requires candidate confirmation",
                (
                    "inspect candidate scores and correct the MetadataPolicy or synthetic path, "
                    "then "
                    "Validate and explicitly rerun the live Metadata test"
                ),
            )
        if metadata.status is MetadataIdentificationStatus.AMBIGUOUS:
            return (
                "ambiguous",
                "Live Metadata test found ambiguous candidates",
                (
                    "inspect the score gap and candidate evidence, correct the Draft if needed, "
                    "then "
                    "Validate and explicitly rerun the live Metadata test"
                ),
            )
        if metadata.status is MetadataIdentificationStatus.NOT_FOUND:
            return (
                "not_found",
                "Live Metadata test found no acceptable candidate",
                (
                    "inspect the query, locale and score evidence, correct the Draft or synthetic "
                    "path, "
                    "then Validate and explicitly rerun the live Metadata test"
                ),
            )
        if metadata.status is MetadataIdentificationStatus.METADATA_MISMATCH:
            return (
                "metadata_mismatch",
                "Provider metadata did not verify the parsed media",
                (
                    "inspect parsed season or episodes and Provider evidence, correct the input "
                    "or "
                    "Draft, then explicitly rerun the live Metadata test"
                ),
            )
        code = metadata.error.code if metadata.error else MetadataErrorCode.UNKNOWN
        category, message, action = {
            MetadataErrorCode.INVALID_REQUEST: (
                "invalid_provider_request",
                "The Metadata Provider rejected the correction request.",
                "review the correction fields or direct Provider ID, then explicitly rerun the "
                "Metadata correction test",
            ),
            MetadataErrorCode.NOT_FOUND: (
                "provider_id_not_found",
                "The Metadata Provider did not find the requested identity.",
                "review the direct Provider ID and Movie/TV choice, then explicitly rerun the "
                "Metadata correction test",
            ),
            MetadataErrorCode.AUTHENTICATION_FAILED: (
                "authentication_failed",
                "The Metadata Provider rejected its credential.",
                "correct the service credential, restart if required, and explicitly rerun the "
                "live Metadata test",
            ),
            MetadataErrorCode.PERMISSION_DENIED: (
                "authentication_failed",
                "The Metadata Provider credential lacks permission.",
                "correct Provider credential permissions and explicitly rerun the live Metadata "
                "test",
            ),
            MetadataErrorCode.RATE_LIMITED: (
                "rate_limited",
                "The Metadata Provider rate limit was reached.",
                "wait for the Provider limit to recover, then explicitly rerun the live Metadata "
                "test",
            ),
            MetadataErrorCode.TIMEOUT: (
                "timeout",
                "The Metadata Provider request timed out.",
                "check Provider connectivity or policy timeout, then explicitly rerun the live "
                "Metadata test",
            ),
            MetadataErrorCode.MALFORMED_RESPONSE: (
                "malformed_response",
                "The Metadata Provider returned a malformed response.",
                "check Provider availability and explicitly rerun; retain this evidence if the "
                "failure persists",
            ),
            MetadataErrorCode.CONNECTION_FAILED: (
                "provider_unavailable",
                "The Metadata Provider could not be reached.",
                "check service network access and explicitly rerun the live Metadata test",
            ),
            MetadataErrorCode.PROVIDER_UNAVAILABLE: (
                "provider_unavailable",
                "The Metadata Provider is unavailable.",
                "check Provider status and explicitly rerun the live Metadata test",
            ),
        }.get(
            code,
            (
                "provider_error",
                "The Metadata Provider request failed.",
                "check Provider configuration and availability, then explicitly rerun the live "
                "Metadata test",
            ),
        )
        return category, message, action

    @staticmethod
    def _strategy_test_next_action(status: RecognitionStatus) -> str:
        if status is RecognitionStatus.MATCHED:
            return (
                "review the matched rules and policy resolution, then explicitly checked-activate "
                "this revision"
            )
        if status is RecognitionStatus.AMBIGUOUS:
            return (
                "inspect the competing rules, correct rule priorities or conditions in the Draft, "
                "Validate, then explicitly rerun Strategy Test"
            )
        if status is RecognitionStatus.UNRECOGNIZED:
            return (
                "correct the selected ResourceLibrary context or RecognitionRules in the Draft, "
                "Validate, then explicitly rerun Strategy Test"
            )
        raise ValueError("unsupported Recognition Strategy Test outcome")

    @staticmethod
    def _metadata_policy_document(policy: MetadataPolicy) -> dict[str, object]:
        """Return the bounded, provider-neutral policy actually consumed offline."""

        return {
            "id": policy.policy_id,
            "name": policy.name,
            "providerId": policy.provider_id,
            "mediaQueryType": policy.query_type.value,
            "language": policy.language,
            "region": policy.region,
            "automaticThreshold": policy.automatic_threshold,
            "confirmationThreshold": policy.confirmation_threshold,
            "minimumScoreGap": policy.minimum_score_gap,
            "timeout": policy.timeout,
            "retry": {
                "count": policy.retry_policy.retry_count,
                "baseDelay": policy.retry_policy.base_delay,
                "maxDelay": policy.retry_policy.max_delay,
            },
            "cache": {
                "searchTtl": policy.cache_policy.search_ttl,
                "detailsTtl": policy.cache_policy.details_ttl,
                "negativeTtl": policy.cache_policy.negative_ttl,
            },
            "maxCandidates": policy.max_candidates,
            "maxSearchPages": policy.max_search_pages,
            "maxProviderRequests": policy.max_provider_requests,
            "maxCandidateEnrichments": policy.max_candidate_enrichments,
            "enabled": policy.enabled,
        }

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
        if not self._acquire_setup_check():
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
            future = self._setup_check_executor.submit(
                self._run_local_check,
                revision,
                actor,
                resource_library_id,
                media_library_id,
                progress,
                started,
            )
        except Exception:
            self._release_setup_check()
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
        lease = _SetupCheckLease(self._release_setup_check)
        future.add_done_callback(lambda _future: lease.worker_finished())
        try:
            try:
                remaining = max(
                    0.0,
                    started + self._setup_check_timeout_seconds - time.monotonic(),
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
        storage_value = next(
            (
                item
                for item in self._canonical_objects(revision.document, "storages")
                if item.get("id") == storage_id
            ),
            None,
        )
        if storage_value is None:
            raise LookupError(f"Storage {storage_id!r} was not found in the revision")
        storage_type = str(storage_value.get("type", "unknown")).lower() or "unknown"
        options = self._storage_options(storage_value)
        secret_readiness = tuple(
            dict(entry) for entry in self._storage_secret_readiness(storage_type, options)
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
        if not self._acquire_setup_check():
            evidence = self._storage_check_failure(
                revision,
                actor,
                progress,
                "capacity_unavailable",
            )
            return self._save_evidence(evidence, "save_storage_setup_check", revision)
        started = time.monotonic()
        try:
            try:
                future = self._setup_check_executor.submit(
                    self._run_storage_check,
                    revision,
                    actor,
                    storage_value,
                    progress,
                    started,
                )
            except Exception:
                self._release_setup_check()
                evidence = self._storage_check_failure(
                    revision,
                    actor,
                    progress,
                    "worker_unavailable",
                    started=started,
                )
                return self._save_evidence(evidence, "save_storage_setup_check", revision)
            lease = _SetupCheckLease(self._release_setup_check)
            future.add_done_callback(lambda _future: lease.worker_finished())
            try:
                try:
                    remaining = max(
                        0.0,
                        started + self._setup_check_timeout_seconds - time.monotonic(),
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
        except Exception:
            # Persistence failures are intentionally not converted into a fake
            # passed/failed check.  The caller receives the repository failure and
            # no unbounded adapter exception is returned through the API.
            raise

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
        storage_value = next(
            (
                item
                for item in self._canonical_objects(revision.document, "storages")
                if item.get("id") == storage_id
            ),
            None,
        )
        if storage_value is None:
            raise LookupError(f"Storage {storage_id!r} was not found in the revision")
        storage_type = str(storage_value.get("type", "unknown")).lower() or "unknown"
        options = self._storage_options(storage_value)
        secret_readiness = tuple(
            dict(entry) for entry in self._storage_secret_readiness(storage_type, options)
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
        if not self._acquire_setup_check():
            evidence = self._storage_check_failure(
                revision,
                actor,
                progress,
                "capacity_unavailable",
            )
            return self._save_evidence(evidence, "save_storage_setup_check", revision)
        started = time.monotonic()
        try:
            try:
                future = self._setup_check_executor.submit(
                    self._run_storage_check,
                    revision,
                    actor,
                    storage_value,
                    progress,
                    started,
                )
            except Exception:
                self._release_setup_check()
                evidence = self._storage_check_failure(
                    revision,
                    actor,
                    progress,
                    "worker_unavailable",
                    started=started,
                )
                return self._save_evidence(evidence, "save_storage_setup_check", revision)
            lease = _SetupCheckLease(self._release_setup_check)
            future.add_done_callback(lambda _future: lease.worker_finished())
            try:
                try:
                    remaining = max(
                        0.0,
                        started + self._setup_check_timeout_seconds - time.monotonic(),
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
        except Exception:
            # Persistence failures are intentionally not converted into a fake
            # passed/failed check.  The caller receives the repository failure and
            # no unbounded adapter exception is returned through the API.
            raise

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

    def storage_check_evidence(self, revision_id: str, storage_id: str) -> dict[str, object] | None:
        revision = self._managed.require(revision_id)
        getter = getattr(self._repository, "get_storage_setup_check", None)
        evidence = getter(revision_id, storage_id) if getter is not None else None
        return (
            None
            if evidence is None
            else self._storage_check_document_for_revision(revision, evidence)
        )

    # ------------------------------------------------------------------
    # V2 Storage management operator projection (Slice 39, Task 39.1)
    #
    # The projection composes the exact immutable Active revision consumed by
    # runtime with the existing bounded reference evidence and Storage check
    # documents. It performs zero Storage reads and zero mutation; the latest
    # check document is diagnostic evidence, never configuration authority.
    # ------------------------------------------------------------------

    _STORAGE_INVENTORY_LIMIT = 100
    _REFERENCE_DETAIL_LIMIT = 32

    # The Rules workspace read projection (Slice 41, Task 41.1) must deliver
    # the complete bounded inventory, never a silently truncated page.  Active
    # rule families live inside one managed document capped at 1 MiB
    # (``_canonical_document``), so every legal Active section is bounded by
    # that document rather than by an arbitrary per-section page.  The
    # per-family limits below are the exact document-derived maxima: each is
    # the largest section that can coexist with one minimal object in every
    # other required family inside a 1 MiB canonical document.  Backend and
    # frontend enforce the same bound, so a validated Active section can never
    # fail closed in the browser as malformed.
    _RULES_INVENTORY_LIMITS = {
        "typeBindings": 8648,
        "recognitionTypes": 47569,
        "recognitionRules": 9261,
        "metadataPolicies": 33758,
        "namingPolicies": 95138,
        "classificationPolicies": 47569,
        "organizePolicies": 34884,
    }

    _RULE_FAMILIES = {
        "typeBindings": "recognitionTypePolicies",
        "recognitionTypes": "recognitionTypes",
        "recognitionRules": "recognitionRules",
        "metadataPolicies": "metadataPolicies",
        "namingPolicies": "namingPolicies",
        "classificationPolicies": "classificationPolicies",
        "organizePolicies": "organizePolicies",
    }

    # Which lifecycle operations the backend actually accepts for one family.
    # The V2 workspace renders exactly this authority: it never offers an action
    # the application would reject (OrganizePolicy has no enable state) and never
    # implies a family is authored here when it is a later dependent unit.
    _RULE_WORKSPACE_FAMILIES = (
        "recognitionRules",
        "typeBindings",
        "recognitionTypes",
        "metadataPolicies",
        "namingPolicies",
        "classificationPolicies",
        "organizePolicies",
    )
    _RULE_WORKSPACE_DEFERRED = "this rules family is not available in the current workspace"

    def _rules_actions(self, *, available: bool, reason: str | None = None) -> dict[str, object]:
        unavailability = None if available else (reason or "unavailable")
        actions: dict[str, object] = {}
        for family in self._RULE_FAMILIES:
            authored = family in self._RULE_WORKSPACE_FAMILIES
            supports_enabled = family != "organizePolicies"
            actions[family] = {
                "create": authored and available,
                "edit": authored and available,
                "copy": authored and available,
                "toggle": authored and available and supports_enabled,
                "remove": authored and available,
                "blocker": (
                    None
                    if authored and available
                    else (
                        self._RULE_WORKSPACE_DEFERRED
                        if authored is False and available
                        else unavailability
                    )
                ),
            }
        return actions

    @staticmethod
    def _rules_text(value: object, maximum: int = 240) -> str:
        text = str(value or "").replace("\x00", " ").replace("\r", " ").replace("\n", " ")
        return text[:maximum]

    @classmethod
    def _rules_summary(cls, family: str, item: Mapping[str, object]) -> str:
        """One short operator-language summary for a list row.

        The summary is searchable in the same inventory request, so it uses the
        same business vocabulary as the form labels instead of exposing raw
        enum/technical spellings to the operator.
        """

        if family == "typeBindings":
            return " · ".join(
                f"{label} {cls._rules_text(item.get(field), 64)}"
                for label, field in (
                    ("元数据", "metadataPolicy"),
                    ("命名", "namingPolicy"),
                    ("分类", "classificationPolicy"),
                    ("整理", "organizePolicy"),
                )
            )
        if family == "recognitionRules":
            return (
                f"输出 {cls._rules_text(item.get('outputRecognitionType'), 64)} · "
                f"优先级 {item.get('priority', 0)} · 得分 {item.get('score', 0)}"
            )
        if family == "metadataPolicies":
            query_type = cls._rules_text(item.get("mediaQueryType") or "auto", 32)
            return " · ".join(
                value
                for value in (
                    cls._rules_text(item.get("providerId"), 64),
                    {
                        "auto": "电影或剧集",
                        "movie": "电影",
                        "tv": "剧集",
                        "none": "不查询",
                    }.get(query_type, query_type),
                    cls._rules_text(item.get("language"), 32),
                    cls._rules_text(item.get("region"), 32),
                )
                if value
            )
        if family == "namingPolicies":
            mode = cls._rules_text(item.get("mediaTypeMode") or "auto", 32)
            return {
                "auto": "按媒体类型使用模板",
                "movie": "电影模板",
                "tv": "剧集模板",
                "shared": "通用模板",
            }.get(mode, f"{mode} 模板")
        if family == "classificationPolicies":
            rules = item.get("rules", [])
            return f"{len(rules) if isinstance(rules, list) else 0} 条分类规则"
        if family == "organizePolicies":
            operation = cls._rules_text(item.get("operation") or "MOVE", 32).upper()
            conflict = cls._rules_text(item.get("conflictStrategy") or "manual", 32)
            operation_label = {
                "MOVE": "移动",
                "COPY": "复制",
                "HARD_LINK": "硬链接",
                "SOFT_LINK": "软链接",
            }.get(operation, operation)
            conflict_label = {
                "manual": "手动处理",
                "skip": "跳过",
                "rename": "自动改名",
                "overwrite": "覆盖",
            }.get(conflict, conflict)
            return f"{operation_label} · 冲突时{conflict_label}"
        return cls._rules_text(item.get("description") or "识别类型", 240)

    @classmethod
    def _rules_reference_counts(cls, document: Mapping[str, object]) -> dict[tuple[str, str], int]:
        counts: dict[tuple[str, str], int] = {}

        def add(family: str, object_id: object) -> None:
            if isinstance(object_id, str) and object_id:
                key = (family, object_id)
                counts[key] = counts.get(key, 0) + 1

        for rule in cls._canonical_objects(document, "recognitionRules"):
            add("recognitionTypes", rule.get("outputRecognitionType"))
        for binding in cls._canonical_objects(document, "recognitionTypePolicies"):
            add("recognitionTypes", binding.get("recognitionType"))
            add("metadataPolicies", binding.get("metadataPolicy"))
            add("namingPolicies", binding.get("namingPolicy"))
            add("classificationPolicies", binding.get("classificationPolicy"))
            add("organizePolicies", binding.get("organizePolicy"))
        return counts

    def active_rules_workspace(
        self,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
    ) -> dict[str, object]:
        """Return one complete, secret-free read model from the exact Active revision."""

        try:
            active = self._managed.active()
        except Exception:
            return self._rules_unavailable(family=family, query=query, enabled=enabled)
        if active is None:
            return self._rules_no_active(family=family, query=query, enabled=enabled)
        document = self._rules_workspace_from_active(
            active,
            family=family,
            query=query,
            enabled=enabled,
        )
        document_active = document.get("active")
        # The public inventory keeps its Task 41.1 contract: no revisionId
        # crosses this HTTP boundary. The exact identity is published only by
        # the narrow ``active_rule_readiness`` Settings projection, which is
        # derived from the same single in-memory Active object.
        if isinstance(document_active, dict):
            document = {
                **document,
                "active": {
                    key: value for key, value in document_active.items() if key != "identity"
                },
            }
        return document

    def active_rule_readiness(self) -> dict[str, object]:
        """Return the Settings readiness projection bound to one Active read.

        The identity and the counts/state/gaps are derived from the same
        immutable Active revision object held in memory for this call, so a
        concurrent activation that lands between two repository reads can never
        produce a mixed snapshot whose revision identity describes one revision
        while the counts describe another. The revision identity itself stays
        out of the rules-inventory contract (Task 41.1) and is only published
        through this narrow Settings projection.
        """

        try:
            active = self._managed.active()
        except Exception:
            return {
                "available": False,
                "reason": "unavailable",
                "active": None,
                "state": "UNAVAILABLE",
                "gaps": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            }
        if active is None:
            return {
                "available": False,
                "reason": "no_active",
                "active": None,
                "state": "NO_ACTIVE",
                "gaps": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            }
        document = self._rules_workspace_from_active(active, include_sections=False)
        if not document.get("available"):
            reason = document.get("reason")
            readiness = document.get("readiness")
            readiness = readiness if isinstance(readiness, dict) else {}
            return {
                "available": False,
                "reason": reason if reason in {"no_active", "malformed"} else "unavailable",
                "active": None,
                "state": readiness.get("state", "UNAVAILABLE"),
                "gaps": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            }
        document_active = document.get("active")
        document_active = document_active if isinstance(document_active, dict) else {}
        readiness = document.get("readiness")
        readiness = readiness if isinstance(readiness, dict) else {}
        overview = document.get("overview")
        overview = overview if isinstance(overview, dict) else {}
        identity = document_active.get("identity")
        return {
            "available": True,
            "reason": None,
            "active": identity if isinstance(identity, dict) else None,
            "state": readiness.get("state", "UNAVAILABLE"),
            "gaps": list(readiness.get("gaps") or []),
            "counts": dict(overview.get("counts") or {}),
            "enabledCounts": dict(overview.get("enabledCounts") or {}),
        }

    def _rules_unavailable(
        self,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
    ) -> dict[str, object]:
        return {
            "available": False,
            "reason": "unavailable",
            "active": None,
            "readiness": {"state": "UNAVAILABLE", "gaps": []},
            "overview": {
                "relationship": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            },
            "sections": {key: [] for key in self._RULE_FAMILIES},
            "actions": self._rules_actions(available=False, reason="unavailable"),
            "filters": {"family": family, "query": query, "enabled": enabled},
        }

    def _rules_no_active(
        self,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
    ) -> dict[str, object]:
        return {
            **self._rules_unavailable(family=family, query=query, enabled=enabled),
            "reason": "no_active",
            "actions": self._rules_actions(available=False, reason="no_active"),
            "readiness": {"state": "NO_ACTIVE", "gaps": []},
        }

    def _rules_workspace_from_active(
        self,
        active: ManagedConfigurationRevision,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
        include_sections: bool = True,
    ) -> dict[str, object]:
        """Derive the workspace read model from one in-memory Active revision.

        ``active`` is the single repository read the caller already performed.
        Every projection below — identity, counts, gaps, sections — is derived
        from this one immutable object, so two repository reads can never mix
        one revision's identity with another's counts.
        """

        unavailable: dict[str, object] = {
            "available": False,
            "reason": "unavailable",
            "active": None,
            "readiness": {"state": "UNAVAILABLE", "gaps": []},
            "overview": {
                "relationship": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            },
            "sections": {key: [] for key in self._RULE_FAMILIES},
            "actions": self._rules_actions(available=False, reason="unavailable"),
            "filters": {"family": family, "query": query, "enabled": enabled},
        }
        try:
            self._managed.verify_integrity(active)
            raw = {
                name: self._canonical_objects(active.document, section)
                for name, section in self._RULE_FAMILIES.items()
            }
            references = self._rules_reference_counts(active.document)
        except RuntimeSnapshotUnavailable:
            return unavailable
        except Exception:
            return {
                **unavailable,
                "reason": "malformed",
                "actions": self._rules_actions(available=False, reason="malformed"),
                "readiness": {"state": "MALFORMED", "gaps": []},
            }

        needle = query.strip().casefold()
        sections: dict[str, list[dict[str, object]]] = {}
        counts: dict[str, int] = {}
        enabled_counts: dict[str, int] = {}
        # Readiness gaps are bounded to one entry per rule family so the Web
        # contract never receives more gaps than families; the bounded message
        # and next action explain the durable state without unbounded text.
        gap_text: dict[str, list[str]] = {}
        gap_actions: dict[str, str] = {}
        for family_name, values in raw.items():
            ordered = sorted(values, key=lambda value: str(value.get("id", "")))
            limit = self._RULES_INVENTORY_LIMITS[family_name]
            if len(ordered) > limit:
                return {
                    **unavailable,
                    "reason": "malformed",
                    "actions": self._rules_actions(available=False, reason="malformed"),
                    "readiness": {"state": "MALFORMED", "gaps": []},
                }
            counts[family_name] = len(ordered)
            enabled_counts[family_name] = sum(
                1 for value in ordered if value.get("enabled", True) is not False
            )
            if not ordered:
                gap_text.setdefault(family_name, []).append(
                    f"No Active {family_name} are configured."
                )
                gap_actions[family_name] = (
                    f"Add {family_name} before the recognition-to-policy chain can be used."
                )
            projected: list[dict[str, object]] = []
            for value in ordered:
                object_id = str(value["id"])
                name = self._rules_text(value.get("name") or object_id, 160)
                description = self._rules_text(value.get("description"), 320)
                summary = self._rules_summary(family_name, value)
                is_enabled = value.get("enabled", True) is not False
                if family is not None and family_name != family:
                    continue
                if enabled is not None and is_enabled is not enabled:
                    continue
                if needle and not any(
                    needle in candidate.casefold()
                    for candidate in (object_id, name, description, summary)
                ):
                    continue
                item: dict[str, object] = {
                    "id": object_id,
                    "name": name,
                    "description": description,
                    "enabled": is_enabled,
                    "summary": summary,
                    "references": {
                        "incoming": references.get((family_name, object_id), 0),
                        "impact": (
                            "referenced"
                            if references.get((family_name, object_id), 0)
                            else "unreferenced"
                        ),
                    },
                }
                if family_name == "typeBindings":
                    item["recognitionType"] = self._rules_text(value.get("recognitionType"), 64)
                    item["policyReferences"] = {
                        key: self._rules_text(value.get(key), 64)
                        for key in (
                            "metadataPolicy",
                            "namingPolicy",
                            "classificationPolicy",
                            "organizePolicy",
                        )
                    }
                projected.append(item)
            sections[family_name] = projected

        # Effective enabled bindings drive downstream readiness: a
        # RecognitionType without an enabled type binding cannot enter the
        # processing chain, even when every family has configured rows.  The
        # resolver semantics are reused exactly — disabled bindings are
        # skipped, a duplicate enabled binding per type is a malformed
        # snapshot, an enabled binding whose RecognitionType is disabled is not
        # effective, and an enabled binding that references a missing or
        # disabled downstream policy cannot resolve — so Overview cannot report
        # READY while no type has a usable downstream selection.
        enabled_bindings = [
            value for value in raw["typeBindings"] if value.get("enabled", True) is not False
        ]
        enabled_types = {
            str(value.get("id"))
            for value in raw["recognitionTypes"]
            if value.get("enabled", True) is not False
        }
        # OrganizePolicy has no enable state in the domain model, so every
        # configured organize policy stays usable by reference.
        reference_catalogs = {
            "metadataPolicy": {
                str(value.get("id"))
                for value in raw["metadataPolicies"]
                if value.get("enabled", True) is not False
            },
            "namingPolicy": {
                str(value.get("id"))
                for value in raw["namingPolicies"]
                if value.get("enabled", True) is not False
            },
            "classificationPolicy": {
                str(value.get("id"))
                for value in raw["classificationPolicies"]
                if value.get("enabled", True) is not False
            },
            "organizePolicy": {str(value.get("id")) for value in raw["organizePolicies"]},
        }
        seen_types: set[str] = set()
        effective_types: set[str] = set()
        bound_types: set[str] = set()
        unresolved: list[str] = []
        for value in enabled_bindings:
            type_id = str(value.get("recognitionType"))
            if type_id in seen_types:
                return {
                    **unavailable,
                    "reason": "malformed",
                    "actions": self._rules_actions(available=False, reason="malformed"),
                    "readiness": {"state": "MALFORMED", "gaps": []},
                }
            seen_types.add(type_id)
            if type_id not in enabled_types:
                continue
            bound_types.add(type_id)
            blocked = [
                f"{field}={value.get(field)}"
                for field, available in reference_catalogs.items()
                if str(value.get(field)) not in available
            ]
            if blocked:
                unresolved.append(f"{value.get('id')} ({', '.join(blocked)})")
                continue
            effective_types.add(type_id)
        if counts.get("typeBindings") and effective_types != enabled_types:
            if counts.get("recognitionTypes") and not effective_types:
                gap_text.setdefault("typeBindings", []).append(
                    "No enabled RecognitionType binding resolves to enabled downstream policies"
                    + (f"; unresolved: {', '.join(sorted(unresolved)[:4])}" if unresolved else "")
                    + "."
                )
                gap_actions["typeBindings"] = (
                    "Enable one type binding per RecognitionType with enabled Metadata, Naming, "
                    "Classification and Organize policy references."
                )
            elif counts.get("recognitionTypes"):
                unbound = sorted(enabled_types - bound_types)
                if unbound:
                    gap_text.setdefault("typeBindings", []).append(
                        "Some enabled RecognitionTypes have no enabled binding: "
                        + ", ".join(unbound[:8])
                        + ("" if len(unbound) <= 8 else f" and {len(unbound) - 8} more.")
                    )
                    gap_actions.setdefault(
                        "typeBindings",
                        "Enable one type binding for each listed RecognitionType.",
                    )
                if unresolved:
                    gap_text.setdefault("typeBindings", []).append(
                        "Some enabled bindings reference disabled or missing downstream policies: "
                        + ", ".join(sorted(unresolved)[:4])
                        + ("" if len(unresolved) <= 4 else f" and {len(unresolved) - 4} more.")
                    )
                    if "typeBindings" not in gap_actions:
                        gap_actions["typeBindings"] = (
                            "Enable or create the referenced Metadata, Naming, Classification and "
                            "Organize policies."
                        )
                    elif unbound:
                        # Both conditions coexist, so the single bounded next
                        # action must name both safe corrections rather than
                        # promising only one of them.
                        gap_actions["typeBindings"] = (
                            "Enable the missing type bindings and enable or create the referenced "
                            "Metadata, Naming, Classification and Organize policies."
                        )
        gaps = [
            {
                "family": family_name,
                "message": self._rules_text(" ".join(messages), 320),
                "nextAction": self._rules_text(gap_actions[family_name], 320),
            }
            for family_name, messages in gap_text.items()
        ]

        return {
            "available": True,
            "reason": None,
            "active": {
                "status": "ACTIVE",
                "version": active.version,
                "sequence": active.revision_sequence or active.version,
                # The exact revision identity stays inside this internal
                # projection only. The public rules inventory keeps its Task
                # 41.1 contract (no revisionId on the wire); the narrow
                # Settings readiness projection publishes it via
                # ``active_rule_readiness`` so identity and counts always
                # describe the same in-memory Active object.
                "identity": {
                    "status": "ACTIVE",
                    "revisionId": active.revision_id,
                    "version": active.version,
                    "sequence": active.revision_sequence or active.version,
                },
            },
            "readiness": {
                "state": "READY" if not gaps else "PARTIAL" if any(counts.values()) else "EMPTY",
                "gaps": gaps,
            },
            "overview": {
                "relationship": [
                    "RecognitionRule",
                    "RecognitionType",
                    "RecognitionTypePolicy",
                    "MetadataPolicy",
                    "NamingPolicy",
                    "ClassificationPolicy",
                    "OrganizePolicy",
                ],
                "counts": counts,
                "enabledCounts": enabled_counts,
            },
            "sections": sections if include_sections else {key: [] for key in self._RULE_FAMILIES},
            "actions": self._rules_actions(available=True),
            "filters": {"family": family, "query": query, "enabled": enabled},
        }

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
            values = self._canonical_objects(active.document, "storages")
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
        options = cls._storage_options(item)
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
            values = self._canonical_objects(active.document, "storages")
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
            None
            if evidence is None
            else self._storage_check_document_for_revision(active, evidence)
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
        options = self._storage_options(value)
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
            "secretReadiness": self._storage_secret_readiness(storage_type, options),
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
            projected = self._storage_check_document_for_revision(active, evidence)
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
            for index, item in enumerate(self._canonical_objects(active.document, section)):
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
                values = self._canonical_objects(active.document, section)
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
            self._storage_check_document_for_revision(revision, evidence)
            for evidence in getter(revision.revision_id, limit=128)
        ]

    def _storage_check_document_for_revision(
        self,
        revision: ManagedConfigurationRevision,
        evidence: StorageSetupCheckEvidence,
    ) -> dict[str, object]:
        value = evidence.document()
        current_storage = next(
            (
                item
                for item in self._canonical_objects(revision.document, "storages")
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
            evidence.revision_version != revision.version
            or evidence.revision_digest != revision.digest
        ):
            stale_reason = "revision_changed"
        else:
            current_type = str(current_storage.get("type", "")).lower()
            current_readiness = tuple(
                dict(entry)
                for entry in self._storage_secret_readiness(
                    current_type, self._storage_options(current_storage)
                )
            )
            if current_readiness != evidence.secret_readiness:
                stale_reason = "secret_readiness_changed"
        value["stale"] = stale_reason is not None
        value["current"] = stale_reason is None
        value["staleReason"] = stale_reason
        return value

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
                str(item["id"]): item
                for item in self._canonical_objects(revision.document, "storages")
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
            for storage in self._canonical_objects(check_document, "storages"):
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

    def referenced_storage_ids(self, revision: ManagedConfigurationRevision) -> list[str]:
        """Return the Storage IDs referenced by ResourceLibraries and MediaLibraries."""

        referenced: list[str] = []
        for section in ("resourceLibraries", "mediaLibraries"):
            if section not in revision.document:
                continue
            for library in self._canonical_objects(revision.document, section):
                storage_id = str(library.get("storageId", ""))
                if storage_id and storage_id not in referenced:
                    referenced.append(storage_id)
        return referenced

    def require_current_storage_checks(self, revision: ManagedConfigurationRevision) -> None:
        """Require current read-only per-Storage checks for referenced enabled Storages.

        Checked activation is provider-neutral: every enabled Storage referenced by
        a ResourceLibrary or MediaLibrary must have passed, exact-revision evidence.
        Disabled referenced Storages are not required; a referenced-but-missing
        Storage fails closed.
        """

        storage_values = {
            str(value.get("id")): value
            for value in self._canonical_objects(revision.document, "storages")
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
                for entry in self._storage_secret_readiness(
                    str(storage.get("type", "")).lower() or "unknown",
                    self._storage_options(storage),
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
            for item in self._canonical_objects(revision.document, "resourceLibraries")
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
            return cls._canonical_objects(document, section)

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
        type_ids = {
            str(item.get("id"))
            for item in objects("recognitionTypes")
            if item.get("enabled", True) is True
        }
        for policy in objects("recognitionTypePolicies"):
            if policy.get("enabled", True) is False:
                continue
            if str(policy.get("recognitionType")) not in type_ids:
                continue
            if str(policy.get("namingPolicy")) not in naming_ids:
                continue
            if str(policy.get("organizePolicy")) not in organize_ids:
                continue
            classification_id = str(policy.get("classificationPolicy"))
            for classification in objects("classificationPolicies"):
                if str(classification.get("id")) != classification_id:
                    continue
                if classification.get("enabled", True) is False:
                    continue
                rules = classification.get("rules", [])
                if any(
                    isinstance(rule, Mapping)
                    and cls._classification_rule_library_id(rule) in library_ids
                    for rule in rules
                ):
                    return True
        return False

    @staticmethod
    def _classification_rule_library_id(rule: Mapping[str, object]) -> str:
        """Return the rule's explicit MediaLibrary reference, or an empty string.

        The reference is never inferred from the legacy ``library`` display name:
        an ambiguous or missing reference must stay visibly unresolved so the
        operator corrects it, rather than silently resolving to a guessed library.
        """

        result = rule.get("result")
        result = result if isinstance(result, Mapping) else rule
        explicit = result.get("mediaLibraryId")
        if isinstance(explicit, str) and explicit.strip():
            return explicit
        return ""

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

    @staticmethod
    def is_canonical_object_id(value: object) -> bool:
        """The published identity one Active object section actually accepts.

        This is the exact rule ``_canonical_objects`` applies to every stored
        object, so a reader can address any identity a published configuration
        carries instead of holding a second, narrower grammar.
        """

        return (
            isinstance(value, str)
            and bool(value.strip())
            and len(value) <= 64
            and not any(character in value for character in "/\\\x00")
        )

    @classmethod
    def _canonical_objects(
        cls, document: Mapping[str, object], section: str
    ) -> list[dict[str, object]]:
        """Return the complete, validated object section from the managed Draft.

        Presentation limits and remote redaction must never become the source of a
        replacement section.  The managed document already has a bounded whole
        document size, so the canonical read is complete rather than paginated.
        """
        if section not in document:
            raise ValueError(f"{section} is missing")
        values = document[section]
        if not isinstance(values, list):
            raise ValueError(f"{section} must be an array")
        result: list[dict[str, object]] = []
        seen: set[str] = set()
        for index, value in enumerate(values):
            if not isinstance(value, Mapping):
                raise ValueError(f"{section}[{index}] must be an object")
            item = copy.deepcopy(dict(value))
            object_id = item.get("id")
            if not cls.is_canonical_object_id(object_id):
                raise ValueError(f"{section}[{index}] has an invalid or missing id")
            if object_id in seen:
                raise ValueError(f"{section} contains duplicate id {object_id!r}")
            seen.add(object_id)
            result.append(item)
        return result

    @classmethod
    def _objects(cls, document: Mapping[str, object], section: str, *, redact_remote: bool = False):
        result = cls._canonical_objects(document, section)
        redacted = []
        for item in result:
            if redact_remote:
                # Storage definitions are editable through the typed form for every
                # supported provider.  The projection is deliberately separate from
                # the canonical document so readiness can reflect deployment state
                # without becoming persisted configuration or a runtime side effect.
                item = copy.deepcopy(item)
                storage_type = str(item.get("type", "")).lower()
                item.setdefault("readOnly", False)
                item.setdefault("enabled", True)
                options = cls._storage_options(item)
                item["options"] = options
                item["editability"] = "guided"
                item = ManagedDocumentRedactor.redact(
                    item,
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
                item["secretReadiness"] = cls._storage_secret_readiness(storage_type, options)
            redacted.append(item)
        return redacted

    @classmethod
    def _storage_options(cls, item: Mapping[str, object]) -> dict[str, object]:
        options = item.get("options")
        if isinstance(options, Mapping):
            return copy.deepcopy(dict(options))
        # Complete JSON bootstrap documents historically kept provider fields at
        # the Storage object level.  Project those fields into the same safe form
        # used by guided managed objects while retaining the canonical document.
        provider_fields = {
            field for fields in cls._STORAGE_SECRET_ENV_FIELDS.values() for field in fields
        }
        provider_fields.update(
            {
                "baseUrl",
                "connectTimeout",
                "requestTimeout",
                "maxConcurrency",
                "maxRetries",
                "pageSize",
                "host",
                "share",
                "domain",
                "port",
                "operationTimeout",
                "bucket",
                "endpoint",
                "region",
                "forcePathStyle",
                "multipartThreshold",
                "multipartPartSize",
            }
        )
        return {field: copy.deepcopy(item[field]) for field in provider_fields if field in item}

    @classmethod
    def _storage_secret_readiness(
        cls, storage_type: str, options: Mapping[str, object]
    ) -> list[dict[str, object]]:
        readiness = []
        for field in cls._STORAGE_SECRET_ENV_FIELDS.get(storage_type, ()):
            env_name = options.get(field)
            if not isinstance(env_name, str) or not env_name:
                continue
            readiness.append(
                {
                    "field": field,
                    "env": env_name,
                    "state": "SET" if os.environ.get(env_name) else "UNSET",
                }
            )
        return readiness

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
    def _normalize(
        cls, kind: ConfigurationObjectKind, value: Mapping[str, object]
    ) -> dict[str, object]:
        section = cls._section(kind)
        allowed = {
            ConfigurationObjectKind.STORAGE: cls._STORAGE_FIELDS,
            ConfigurationObjectKind.RESOURCE_LIBRARY: cls._RESOURCE_FIELDS,
            ConfigurationObjectKind.MEDIA_LIBRARY: cls._MEDIA_FIELDS,
            ConfigurationObjectKind.RECOGNITION_TYPE: cls._RECOGNITION_TYPE_FIELDS,
            ConfigurationObjectKind.RECOGNITION_RULE: cls._RECOGNITION_RULE_FIELDS,
            ConfigurationObjectKind.RECOGNITION_TYPE_POLICY: cls._RECOGNITION_TYPE_POLICY_FIELDS,
            ConfigurationObjectKind.METADATA_POLICY: (cls._METADATA_POLICY_FIELDS - {"mediaType"}),
            ConfigurationObjectKind.NAMING_POLICY: cls._NAMING_POLICY_FIELDS,
            ConfigurationObjectKind.CLASSIFICATION_POLICY: cls._CLASSIFICATION_POLICY_FIELDS,
            ConfigurationObjectKind.ORGANIZE_POLICY: cls._ORGANIZE_POLICY_FIELDS,
            ConfigurationObjectKind.SCHEDULE: cls._AUTOMATION_TASK_DEFINITION_FIELDS,
            ConfigurationObjectKind.WEBHOOK_DEFINITION: cls._WEBHOOK_FIELDS,
        }[kind]
        unknown = set(value).difference(allowed)
        if unknown:
            raise ValueError(f"{section} contains unsupported field {sorted(unknown)[0]!r}")
        object_id = value.get("id")
        if not isinstance(object_id, str) or not object_id.strip() or len(object_id) > 64:
            raise ValueError(f"{section} id must be a bounded non-empty string")
        if any(character in object_id for character in "/\\\x00"):
            raise ValueError(f"{section} id contains an invalid character")
        if kind is ConfigurationObjectKind.SCHEDULE:
            definition = AutomationTaskDefinition.from_document(value)
            return cls._bounded_object(section, definition.document())
        if kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
            try:
                definition = WebhookDefinition.from_document(value)
            except ValueError as error:
                # The domain validator messages are bounded and never contain
                # submitted secret values; keep that property at the API edge.
                message = cls._bounded_utf8(str(error), 384)
                raise ValueError(f"Webhook {message}") from error
            return cls._bounded_object(section, definition.document())
        if kind is ConfigurationObjectKind.ORGANIZE_POLICY:
            operation = value.get("operation")
            if (
                not isinstance(operation, str)
                or not operation.strip()
                or len(operation) > 64
                or "\x00" in operation
            ):
                raise ValueError("OrganizePolicy operation must be bounded non-empty text")
            # Reuse the runtime loader so a managed edit cannot accept, reject, or
            # normalize an organize policy differently from the Active snapshot; the
            # domain objects it builds own every bound and the overwrite cross-field rule.
            try:
                policy = parse_organize_policy(copy.deepcopy(dict(value)))
            except ValueError as error:
                raise ValueError(f"OrganizePolicy {cls._bounded_utf8(str(error), 384)}") from error
            if policy.operation not in {
                OrganizeOperationType.MOVE,
                OrganizeOperationType.COPY,
                OrganizeOperationType.HARD_LINK,
                OrganizeOperationType.SOFT_LINK,
            }:
                raise ValueError(
                    "OrganizePolicy operation must be Move, Copy, HardLink, or SoftLink"
                )
            normalized = {
                "id": policy.policy_id,
                "operation": policy.operation.value,
                "conflictStrategy": policy.conflict_strategy.value,
                "duplicateDetection": cls._hash_document(policy),
                "rollback": cls._rollback_document(policy),
                "sourceDirectoryCleanup": cls._cleanup_document(policy),
                "attachments": cls._attachment_document(policy),
            }
            return cls._bounded_object(section, normalized)
        name = value.get("name", object_id)
        if not isinstance(name, str) or not name.strip() or len(name) > 120:
            raise ValueError(f"{section} name must be a bounded non-empty string")
        result = {"id": object_id, "name": name}
        if kind is ConfigurationObjectKind.CLASSIFICATION_POLICY:
            rules_value = value.get("rules")
            if not isinstance(rules_value, list) or not rules_value or len(rules_value) > 128:
                raise ClassificationError(
                    ClassificationErrorCode.INVALID_POLICY,
                    "ClassificationPolicy rules must be a non-empty bounded array",
                )
            rules: list[dict[str, object]] = []
            domain_rules: list[ClassificationRule] = []
            for index, rule_value in enumerate(rules_value):
                if not isinstance(rule_value, Mapping):
                    raise ClassificationError(
                        ClassificationErrorCode.INVALID_RULE,
                        f"ClassificationPolicy rules[{index}] must be an object",
                    )
                domain_rule, normalized_rule = cls._classification_rule(rule_value, index=index)
                domain_rules.append(domain_rule)
                rules.append(normalized_rule)
            description = cls._text(value, "description", "", 500, "ClassificationPolicy")
            enabled = cls._bool(value, "enabled", True, "ClassificationPolicy")
            priority = cls._int(value, "priority", 0, "ClassificationPolicy")
            ClassificationPolicy(
                object_id,
                name,
                tuple(domain_rules),
                description,
                enabled,
                priority,
            )
            result.update(
                {
                    "description": description,
                    "enabled": enabled,
                    "priority": priority,
                    "rules": rules,
                }
            )
            return cls._bounded_object(section, result)
        if kind is ConfigurationObjectKind.NAMING_POLICY:
            media_type_mode = value.get("mediaTypeMode", "auto")
            missing_strategy = value.get("missingVariableStrategy", "omit_token")
            try:
                mode = NamingMediaTypeMode(media_type_mode)
                strategy = MissingVariableStrategy(missing_strategy)
            except (TypeError, ValueError) as error:
                raise ValueError(
                    "NamingPolicy mediaTypeMode or missingVariableStrategy is unsupported"
                ) from error
            max_length = cls._bounded_int(
                value,
                "maxComponentLength",
                200,
                minimum=8,
                maximum=255,
                label="NamingPolicy",
            )
            templates = {
                "directoryTemplate": value.get("directoryTemplate", "{title} ({year})"),
                "filenameTemplate": value.get("filenameTemplate", "{title} ({year}).{ext}"),
                "seriesDirectoryTemplate": value.get("seriesDirectoryTemplate", "{title} ({year})"),
                "seasonDirectoryTemplate": value.get(
                    "seasonDirectoryTemplate", "Season {season:02}"
                ),
                "episodeFilenameTemplate": value.get(
                    "episodeFilenameTemplate",
                    "{title} - S{season:02}E{episode:02} - {episode_title}.{ext}",
                ),
                "multiEpisodeFileTemplate": value.get(
                    "multiEpisodeFileTemplate", "{title} - S{season:02}{episodes}.{ext}"
                ),
            }
            for field, template in templates.items():
                if not isinstance(template, str):
                    raise ValueError(f"NamingPolicy {field} must be bounded non-empty text")
                if not template:
                    raise NamingError(
                        NamingErrorCode.INVALID_TEMPLATE,
                        f"NamingPolicy {field} is empty",
                    )
                if len(template.encode("utf-8")) > 4096:
                    raise NamingError(
                        NamingErrorCode.COMPONENT_TOO_LONG,
                        f"NamingPolicy {field} exceeds the template limit",
                    )
                if "\x00" in template:
                    raise NamingError(
                        NamingErrorCode.UNSAFE_PATH,
                        f"NamingPolicy {field} contains NUL",
                    )
            description = value.get("description", "")
            if not isinstance(description, str) or len(description) > 500 or "\x00" in description:
                raise ValueError("NamingPolicy description must be bounded text")
            enabled = cls._bool(value, "enabled", True, "NamingPolicy")
            policy = NamingPolicy(
                object_id,
                name,
                templates["directoryTemplate"],
                templates["filenameTemplate"],
                templates["seriesDirectoryTemplate"],
                templates["seasonDirectoryTemplate"],
                templates["episodeFilenameTemplate"],
                templates["multiEpisodeFileTemplate"],
                description,
                enabled,
                mode,
                strategy,
                max_component_length=max_length,
            )
            validate_naming_policy(policy)
            result.update(templates)
            result.update(
                {
                    "description": description,
                    "enabled": enabled,
                    "mediaTypeMode": mode.value,
                    "missingVariableStrategy": strategy.value,
                    "maxComponentLength": max_length,
                }
            )
            return result
        if kind is ConfigurationObjectKind.METADATA_POLICY:
            provider_id = cls._metadata_identifier(value, "providerId", "MetadataPolicy")
            raw_query_type = value.get("mediaQueryType")
            try:
                query_type = MediaQueryType(raw_query_type) if raw_query_type is not None else None
            except (TypeError, ValueError) as error:
                raise ValueError("MetadataPolicy query type is unsupported") from error
            media_type = None
            language = cls._metadata_locale(value.get("language"), "language", language=True)
            region = cls._metadata_locale(value.get("region"), "region", language=False)
            automatic = cls._bounded_number(
                value, "automaticThreshold", 90, minimum=0, maximum=100, label="MetadataPolicy"
            )
            confirmation = cls._bounded_number(
                value, "confirmationThreshold", 70, minimum=0, maximum=100, label="MetadataPolicy"
            )
            gap = cls._bounded_number(
                value, "minimumScoreGap", 5, minimum=0, maximum=100, label="MetadataPolicy"
            )
            timeout = cls._bounded_number(
                value, "timeout", 10, minimum=0.001, maximum=120, label="MetadataPolicy"
            )
            retry_count = cls._bounded_int(
                value, "retryCount", 2, minimum=0, maximum=10, label="MetadataPolicy"
            )
            max_candidates = cls._bounded_int(
                value, "maxCandidates", 20, minimum=1, maximum=100, label="MetadataPolicy"
            )
            max_pages = cls._bounded_int(
                value, "maxSearchPages", 2, minimum=1, maximum=10, label="MetadataPolicy"
            )
            max_requests = cls._bounded_int(
                value, "maxProviderRequests", 6, minimum=1, maximum=100, label="MetadataPolicy"
            )
            max_enrichments = cls._bounded_int(
                value, "maxCandidateEnrichments", 2, minimum=0, maximum=100, label="MetadataPolicy"
            )
            enabled = cls._bool(value, "enabled", True, "MetadataPolicy")
            # Reuse the production domain semantics, including threshold ordering.
            MetadataPolicy(
                object_id,
                provider_id,
                media_type,
                language,
                region,
                name,
                query_type,
                automatic,
                confirmation,
                gap,
                timeout,
                RetryPolicy(retry_count),
                max_candidates=max_candidates,
                max_search_pages=max_pages,
                max_provider_requests=max_requests,
                max_candidate_enrichments=max_enrichments,
                enabled=enabled,
            )
            result.update(
                {
                    "providerId": provider_id,
                    "automaticThreshold": automatic,
                    "confirmationThreshold": confirmation,
                    "minimumScoreGap": gap,
                    "timeout": timeout,
                    "retryCount": retry_count,
                    "maxCandidates": max_candidates,
                    "maxSearchPages": max_pages,
                    "maxProviderRequests": max_requests,
                    "maxCandidateEnrichments": max_enrichments,
                    "enabled": enabled,
                }
            )
            if query_type is not None:
                result["mediaQueryType"] = query_type.value
            if language is not None:
                result["language"] = language
            if region is not None:
                result["region"] = region
            return cls._bounded_object(section, result)
        if kind is ConfigurationObjectKind.RECOGNITION_TYPE:
            description = value.get("description", "")
            enabled = value.get("enabled", True)
            if not isinstance(description, str) or len(description) > 1000:
                raise ValueError("RecognitionType description must be bounded text")
            if not isinstance(enabled, bool):
                raise ValueError("RecognitionType enabled must be boolean")
            result.update({"description": description, "enabled": enabled})
            return result
        if kind is ConfigurationObjectKind.RECOGNITION_RULE:
            output = value.get("outputRecognitionType")
            if not isinstance(output, str) or not output.strip() or len(output) > 64:
                raise ValueError("RecognitionRule outputRecognitionType is required")
            condition = value.get("condition")
            cls._recognition_condition(condition)
            result.update(
                {
                    "condition": copy.deepcopy(condition),
                    "outputRecognitionType": output,
                    "enabled": cls._bool(value, "enabled", True, "RecognitionRule"),
                    "priority": cls._int(value, "priority", 0, "RecognitionRule"),
                    "score": cls._number(value, "score", 1, "RecognitionRule"),
                    "stopOnMatch": cls._bool(value, "stopOnMatch", False, "RecognitionRule"),
                    "description": cls._text(value, "description", "", 1000, "RecognitionRule"),
                }
            )
            return cls._bounded_object(section, result)
        if kind is ConfigurationObjectKind.RECOGNITION_TYPE_POLICY:
            for field in (
                "recognitionType",
                "metadataPolicy",
                "namingPolicy",
                "classificationPolicy",
                "organizePolicy",
            ):
                reference = value.get(field)
                if not isinstance(reference, str) or not reference.strip() or len(reference) > 64:
                    raise ValueError(f"RecognitionTypePolicy {field} is required")
                result[field] = reference
            result.update(
                {
                    "enabled": cls._bool(value, "enabled", True, "RecognitionTypePolicy"),
                    "priority": cls._int(value, "priority", 0, "RecognitionTypePolicy"),
                }
            )
            return cls._bounded_object(section, result)
        if kind is ConfigurationObjectKind.STORAGE:
            storage_type = value.get("type", StorageConfigurationType.LOCAL.value)
            root_input = value.get("rootPath", "")
            if str(storage_type).lower() == StorageConfigurationType.LOCAL.value:
                root = cls._host_absolute_path(root_input)
            else:
                root = root_input
            raw_options = value.get("options")
            if raw_options is None:
                storage_options = {}
            elif isinstance(raw_options, Mapping):
                storage_options = copy.deepcopy(dict(raw_options))
            else:
                storage_options = raw_options
            try:
                storage = validate_storage_configuration(
                    ManagedStorageConfiguration(
                        object_id,
                        storage_type,  # type: ignore[arg-type]
                        name,
                        root,
                        value.get("readOnly", False),  # type: ignore[arg-type]
                        value.get("enabled", True),  # type: ignore[arg-type]
                        storage_options,  # type: ignore[arg-type]
                    )
                )
            except ValueError as error:
                # Validator messages contain field names and bounded categories,
                # never submitted secret values.  Keep that property at the API
                # boundary while retaining useful recovery guidance.
                message = cls._bounded_utf8(str(error), 384)
                raise ValueError(f"Storage {message}") from error
            result.update(
                {
                    "type": storage.storage_type.value,
                    "rootPath": storage.root_path,
                    "readOnly": storage.read_only,
                    "enabled": storage.enabled,
                    "options": storage.options or {},
                }
            )
            return cls._bounded_object(section, result)
        storage_id = value.get("storageId")
        if not isinstance(storage_id, str) or not storage_id.strip():
            raise ValueError(f"{section} storageId must be a non-empty string")
        result["storageId"] = storage_id
        enabled = value.get("enabled", True)
        if not isinstance(enabled, bool):
            raise ValueError(f"{section} enabled must be boolean")
        result["enabled"] = enabled
        if kind is ConfigurationObjectKind.RESOURCE_LIBRARY:
            storage_path = value.get("storagePath", "")
            result["storagePath"] = cls._relative_path(storage_path, "ResourceLibrary storagePath")
            if "displayRootPath" in value and value["displayRootPath"] is not None:
                display_root = value["displayRootPath"]
                if not isinstance(display_root, str) or not display_root.strip():
                    raise ValueError("ResourceLibrary displayRootPath must be non-empty")
                result["displayRootPath"] = display_root
            extensions = value.get("extensions")
            if extensions is not None:
                if not isinstance(extensions, list) or not extensions:
                    raise ValueError("ResourceLibrary extensions must be a non-empty array")
                normalized_extensions = []
                for extension in extensions:
                    if not isinstance(extension, str) or not extension.strip():
                        raise ValueError("ResourceLibrary extensions must contain strings")
                    extension = extension.lower().lstrip(".")
                    if "/" in extension or "\\" in extension or "\x00" in extension:
                        raise ValueError("ResourceLibrary extension is unsafe")
                    normalized_extensions.append(extension)
                result["extensions"] = list(dict.fromkeys(normalized_extensions))
            if "maxDepth" in value:
                maximum = value["maxDepth"]
                if maximum is not None and (
                    isinstance(maximum, bool) or not isinstance(maximum, int) or maximum < 0
                ):
                    raise ValueError("ResourceLibrary maxDepth must be a non-negative integer")
                result["maxDepth"] = maximum
            for key in cls._RESOURCE_LIBRARY_POLICY_FIELDS:
                if key not in value:
                    continue
                result[key] = cls._resource_library_policy_field(key, value[key])
        else:
            result["rootPath"] = cls._relative_path(
                value.get("rootPath", ""), "MediaLibrary rootPath"
            )
        encoded = repr(result).encode("utf-8")
        if len(encoded) > cls._MAX_OBJECT_BYTES:
            raise ValueError(f"{section} object is too large")
        return result

    @classmethod
    def _resource_library_policy_field(cls, key: str, value: object) -> object:
        """Validate and normalize one ResourceLibrary include/exclude/stability field.

        The managed document is the single authority the production loader
        consumes, so the guided Save surface must accept exactly the shape the
        loader understands: an array of rule strings or ``{"kind","pattern"}``
        objects, and a strict ``stability`` object of three non-negative
        integer durations.  Nothing here trims, rewrites or invents a value.
        """

        if key in {"includeRules", "excludeRules"}:
            if not isinstance(value, list):
                raise ValueError(f"ResourceLibrary {key} must be an array of rules")
            rules: list[object] = []
            for item in value:
                if isinstance(item, str):
                    if not item or "\x00" in item:
                        raise ValueError(f"ResourceLibrary {key} rule must be a non-empty string")
                    rules.append(item)
                    continue
                if not isinstance(item, Mapping):
                    raise ValueError(f"ResourceLibrary {key} rule must be a string or an object")
                unknown = set(item).difference(cls._RESOURCE_SCAN_RULE_FIELDS)
                if unknown:
                    raise ValueError(
                        f"ResourceLibrary {key} rule contains unsupported field "
                        f"{sorted(unknown)[0]!r}"
                    )
                pattern = item.get("pattern")
                if not isinstance(pattern, str) or not pattern or "\x00" in pattern:
                    raise ValueError(
                        f"ResourceLibrary {key} rule pattern must be a non-empty string"
                    )
                rule: dict[str, object] = {"pattern": pattern}
                kind = item.get("kind", ScanRuleKind.GLOB.value)
                if not isinstance(kind, str):
                    raise ValueError(f"ResourceLibrary {key} rule kind must be a string")
                try:
                    ScanRule(ScanRuleKind(kind), pattern)
                except (ValueError, re.error) as error:
                    raise ValueError(f"ResourceLibrary {key} rule is invalid") from error
                rule["kind"] = kind
                rules.append(rule)
            return rules
        if not isinstance(value, Mapping):
            raise ValueError("ResourceLibrary stability must be an object")
        unknown = set(value).difference(cls._RESOURCE_STABILITY_FIELDS)
        if unknown:
            raise ValueError(
                f"ResourceLibrary stability contains unsupported field {sorted(unknown)[0]!r}"
            )
        stability: dict[str, object] = {}
        for name in cls._RESOURCE_STABILITY_FIELDS:
            raw = value.get(name, 0)
            if isinstance(raw, bool) or not isinstance(raw, int) or raw < 0:
                raise ValueError(f"ResourceLibrary stability {name} must be a non-negative integer")
            stability[name] = raw
        return stability

    @classmethod
    def _validate_automation_definition_reference(
        cls,
        value: Mapping[str, object],
        document: Mapping[str, object],
    ) -> None:
        resources = (
            cls._canonical_objects(document, "resourceLibraries")
            if "resourceLibraries" in document
            else []
        )
        AutomationTaskDefinition.from_document(value, resource_libraries=resources)

    @classmethod
    def _classification_rule(
        cls, value: Mapping[str, object], *, index: int = 0
    ) -> tuple[ClassificationRule, dict[str, object]]:
        if unknown := set(value).difference(cls._CLASSIFICATION_RULE_FIELDS):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}] contains unsupported field "
                f"{sorted(unknown)[0]!r}",
            )
        rule_id = value.get("id")
        if (
            not isinstance(rule_id, str)
            or not rule_id.strip()
            or len(rule_id) > 64
            or any(character in rule_id for character in "/\\\x00")
        ):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].id must be bounded and safe",
            )
        name = value.get("name", rule_id)
        if not isinstance(name, str) or not name.strip() or len(name) > 120 or "\x00" in name:
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].name must be bounded text",
            )
        conditions = value.get("conditions", {})
        result = value.get("result")
        if not isinstance(conditions, Mapping):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].conditions must be an object",
            )
        if not isinstance(result, Mapping):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].result must be an object",
            )
        if unknown := set(conditions).difference(cls._CLASSIFICATION_CONDITION_FIELDS):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].conditions contains unsupported field "
                f"{sorted(unknown)[0]!r}",
            )
        if unknown := set(result).difference(cls._CLASSIFICATION_RESULT_FIELDS):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].result contains unsupported field "
                f"{sorted(unknown)[0]!r}",
            )

        def bounded_string(field: str, *, required: bool = False, maximum: int = 200):
            raw = result.get(field)
            if raw is None and not required:
                return None
            if (
                not isinstance(raw, str)
                or (required and not raw.strip())
                or len(raw) > maximum
                or "\x00" in raw
            ):
                raise ClassificationError(
                    ClassificationErrorCode.INVALID_RULE,
                    f"ClassificationPolicy rules[{index}].result.{field} must be bounded text",
                )
            return raw

        media_library_id = bounded_string("mediaLibraryId", required=True, maximum=64)
        path_value = result.get("path")
        if isinstance(path_value, list):
            if not path_value or len(path_value) > 32:
                raise ClassificationError(
                    ClassificationErrorCode.UNSAFE_PATH,
                    f"ClassificationPolicy rules[{index}].result.path must be a bounded path",
                )
            path_parts = []
            for part_index, part in enumerate(path_value):
                if not isinstance(part, str) or not part.strip() or len(part) > 200:
                    raise ClassificationError(
                        ClassificationErrorCode.UNSAFE_PATH,
                        f"ClassificationPolicy rules[{index}].result.path[{part_index}] is invalid",
                    )
                path_parts.append(part)
            relative_path = "/".join(path_parts)
        elif isinstance(path_value, str):
            relative_path = path_value
            path_parts = path_value.split("/")
        else:
            raise ClassificationError(
                ClassificationErrorCode.UNSAFE_PATH,
                f"ClassificationPolicy rules[{index}].result.path is required",
            )

        def condition_strings(field: str) -> tuple[str, ...]:
            raw = conditions.get(field, [])
            if not isinstance(raw, list) or len(raw) > 64:
                raise ClassificationError(
                    ClassificationErrorCode.INVALID_RULE,
                    f"ClassificationPolicy rules[{index}].conditions.{field} must be a "
                    "bounded array",
                )
            values: list[str] = []
            for item in raw:
                if (
                    not isinstance(item, str)
                    or not item.strip()
                    or len(item) > 200
                    or "\x00" in item
                ):
                    raise ClassificationError(
                        ClassificationErrorCode.INVALID_RULE,
                        f"ClassificationPolicy rules[{index}].conditions.{field} contains "
                        "invalid text",
                    )
                values.append(item)
            return tuple(values)

        media_type_value = conditions.get("mediaType", conditions.get("mediaTypes", []))
        if isinstance(media_type_value, str):
            media_type_value = [media_type_value]
        if not isinstance(media_type_value, list) or len(media_type_value) > 8:
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].conditions.mediaType must be bounded",
            )
        try:
            media_types = tuple(MediaType(item) for item in media_type_value)
        except (TypeError, ValueError) as error:
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].conditions.mediaType is unsupported",
            ) from error
        canonical_year = conditions.get("canonicalYear")
        if canonical_year is not None and (
            isinstance(canonical_year, bool)
            or not isinstance(canonical_year, int)
            or not 0 <= canonical_year <= 9999
        ):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].conditions.canonicalYear must be a "
                "bounded integer",
            )
        year_min = canonical_year if canonical_year is not None else conditions.get("yearMin")
        year_max = canonical_year if canonical_year is not None else conditions.get("yearMax")
        for field, raw in (("yearMin", year_min), ("yearMax", year_max)):
            if raw is not None and (
                isinstance(raw, bool) or not isinstance(raw, int) or not 0 <= raw <= 9999
            ):
                raise ClassificationError(
                    ClassificationErrorCode.INVALID_RULE,
                    f"ClassificationPolicy rules[{index}].conditions.{field} must be a "
                    "bounded integer",
                )
        priority = cls._int(value, "priority", 0, f"ClassificationPolicy rules[{index}]")
        enabled = cls._bool(value, "enabled", True, f"ClassificationPolicy rules[{index}]")
        confidence = cls._bounded_number(
            value,
            "confidence",
            100,
            minimum=0,
            maximum=100,
            label=f"ClassificationPolicy rules[{index}]",
        )
        description = cls._text(
            value, "description", "", 500, f"ClassificationPolicy rules[{index}]"
        )
        try:
            domain = ClassificationRule(
                rule_id,
                name,
                media_library_id or "",
                relative_path,
                priority=priority,
                enabled=enabled,
                media_types=media_types,
                genres=condition_strings("genres"),
                countries=condition_strings("countries"),
                languages=condition_strings("languages"),
                year_min=year_min,
                year_max=year_max,
                keywords=condition_strings("keywords"),
                confidence=confidence,
                description=description,
            )
        except ClassificationError as error:
            if error.code is not ClassificationErrorCode.UNSAFE_PATH:
                raise
            raise ClassificationError(
                error.code,
                f"ClassificationPolicy rules[{index}].result.path: {error}",
            ) from error
        normalized_conditions: dict[str, object] = {}
        if media_types:
            normalized_conditions["mediaType"] = [item.value for item in media_types]
        for field, values in (
            ("genres", domain.genres),
            ("countries", domain.countries),
            ("languages", domain.languages),
            ("keywords", domain.keywords),
        ):
            if values:
                normalized_conditions[field] = list(values)
        if canonical_year is not None:
            normalized_conditions["canonicalYear"] = canonical_year
        else:
            if year_min is not None:
                normalized_conditions["yearMin"] = year_min
            if year_max is not None:
                normalized_conditions["yearMax"] = year_max
        normalized_result: dict[str, object] = {
            "mediaLibraryId": media_library_id or "",
            "path": list(path_parts),
        }
        normalized = {
            "id": rule_id,
            "name": name,
            "priority": priority,
            "enabled": enabled,
            "confidence": confidence,
            "description": description,
            "conditions": normalized_conditions,
            "result": normalized_result,
        }
        return domain, normalized

    @classmethod
    def _recognition_condition(cls, value: object, *, depth: int = 0) -> object:
        if depth > 16 or not isinstance(value, Mapping):
            raise ValueError("RecognitionRule condition must be a bounded object")
        if "field" in value:
            allowed = {"field", "operator", "value", "caseSensitive"}
            if unknown := set(value).difference(allowed):
                raise ValueError(
                    f"RecognitionRule condition has unsupported field {sorted(unknown)[0]!r}"
                )
            field = ConditionField(str(value.get("field", "")))
            operator = ConditionOperator(str(value.get("operator", "")))
            raw_value = value.get("value")
            cls._recognition_condition_value(field, operator, raw_value)
            AtomicCondition(
                field,
                operator,
                raw_value,
                cls._bool(value, "caseSensitive", False, "RecognitionRule condition"),
            )
            return value
        allowed = {"operator", "children"}
        if unknown := set(value).difference(allowed):
            raise ValueError(
                f"RecognitionRule condition has unsupported field {sorted(unknown)[0]!r}"
            )
        raw_children = value.get("children", [])
        if not isinstance(raw_children, list) or len(raw_children) > 64:
            raise ValueError("RecognitionRule condition children must be a bounded array")
        children = tuple(
            cls._recognition_condition(child, depth=depth + 1) for child in raw_children
        )
        # Domain construction enforces always/not/and/or cardinality.
        LogicalCondition(LogicalOperator(str(value.get("operator", ""))), children)  # type: ignore[arg-type]
        return value

    @staticmethod
    def _recognition_condition_value(
        field: ConditionField, operator: ConditionOperator, value: object
    ) -> None:
        collection_operator = operator in {
            ConditionOperator.IN,
            ConditionOperator.NOT_IN,
            ConditionOperator.BETWEEN,
            ConditionOperator.CONTAINS_ANY,
            ConditionOperator.CONTAINS_ALL,
        }
        if collection_operator:
            if not isinstance(value, list) or not value:
                raise ValueError(
                    f"RecognitionRule condition {operator.value} requires a non-empty array"
                )
            if operator is ConditionOperator.BETWEEN and len(value) != 2:
                raise ValueError("RecognitionRule condition between requires exactly two bounds")
            values = value
        else:
            if isinstance(value, (list, tuple, set, frozenset)) or value is None:
                raise ValueError(
                    f"RecognitionRule condition {operator.value} requires a scalar value"
                )
            values = [value]
        if field in NUMERIC_FIELDS:
            if any(isinstance(item, bool) or not isinstance(item, (int, float)) for item in values):
                raise ValueError(
                    f"RecognitionRule numeric field {field.value} requires numeric values"
                )
        elif field in STRING_FIELDS:
            if any(not isinstance(item, str) for item in values):
                raise ValueError(
                    f"RecognitionRule string field {field.value} requires string values"
                )
        elif field in COLLECTION_FIELDS:
            if operator in {ConditionOperator.CONTAINS, ConditionOperator.NOT_CONTAINS}:
                if not isinstance(value, str):
                    raise ValueError(
                        f"RecognitionRule collection field {field.value} requires a string value"
                    )
            elif any(not isinstance(item, str) for item in values):
                raise ValueError(
                    f"RecognitionRule collection field {field.value} requires string values"
                )

    @staticmethod
    def _bool(value: Mapping[str, object], field: str, default: bool, label: str) -> bool:
        result = value.get(field, default)
        if not isinstance(result, bool):
            raise ValueError(f"{label} {field} must be boolean")
        return result

    @staticmethod
    def _int(value: Mapping[str, object], field: str, default: int, label: str) -> int:
        result = value.get(field, default)
        if (
            isinstance(result, bool)
            or not isinstance(result, int)
            or result < -1_000_000
            or result > 1_000_000
        ):
            raise ValueError(f"{label} {field} must be a bounded integer")
        return result

    @staticmethod
    def _number(value: Mapping[str, object], field: str, default: float, label: str) -> float:
        result = value.get(field, default)
        if (
            isinstance(result, bool)
            or not isinstance(result, int | float)
            or not math.isfinite(result)
            or result < 0
            or result > 1_000_000
        ):
            raise ValueError(f"{label} {field} must be a bounded non-negative number")
        return float(result)

    @staticmethod
    def _bounded_number(
        value: Mapping[str, object],
        field: str,
        default: float,
        *,
        minimum: float,
        maximum: float,
        label: str,
    ) -> float:
        result = value.get(field, default)
        if (
            isinstance(result, bool)
            or not isinstance(result, int | float)
            or not math.isfinite(result)
            or result < minimum
            or result > maximum
        ):
            raise ValueError(f"{label} {field} must be between {minimum} and {maximum}")
        return float(result)

    @staticmethod
    def _bounded_int(
        value: Mapping[str, object],
        field: str,
        default: int,
        *,
        minimum: int,
        maximum: int,
        label: str,
    ) -> int:
        result = value.get(field, default)
        if (
            isinstance(result, bool)
            or not isinstance(result, int)
            or not minimum <= result <= maximum
        ):
            raise ValueError(f"{label} {field} must be between {minimum} and {maximum}")
        return result

    @staticmethod
    def _metadata_identifier(value: Mapping[str, object], field: str, label: str) -> str:
        result = value.get(field)
        if (
            not isinstance(result, str)
            or not result.strip()
            or len(result) > 64
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", result)
        ):
            raise ValueError(f"{label} {field} must be a bounded provider identifier")
        return result

    @staticmethod
    def _metadata_locale(value: object, field: str, *, language: bool) -> str | None:
        if value is None:
            return None
        pattern = (
            r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*" if language else r"(?:[A-Za-z]{2}|[0-9]{3})"
        )
        if not isinstance(value, str) or len(value) > 35 or not re.fullmatch(pattern, value):
            raise ValueError(f"MetadataPolicy {field} is invalid")
        return value

    @staticmethod
    def _text(
        value: Mapping[str, object], field: str, default: str, maximum: int, label: str
    ) -> str:
        result = value.get(field, default)
        if not isinstance(result, str) or len(result) > maximum:
            raise ValueError(f"{label} {field} must be bounded text")
        return result

    @classmethod
    def _bounded_object(cls, section: str, value: dict[str, object]) -> dict[str, object]:
        if len(repr(value).encode("utf-8")) > cls._MAX_OBJECT_BYTES:
            raise ValueError(f"{section} object is too large")
        return value

    @staticmethod
    def _host_absolute_path(value: object) -> str:
        path = PurePath(value) if isinstance(value, str) else None
        if (
            not isinstance(value, str)
            or not value.strip()
            or "\x00" in value
            or path is None
            or not path.is_absolute()
            or ".." in path.parts
        ):
            raise ValueError(
                "Local Storage rootPath must be a host-absolute path without NUL or parent "
                "traversal ('..')"
            )
        return value

    @staticmethod
    def _relative_path(value: object, label: str) -> str:
        if not isinstance(value, str) or "\x00" in value:
            raise ValueError(f"{label} must be a string without NUL")
        normalized = posixpath.normpath(value) if value else ""
        if (
            value.startswith(("/", "\\"))
            or "\\" in value
            or normalized in {"..", "."}
            or normalized.startswith("../")
            or any(part in {"", ".", ".."} for part in value.split("/"))
        ) and value:
            raise ValueError(f"{label} must be a safe Storage-relative path")
        return "" if not value else normalized

    @classmethod
    def _references_for(
        cls,
        kind: ConfigurationObjectKind,
        object_id: str,
        document: Mapping[str, object],
    ) -> ConfigurationReferenceEvidence:
        collector = _ReferenceEvidenceCollector()
        if kind is ConfigurationObjectKind.STORAGE:
            for section in ("resourceLibraries", "mediaLibraries"):
                if section not in document:
                    continue
                for index, item in enumerate(cls._canonical_objects(document, section)):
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
        elif kind is ConfigurationObjectKind.MEDIA_LIBRARY:
            policies = (
                cls._canonical_objects(document, "classificationPolicies")
                if "classificationPolicies" in document
                else []
            )
            for policy_index, policy in enumerate(policies):
                rules = policy.get("rules")
                if not isinstance(rules, list):
                    raise ValueError(
                        f"classificationPolicies[{policy_index}].rules must be an array"
                    )
                for rule_index, rule in enumerate(rules):
                    if not isinstance(rule, Mapping):
                        raise ValueError(
                            f"classificationPolicies[{policy_index}].rules[{rule_index}]"
                            " must be an object"
                        )
                    result = rule.get("result", rule)
                    if "result" in rule and not isinstance(result, Mapping):
                        raise ValueError(
                            f"classificationPolicies[{policy_index}].rules[{rule_index}].result"
                            " must be an object"
                        )
                    if isinstance(result, Mapping) and "mediaLibraryId" in result:
                        media_library_id = cls._required_reference_value(
                            result.get("mediaLibraryId"),
                            section="classificationPolicies",
                            index=policy_index,
                            field="mediaLibraryId",
                        )
                        if media_library_id == object_id:
                            collector.add(
                                ConfigurationReferenceItem(
                                    section="classificationPolicies",
                                    object_id=str(policy["id"]),
                                    field="mediaLibraryId",
                                )
                            )
        elif kind is ConfigurationObjectKind.RESOURCE_LIBRARY:
            for rule_index, rule in enumerate(cls._canonical_objects(document, "recognitionRules")):
                condition = rule.get("condition")
                if not isinstance(condition, Mapping):
                    raise ValueError(f"recognitionRules[{rule_index}].condition must be an object")
                if cls._contains_resource_reference(condition, object_id, rule_index=rule_index):
                    collector.add(
                        ConfigurationReferenceItem(
                            section="recognitionRules",
                            object_id=str(rule["id"]),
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
        elif kind is ConfigurationObjectKind.RECOGNITION_TYPE:
            for section, field in (
                ("recognitionRules", "outputRecognitionType"),
                ("recognitionTypePolicies", "recognitionType"),
            ):
                for index, item in enumerate(cls._canonical_objects(document, section)):
                    reference = cls._required_reference_id(
                        item, section=section, index=index, field=field
                    )
                    if reference == object_id:
                        collector.add(
                            ConfigurationReferenceItem(
                                section=section,
                                object_id=str(item["id"]),
                                field=field,
                            )
                        )
        elif kind is ConfigurationObjectKind.METADATA_POLICY:
            for index, item in enumerate(
                cls._canonical_objects(document, "recognitionTypePolicies")
            ):
                reference = cls._required_reference_id(
                    item,
                    section="recognitionTypePolicies",
                    index=index,
                    field="metadataPolicy",
                )
                if reference == object_id:
                    collector.add(
                        ConfigurationReferenceItem(
                            section="recognitionTypePolicies",
                            object_id=str(item["id"]),
                            field="metadataPolicy",
                        )
                    )
        elif kind is ConfigurationObjectKind.NAMING_POLICY:
            for index, item in enumerate(
                cls._canonical_objects(document, "recognitionTypePolicies")
            ):
                reference = cls._required_reference_id(
                    item,
                    section="recognitionTypePolicies",
                    index=index,
                    field="namingPolicy",
                )
                if reference == object_id:
                    collector.add(
                        ConfigurationReferenceItem(
                            section="recognitionTypePolicies",
                            object_id=str(item["id"]),
                            field="namingPolicy",
                        )
                    )
        elif kind is ConfigurationObjectKind.CLASSIFICATION_POLICY:
            for index, item in enumerate(
                cls._canonical_objects(document, "recognitionTypePolicies")
            ):
                reference = cls._required_reference_id(
                    item,
                    section="recognitionTypePolicies",
                    index=index,
                    field="classificationPolicy",
                )
                if reference == object_id:
                    collector.add(
                        ConfigurationReferenceItem(
                            section="recognitionTypePolicies",
                            object_id=str(item["id"]),
                            field="classificationPolicy",
                        )
                    )
        elif kind is ConfigurationObjectKind.ORGANIZE_POLICY:
            for index, item in enumerate(
                cls._canonical_objects(document, "recognitionTypePolicies")
            ):
                reference = cls._required_reference_id(
                    item,
                    section="recognitionTypePolicies",
                    index=index,
                    field="organizePolicy",
                )
                if reference == object_id:
                    collector.add(
                        ConfigurationReferenceItem(
                            section="recognitionTypePolicies",
                            object_id=str(item["id"]),
                            field="organizePolicy",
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
    def _contains_resource_reference(
        cls, value: object, object_id: str, *, rule_index: int
    ) -> bool:
        if isinstance(value, Mapping):
            if value.get("field") in {"resource_library_id", "resourceLibraryId"}:
                resource_library_id = cls._required_reference_value(
                    value.get("value"),
                    section="recognitionRules",
                    index=rule_index,
                    field="condition.value",
                )
                if resource_library_id == object_id:
                    return True
            return any(
                cls._contains_resource_reference(item, object_id, rule_index=rule_index)
                for item in value.values()
            )
        if isinstance(value, list):
            return any(
                cls._contains_resource_reference(item, object_id, rule_index=rule_index)
                for item in value
            )
        return False

    @staticmethod
    def _select_libraries(
        document: Mapping[str, object], resource_id: str | None, media_id: str | None
    ) -> tuple[dict[str, object], dict[str, object]]:
        resources = ConfigurationObjectService._canonical_objects(document, "resourceLibraries")
        media = ConfigurationObjectService._canonical_objects(document, "mediaLibraries")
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


class _SetupCheckLease:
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


def _duration_ms(started: float) -> int:
    return max(0, min(86_400_000, int((time.monotonic() - started) * 1000)))
