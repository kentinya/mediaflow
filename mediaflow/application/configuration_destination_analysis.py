"""Destination previews and bounded read-only Storage checks."""

from __future__ import annotations

import copy
import posixpath
from collections.abc import Mapping, Sequence
from concurrent.futures import TimeoutError as FutureTimeoutError
from dataclasses import dataclass, replace
from datetime import UTC, datetime

from mediaflow.application import organizer as organizer_application
from mediaflow.application.classification import (
    ClassificationPolicyRegistry,
    ClassificationPreviewService,
)
from mediaflow.application.configuration_diagnostics import (
    SetupCheckLease,
)
from mediaflow.application.configuration_values import (
    canonical_objects,
    storage_options,
    storage_secret_readiness,
)
from mediaflow.application.conflict_resolution import ConflictResolutionError, ConflictResolver
from mediaflow.application.naming import (
    NamingPolicyRegistry,
    NamingPreviewService,
)
from mediaflow.application.read_only_storage import (
    ReadOnlyStorageGuard,
    ReadOnlyStorageMutationError,
)
from mediaflow.domain.classification import (
    ClassificationError,
    ClassificationErrorCode,
    ClassificationResult,
)
from mediaflow.domain.configuration_management import (
    ConfigurationDestinationPrecheckStatus,
    ConfigurationDestinationPreviewStatus,
    ConfigurationVersionConflict,
    DestinationPrecheckEvidence,
    DestinationPreviewEvidence,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
)
from mediaflow.domain.library import MediaLibrary
from mediaflow.domain.naming import (
    NamingError,
    NamingResult,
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
from mediaflow.domain.recognition import (
    PolicyResolutionError,
    RecognitionResult,
    RecognitionTypePolicy,
    ResolvedRecognitionPolicy,
)
from mediaflow.domain.storage import (
    StorageCapabilities,
    StorageError,
    StorageErrorCode,
)
from mediaflow.infrastructure.runtime_configuration import (
    load_managed_runtime_configuration,
    load_runtime_configuration,
)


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


@dataclass(frozen=True)
class _DestinationResolution:
    normalized_input: dict[str, object]
    resolved: ResolvedRecognitionPolicy
    organize_policy: OrganizePolicy
    naming: NamingResult
    classification: ClassificationResult
    library: dict[str, object]
    composition: DestinationComposition


class ConfigurationDestinationAnalysisMixin:
    """Destination previews and bounded read-only Storage checks."""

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
                "mediaLibraryId": resolved.media_library_id,
                "mediaLibraryStorageId": str(library.get("storageId", "")),
                "mediaLibraryRootPath": composition.media_library_root,
                "classificationRuleId": classification.matched_rule_id,
                "classificationRelativePath": classification.relative_path,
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
        resolved, organize_policies = self._resolve_draft_recognition(document, recognition_type)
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
            self._naming_policy(value) for value in canonical_objects(document, "namingPolicies")
        )
        naming = NamingPreviewService(NamingPolicyRegistry(naming_policies)).preview(
            naming_context, resolved.naming_policy_id
        )
        classification_policies = tuple(
            self._classification_policy(value)
            for value in canonical_objects(document, "classificationPolicies")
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
            str(value.get("id")): value for value in canonical_objects(document, "mediaLibraries")
        }
        library = libraries.get(resolved.media_library_id)
        if library is None or not library.get("enabled", True):
            raise _DestinationPreviewFailure(
                "unresolved_media_library",
                f"MediaLibrary {resolved.media_library_id!r} is missing or disabled",
            )
        root_path = library.get("rootPath")
        if not isinstance(root_path, str):
            raise _DestinationPreviewFailure(
                "unsafe_destination",
                f"MediaLibrary {resolved.media_library_id!r}.rootPath is unsafe",
            )
        composition = compose_destination(
            root_path,
            classification.relative_path,
            naming.directory,
            naming.directory_segments,
            naming.filename,
        )
        if not composition.safe:
            owners = {
                "mediaLibrary.rootPath": f"MediaLibrary:{resolved.media_library_id}",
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
            for value in canonical_objects(revision.document, "storages")
        }
        storage_id = str(resolutions[0][1].library.get("storageId", ""))
        storage_value = storage_values.get(storage_id)
        if storage_value is None:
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
        readiness = storage_secret_readiness(storage_type, storage_options(storage_value))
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
        if not self._diagnostics.try_acquire():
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
            future = self._diagnostics.submit(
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
            self._diagnostics.release()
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
        lease = SetupCheckLease(self._diagnostics.release)
        future.add_done_callback(lambda _future: lease.worker_finished())
        try:
            try:
                evidence = future.result(timeout=self._diagnostics.timeout_seconds)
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
                media_library_id=resolution.resolved.media_library_id,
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
            media_library_id=resolution.resolved.media_library_id,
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

    @classmethod
    def _destination_sample_failure_row(
        cls, index: int, category: str, message: str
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
            "message": cls._bounded_utf8(message, 384),
            "nextAction": cls._destination_sample_next_action(category),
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
            "invalid_path": (
                "correct the relative path or the existing directory, then rerun precheck"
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
