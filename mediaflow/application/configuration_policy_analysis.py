"""Explicit recognition, metadata, naming, classification and organizing policy diagnostics."""

from __future__ import annotations

import copy
import json
import re
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import PurePath

from mediaflow.application.classification import (
    ClassificationPolicyRegistry,
    ClassificationPreviewService,
)
from mediaflow.application.configuration_diagnostics import _TransientEvidenceCollector
from mediaflow.application.configuration_values import (
    canonical_objects,
)
from mediaflow.application.media_parser import MediaParserService
from mediaflow.application.naming import (
    NamingPolicyRegistry,
    NamingPreviewService,
)
from mediaflow.application.policies import RecognitionTypePolicyResolver
from mediaflow.application.strategy_test import (
    StrategyConfigurationError,
    StrategyTestResult,
    strategy_runner_from_configuration,
)
from mediaflow.domain.classification import (
    ClassificationContext,
    ClassificationError,
    ClassificationPolicy,
)
from mediaflow.domain.configuration_management import (
    CONFIGURATION_STRATEGY_RESULT_LIMIT,
    ClassificationPreviewEvidence,
    ConfigurationClassificationPreviewStatus,
    ConfigurationNamingPreviewStatus,
    ConfigurationObjectKind,
    ConfigurationOrganizeAuthorityStatus,
    ConfigurationStrategyTestStatus,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    NamingPreviewEvidence,
    OrganizeAuthorityEvidence,
    RecognitionStrategyTestEvidence,
)
from mediaflow.domain.metadata import (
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
    NamingMediaTypeMode,
    NamingPolicy,
)
from mediaflow.domain.organizer import (
    ConflictStrategy,
    DirectoryCleanupMode,
    OrganizeOperationType,
    OrganizePolicy,
)
from mediaflow.domain.parser import FileContext, ParseResult
from mediaflow.domain.recognition import (
    PolicyReference,
    PolicyResolutionError,
    PolicyResolutionErrorCode,
    RecognitionStatus,
    RecognitionType,
    ResolvedRecognitionPolicy,
)
from mediaflow.infrastructure.metadata_provider_bootstrap import MetadataProviderBootstrapError
from mediaflow.infrastructure.runtime_configuration import (
    load_managed_runtime_configuration,
)
from mediaflow.infrastructure.strategy_user_configuration import (
    parse_classification_policy,
    parse_organize_policy,
    recognition_policy_bindings,
)


class ConfigurationPolicyAnalysisMixin:
    """Explicit recognition, metadata, naming, classification and organizing policy diagnostics."""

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

    _CLASSIFICATION_SAMPLE_FIELDS = {
        "path",
        "title",
        "originalTitle",
        "providerId",
        "mediaType",
        "recognitionType",
        "year",
        "genres",
        "countries",
        "languages",
        "keywords",
        "overview",
    }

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
                for value in canonical_objects(revision.document, "namingPolicies")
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
            use_movie_directory=bool(normalized.get("useMovieDirectory", True)),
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
                for value in canonical_objects(revision.document, "classificationPolicies")
            )
            result = ClassificationPreviewService(ClassificationPolicyRegistry(policies)).preview(
                context, policy_id
            )
            result_document = {
                "appliedPolicyId": result.policy_id,
                "recognitionType": result.recognition_type_id,
                "status": result.status.value,
                "matchedRuleId": result.matched_rule_id,
                "matchedRuleName": result.matched_rule_name,
                "relativePath": result.relative_path or None,
                "confidence": result.confidence,
                "matchEvidence": [self._bounded_utf8(value, 384) for value in result.evidence[:32]],
                "warnings": [self._bounded_utf8(value, 384) for value in result.warnings[:32]],
                "reason": (
                    "no enabled classification rule matched the sample"
                    if result.status.value == "unclassified"
                    else "highest-priority matching rule selected"
                ),
            }
            next_action = (
                "adjust the rule conditions or sample, then explicitly rerun classification preview"
                if result.status.value == "unclassified"
                else "review the matched rule and relative path"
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
            resolved, organize_policies = self._resolve_draft_recognition(
                revision.document, recognition_type
            )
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
                    "correct the recognition configuration and policy references in this Draft, "
                    "then explicitly rerun organize authority"
                ),
            )
        return self._save_evidence(evidence, "save_organize_authority", revision)

    def _resolve_draft_recognition(
        self, document: Mapping[str, object], recognition_type: str
    ) -> tuple[ResolvedRecognitionPolicy, dict[str, OrganizePolicy]]:
        configurations = [
            value
            for value in canonical_objects(document, "recognitionConfigurations")
            if value.get("id") == recognition_type
        ]
        if configurations and configurations[0].get("enabled", True) is False:
            raise PolicyResolutionError(
                PolicyResolutionErrorCode.RECOGNITION_TYPE_DISABLED,
                f"recognition configuration {recognition_type!r} is disabled",
            )
        organize_policies = {
            policy.policy_id: policy
            for policy in (
                self._organize_policy(value)
                for value in canonical_objects(document, "organizePolicies")
            )
        }
        try:
            type_policies = recognition_policy_bindings(configurations, organize_policies)
        except ValueError as error:
            raise PolicyResolutionError(
                PolicyResolutionErrorCode.INVALID_POLICY_REFERENCE, str(error)
            ) from error

        def references(section: str) -> dict[str, PolicyReference]:
            return {
                str(value["id"]): PolicyReference(
                    str(value["id"]), bool(value.get("enabled", True))
                )
                for value in canonical_objects(document, section)
            }

        resolver = RecognitionTypePolicyResolver(
            type_policies,
            metadata_policies=references("metadataPolicies"),
            naming_policies=references("namingPolicies"),
            classification_policies=references("classificationPolicies"),
            organize_policies={key: PolicyReference(key) for key in organize_policies},
        )
        return resolver.resolve(recognition_type), organize_policies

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
            cls._preview_text(sample.get("providerId"), "providerId", 128) or "synthetic",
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
            MetadataErrorCode.BILLING_REQUIRED: (
                "billing_required",
                "The Metadata Provider account has insufficient credit.",
                "add credit to the Provider account, then explicitly rerun the test",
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
