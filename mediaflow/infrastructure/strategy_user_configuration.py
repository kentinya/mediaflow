from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any

from mediaflow.application.strategy_test import StrategyTestConfiguration
from mediaflow.domain.classification import (
    CLASSIFICATION_RESULT_FIELDS,
    ClassificationPolicy,
    ClassificationRule,
    normalize_classification_path,
)
from mediaflow.domain.configuration_integrity import MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION
from mediaflow.domain.duplicates import HashMode, HashPolicy
from mediaflow.domain.input_validation import InputIssue, InputValidationError
from mediaflow.domain.metadata import (
    METADATA_POLICY_CONFIGURATION_FIELDS,
    CachePolicy,
    MediaQueryType,
    MediaType,
    MetadataPolicy,
    RetryPolicy,
)
from mediaflow.domain.naming import (
    MissingVariableStrategy,
    NamingMediaTypeMode,
    NamingPolicy,
)
from mediaflow.domain.organizer import (
    AttachmentPolicy,
    ConflictStrategy,
    DirectoryCleanupMode,
    DirectoryCleanupPolicy,
    OrganizeOperationType,
    OrganizePolicy,
    RollbackPolicy,
)
from mediaflow.domain.recognition import (
    NUMERIC_FIELDS,
    AtomicCondition,
    ConditionField,
    ConditionOperator,
    LogicalCondition,
    LogicalOperator,
    RecognitionCondition,
    RecognitionConditionValueError,
    RecognitionRule,
    RecognitionType,
    RecognitionTypePolicy,
    validate_recognition_score,
)


@dataclass(frozen=True)
class ResourceLibraryBinding:
    library_id: str
    root_path: str | None = None

    def __post_init__(self) -> None:
        if not self.library_id.strip():
            raise ValueError("resource library ID is required")
        if self.root_path is not None and not self.root_path.strip():
            raise ValueError("ResourceLibrary displayRootPath must be non-empty when configured")


@dataclass(frozen=True)
class LoadedStrategyConfiguration:
    strategy: StrategyTestConfiguration
    resource_libraries: tuple[ResourceLibraryBinding, ...]


def load_strategy_configuration(
    document: Any,
    *,
    base: StrategyTestConfiguration | None = None,
    require_complete: bool = False,
) -> LoadedStrategyConfiguration:
    """Convert user JSON data into the same immutable models used by production services."""
    if not isinstance(document, Mapping):
        raise ValueError("strategy configuration must be a JSON object")
    if document.get("version") != MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION:
        raise ValueError("unsupported strategy configuration version")
    if {"recognitionTypes", "recognitionRules", "recognitionTypePolicies"} & document.keys():
        raise ValueError("use recognitionConfigurations for recognition configuration")
    if base is None and not require_complete:
        raise ValueError("strategy configuration requires an explicit base or a complete document")
    configurations = _objects(document, "recognitionConfigurations")
    types = tuple(_recognition_type(item) for item in configurations)
    _unique(types, lambda item: item.type_id, "recognitionConfigurations")
    rules = []
    for configuration, recognition_type in zip(configurations, types, strict=True):
        matches = _recognition_matches(configuration, recognition_type)
        if recognition_type.enabled:
            rules.extend(matches)
    organize_policies = _organize_policies(document, base, require_complete)
    type_policies = recognition_policy_bindings(
        configurations, {policy.policy_id: policy for policy in organize_policies}, types=types
    )
    libraries = tuple(
        ResourceLibraryBinding(_string(item, "id"), _resource_display_root(item))
        for item in _objects(document, "resourceLibraries")
    )
    if len({item.library_id for item in libraries}) != len(libraries):
        raise ValueError("resourceLibraries IDs must be unique")
    metadata_policies = _metadata_policies(document, base, require_complete)
    naming_policies = _naming_policies(document, base, require_complete)
    classification_policies = _classification_policies(document, base, require_complete)
    return LoadedStrategyConfiguration(
        StrategyTestConfiguration(
            types,
            tuple(rules),
            type_policies,
            metadata_policies,
            naming_policies,
            classification_policies,
            organize_policies,
        ),
        libraries,
    )


def _resource_display_root(item: Mapping[str, Any]) -> str | None:
    value = item.get("displayRootPath", item.get("rootPath"))
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError("ResourceLibrary displayRootPath must be a non-empty string")
    return value


def _naming_policies(document, base, required):
    values = _objects(document, "namingPolicies", required=False)
    if not values:
        if required:
            return ()
        assert base is not None
        return base.naming_policies
    policies = tuple(
        NamingPolicy(
            _string(item, "id"),
            str(item.get("name") or item["id"]),
            item.get("directoryTemplate", item.get("movieDirectoryTemplate", "{title} ({year})")),
            item.get("filenameTemplate", item.get("movieFileTemplate", "{title} ({year}).{ext}")),
            item.get(
                "seriesDirectoryTemplate", item.get("tvSeriesDirectoryTemplate", "{title} ({year})")
            ),
            item.get(
                "seasonDirectoryTemplate",
                item.get("tvSeasonDirectoryTemplate", "Season {season:02}"),
            ),
            item.get(
                "episodeFilenameTemplate",
                item.get(
                    "tvEpisodeFileTemplate",
                    "{title} - S{season:02}E{episode:02} - {episode_title}.{ext}",
                ),
            ),
            item.get("multiEpisodeFileTemplate", "{title} - S{season:02}{episodes}.{ext}"),
            str(item.get("description", "")),
            _boolean(item, "enabled", True),
            NamingMediaTypeMode(str(item.get("mediaTypeMode", "auto"))),
            MissingVariableStrategy(str(item.get("missingVariableStrategy", "omit_token"))),
            max_component_length=_integer(item, "maxComponentLength", 200),
            use_movie_directory=_boolean(item, "useMovieDirectory", True),
        )
        for item in values
    )
    _unique(policies, lambda item: item.policy_id, "namingPolicies")
    return policies


def _classification_policies(document, base, required):
    values = _objects(document, "classificationPolicies", required=False)
    if not values:
        if required:
            return ()
        assert base is not None
        return base.classification_policies
    policies = tuple(parse_classification_policy(item) for item in values)
    _unique(policies, lambda item: item.policy_id, "classificationPolicies")
    return policies


def parse_classification_policy(item: Mapping[str, Any]) -> ClassificationPolicy:
    return ClassificationPolicy(
        _string(item, "id"),
        str(item.get("name") or item["id"]),
        tuple(_classification_rule(rule) for rule in _objects(item, "rules")),
        str(item.get("description", "")),
        _boolean(item, "enabled", True),
        _integer(item, "priority", 0),
    )


def _classification_rule(value: Mapping[str, Any]) -> ClassificationRule:
    conditions = _object(value, "conditions")
    result = _object(value, "result")
    allowed_conditions = {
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
    unknown_conditions = set(conditions) - allowed_conditions
    if unknown_conditions:
        raise ValueError(f"unsupported classification conditions: {sorted(unknown_conditions)}")
    supported_fields = {
        "id",
        "name",
        "priority",
        "enabled",
        "conditions",
        "result",
        "confidence",
        "description",
    }
    if (
        set(value) - supported_fields
        or "path" not in result
        or result.keys() - CLASSIFICATION_RESULT_FIELDS
    ):
        raise ValueError("classification rule must use conditions and result.path")
    grouped = _boolean(result, "groupByCatalogPrefix", False)
    relative_path, _ = normalize_classification_path(result["path"], allow_empty=grouped)
    media_types = conditions.get("mediaType", conditions.get("mediaTypes", []))
    if isinstance(media_types, str):
        media_types = [media_types]
    normalized_conditions = dict(conditions)
    normalized_conditions["mediaTypes"] = media_types
    canonical_year = conditions.get("canonicalYear")
    if canonical_year is not None:
        if isinstance(canonical_year, bool) or not isinstance(canonical_year, int):
            raise ValueError("classification canonicalYear must be an integer")
        normalized_conditions["yearMin"] = canonical_year
        normalized_conditions["yearMax"] = canonical_year
    return ClassificationRule(
        _string(value, "id"),
        str(value.get("name") or value["id"]),
        relative_path,
        priority=_integer(value, "priority", 0),
        enabled=_boolean(value, "enabled", True),
        media_types=tuple(
            MediaType(item) for item in _string_list(normalized_conditions, "mediaTypes")
        ),
        genres=_string_list(conditions, "genres"),
        countries=_string_list(conditions, "countries"),
        languages=_string_list(conditions, "languages"),
        year_min=_optional_integer(normalized_conditions, "yearMin"),
        year_max=_optional_integer(normalized_conditions, "yearMax"),
        keywords=_string_list(conditions, "keywords"),
        confidence=_number(value, "confidence", 100),
        description=str(value.get("description", "")),
        group_by_catalog_prefix=grouped,
    )


def _metadata_policies(document, base, required):
    overrides = _objects(document, "metadataPolicies", required=False)
    if not overrides:
        if required:
            return ()
        assert base is not None
        return base.metadata_policies
    policies = {} if required else {policy.policy_id: policy for policy in base.metadata_policies}  # type: ignore[union-attr]
    for value in overrides:
        if unknown := set(value).difference(METADATA_POLICY_CONFIGURATION_FIELDS):
            raise ValueError(f"metadataPolicies contains unsupported field {sorted(unknown)[0]!r}")
        policy_id = _string(value, "id")
        name = value.get("name", policy_id)
        if not isinstance(name, str) or not name.strip() or len(name) > 120:
            raise ValueError("metadataPolicies name must be bounded non-empty text")
        if not required and policy_id in policies:
            current = policies[policy_id]
            query_type = value.get("mediaQueryType")
            policies[policy_id] = replace(
                current,
                name=name,
                provider_id=str(value.get("providerId", current.provider_id)),
                # mediaType is legacy read-only data; an override never changes it
                # and never feeds query/identity decisions.
                media_query_type=MediaQueryType(query_type)
                if query_type is not None
                else current.media_query_type,
                language=_optional_string(value, "language", current.language),
                region=_optional_string(value, "region", current.region),
                automatic_threshold=_number(
                    value, "automaticThreshold", current.automatic_threshold
                ),
                confirmation_threshold=_number(
                    value, "confirmationThreshold", current.confirmation_threshold
                ),
                minimum_score_gap=_number(value, "minimumScoreGap", current.minimum_score_gap),
                max_provider_requests=_integer(
                    value, "maxProviderRequests", current.max_provider_requests
                ),
                max_candidate_enrichments=_integer(
                    value, "maxCandidateEnrichments", current.max_candidate_enrichments
                ),
            )
            continue
        query_type = value.get("mediaQueryType")
        legacy_media_type = None
        raw_media_type = value.get("mediaType")
        if raw_media_type is not None:
            try:
                # Retain the legacy value only so an already-stored manual intent's
                # option projection still compares equal.  It is not validated and
                # is never used to restrict lookup or identities.
                legacy_media_type = MediaType(raw_media_type)
            except (TypeError, ValueError):
                legacy_media_type = None
        policies[policy_id] = MetadataPolicy(
            policy_id,
            _string(value, "providerId"),
            legacy_media_type,
            _optional_string(value, "language", None),
            _optional_string(value, "region", None),
            name,
            MediaQueryType(query_type) if query_type is not None else None,
            _number(value, "automaticThreshold", 90),
            _number(value, "confirmationThreshold", 70),
            _number(value, "minimumScoreGap", 5),
            _number(value, "timeout", 10),
            RetryPolicy(_integer(value, "retryCount", 2)),
            CachePolicy(),
            _integer(value, "maxCandidates", 20),
            _integer(value, "maxSearchPages", 2),
            _integer(value, "maxProviderRequests", 6),
            _integer(value, "maxCandidateEnrichments", 2),
            _boolean(value, "enabled", True),
        )
    if required and len(policies) != len(overrides):
        raise ValueError("metadataPolicies IDs must be unique")
    return tuple(policies.values())


def _organize_policies(document, base, required):
    values = _objects(document, "organizePolicies", required=False)
    if not values:
        if required:
            return ()
        assert base is not None
        inherited = getattr(base, "organize_policies", ())
        if inherited:
            return inherited
        return tuple(policy.organize_policy for policy in base.recognition_type_policies)
    policies = tuple(parse_organize_policy(item) for item in values)
    _unique(policies, lambda item: item.policy_id, "organizePolicies")
    return policies


def parse_organize_policy(item: Mapping[str, Any]) -> OrganizePolicy:
    """Parse one organize policy object exactly the way runtime loading does.

    Managed configuration editing reuses this entry point so a managed edit can never
    accept, reject, or normalize an organize policy differently from the configuration
    the runtime snapshot is built from.
    """

    legacy_overwrite = _boolean(item, "overwrite", False)
    raw_strategy = item.get("conflictStrategy")
    if raw_strategy is None:
        strategy = ConflictStrategy.OVERWRITE if legacy_overwrite else ConflictStrategy.MANUAL
    else:
        try:
            strategy = ConflictStrategy(str(raw_strategy).casefold())
        except ValueError as error:
            raise InputValidationError(InputIssue.ORGANIZE_CONFLICT_STRATEGY) from error
        if legacy_overwrite and strategy is not ConflictStrategy.OVERWRITE:
            raise ValueError("overwrite=true conflicts with the configured conflictStrategy")
    return OrganizePolicy(
        _string(item, "id"),
        _organize_operation(_string(item, "operation")),
        strategy,
        _attachment_policy(item.get("attachments")),
        _hash_policy(item.get("duplicateDetection")),
        _rollback_policy(item.get("rollback")),
        _directory_cleanup_policy(item.get("sourceDirectoryCleanup")),
    )


def _attachment_policy(value: Any) -> AttachmentPolicy:
    if value is None:
        return AttachmentPolicy()
    if not isinstance(value, Mapping):
        raise InputValidationError(InputIssue.ORGANIZE_ATTACHMENTS)
    allowed = {"enabled", "subtitles", "nfo", "artwork", "trailers", "otherSameStem"}
    unknown = set(value) - allowed
    if unknown:
        raise InputValidationError(
            InputIssue.ORGANIZE_ATTACHMENT_FIELD,
            f"unknown attachment policy field: {sorted(unknown)[0]}",
        )
    for key in value:
        if not isinstance(value[key], bool):
            raise InputValidationError(
                InputIssue.ORGANIZE_ATTACHMENT_BOOLEAN, f"attachment policy {key} must be boolean"
            )
    return AttachmentPolicy(
        enabled=value.get("enabled", False),
        subtitles=value.get("subtitles", True),
        nfo=value.get("nfo", True),
        artwork=value.get("artwork", True),
        trailers=value.get("trailers", True),
        other_same_stem=value.get("otherSameStem", False),
    )


def _hash_policy(value: Any) -> HashPolicy:
    if value is None:
        return HashPolicy()
    if not isinstance(value, Mapping):
        raise InputValidationError(InputIssue.ORGANIZE_HASH_OBJECT)
    allowed = {"mode", "fastSampleBytes", "fullMaxFileSize", "chunkSize"}
    unknown = set(value) - allowed
    if unknown:
        raise InputValidationError(
            InputIssue.ORGANIZE_HASH_FIELD,
            f"unknown duplicateDetection field: {sorted(unknown)[0]}",
        )
    raw_mode = value.get("mode", "none")
    if not isinstance(raw_mode, str):
        raise InputValidationError(InputIssue.ORGANIZE_HASH_MODE)
    try:
        mode = HashMode(raw_mode.casefold())
    except ValueError as error:
        raise InputValidationError(InputIssue.ORGANIZE_HASH_MODE) from error
    return HashPolicy(
        mode,
        _integer(value, "fastSampleBytes", 1_048_576),
        _integer(value, "fullMaxFileSize", 1_099_511_627_776),
        _integer(value, "chunkSize", 1_048_576),
    )


def _rollback_policy(value: Any) -> RollbackPolicy:
    if value is None:
        return RollbackPolicy()
    if not isinstance(value, Mapping):
        raise InputValidationError(InputIssue.ORGANIZE_ROLLBACK_OBJECT)
    allowed = {"enabled", "cleanupCreatedDirectories"}
    unknown = set(value) - allowed
    if unknown:
        raise InputValidationError(
            InputIssue.ORGANIZE_ROLLBACK_FIELD,
            f"unknown rollback policy field: {sorted(unknown)[0]}",
        )
    return RollbackPolicy(
        _boolean(value, "enabled", False),
        _boolean(value, "cleanupCreatedDirectories", True),
    )


def _directory_cleanup_policy(value: Any) -> DirectoryCleanupPolicy:
    if value is None:
        return DirectoryCleanupPolicy()
    if not isinstance(value, Mapping):
        raise InputValidationError(InputIssue.ORGANIZE_CLEANUP_OBJECT)
    allowed = {"mode", "maxParentDirectories", "ignorePatterns", "maxEntries"}
    if unknown := set(value) - allowed:
        raise InputValidationError(
            InputIssue.ORGANIZE_CLEANUP_FIELD,
            f"unknown sourceDirectoryCleanup field: {sorted(unknown)[0]}",
        )
    raw_mode = value.get("mode", "none")
    if not isinstance(raw_mode, str):
        raise InputValidationError(InputIssue.ORGANIZE_CLEANUP_MODE)
    try:
        mode = DirectoryCleanupMode(raw_mode.casefold())
    except ValueError as error:
        raise InputValidationError(InputIssue.ORGANIZE_CLEANUP_MODE) from error
    patterns = value.get("ignorePatterns", [])
    if not isinstance(patterns, list) or not all(isinstance(item, str) for item in patterns):
        raise InputValidationError(InputIssue.ORGANIZE_CLEANUP_PATTERNS)
    return DirectoryCleanupPolicy(
        mode,
        _integer(value, "maxParentDirectories", 1),
        tuple(patterns),
        _integer(value, "maxEntries", 100),
    )


RECOGNITION_REFERENCE_SECTIONS = {
    "metadataPolicy": "metadataPolicies",
    "namingPolicy": "namingPolicies",
    "classificationPolicy": "classificationPolicies",
    "organizePolicy": "organizePolicies",
    "mediaLibraryId": "mediaLibraries",
}
_RECOGNITION_NAME_LIMIT = 512
_RECOGNITION_DESCRIPTION_LIMIT = 1024


class RecognitionFieldError(ValueError):
    def __init__(
        self,
        message: str,
        *,
        field: str,
        reason: str,
        condition_group: int | None = None,
        max_length: int | None = None,
    ) -> None:
        super().__init__(message)
        self.issue: dict[str, str | int] = {"field": field, "reason": reason}
        if condition_group is not None:
            self.issue["conditionGroup"] = condition_group
        if max_length is not None:
            self.issue["maxLength"] = max_length


def _recognition_id(value: Mapping[str, Any], field: str) -> str:
    identifier = _string(value, field)
    if len(identifier) > 64 or any(char in identifier for char in ("/", "\\", "\x00")):
        raise ValueError(f"recognition configuration {field} must be a valid ID")
    return identifier


def _recognition_type(value: Mapping[str, Any]) -> RecognitionType:
    supported = {"id", "name", "description", "enabled", "matches", *RECOGNITION_REFERENCE_SECTIONS}
    name = _string(value, "name")
    description = value.get("description", "")
    if set(value) - supported:
        raise ValueError(
            f"unsupported recognition configuration fields: {sorted(set(value) - supported)}"
        )
    if not isinstance(description, str):
        raise ValueError("recognition configuration description must be a string")
    for field, text, limit in (
        ("name", name, _RECOGNITION_NAME_LIMIT),
        ("description", description, _RECOGNITION_DESCRIPTION_LIMIT),
    ):
        if len(text) > limit:
            raise RecognitionFieldError(
                f"recognition configuration {field} exceeds {limit} characters",
                field=field,
                reason="too_long",
                max_length=limit,
            )
    return RecognitionType(
        _recognition_id(value, "id"), name, description, _boolean(value, "enabled", True)
    )


def validate_recognition_configuration(value: Mapping[str, Any]) -> None:
    _recognition_matches(value, _recognition_type(value))


class _EmptyRecognitionCondition(ValueError):
    def __init__(self, depth: int) -> None:
        super().__init__("recognition condition requires children")
        self.reason = "empty_group" if depth == 0 else "empty_subgroup"


def _recognition_matches(
    value: Mapping[str, Any], recognition_type: RecognitionType
) -> tuple[RecognitionRule, ...]:
    groups = _objects(value, "matches")
    _unique(groups, lambda group: _recognition_id(group, "id"), "recognition match")
    return tuple(_match_rule(group, recognition_type, order) for order, group in enumerate(groups))


def _match_rule(
    value: Mapping[str, Any], recognition_type: RecognitionType, order: int
) -> RecognitionRule:
    supported = {"id", "condition", "enabled", "priority", "score", "stopOnMatch"}
    if set(value) - supported:
        raise ValueError(f"unsupported recognition match fields: {sorted(set(value) - supported)}")
    group_id = _recognition_id(value, "id")
    try:
        condition = parse_recognition_condition(value.get("condition"))
    except (RecognitionConditionValueError, _EmptyRecognitionCondition) as error:
        raise RecognitionFieldError(
            f"recognition group {order + 1}: {error}",
            field=error.field.value
            if isinstance(error, RecognitionConditionValueError)
            else "condition",
            reason=error.reason,
            condition_group=order + 1,
        ) from error
    try:
        priority = _integer(value, "priority", 0)
    except ValueError as error:
        raise RecognitionFieldError(
            f"recognition group {order + 1}: {error}",
            field="priority",
            reason="not_integer",
            condition_group=order + 1,
        ) from error
    score = value.get("score", 1)
    try:
        validate_recognition_score(score)
    except ValueError as error:
        raise RecognitionFieldError(
            f"recognition group {order + 1}: {error}",
            field="score",
            reason="not_non_negative_number",
            condition_group=order + 1,
        ) from error
    return RecognitionRule(
        group_id,
        group_id,
        condition,
        recognition_type.type_id,
        _boolean(value, "enabled", True),
        priority,
        float(score),
        _boolean(value, "stopOnMatch", False),
        match_order=order,
    )


def parse_recognition_condition(value: object, *, depth: int = 0) -> RecognitionCondition:
    if not isinstance(value, Mapping):
        raise ValueError("recognition match condition must be an object")
    if depth > 16:
        raise ValueError("recognition match condition is too deeply nested")
    if "field" in value:
        if set(value) - {"field", "operator", "value", "caseSensitive"}:
            raise ValueError("recognition match condition has unsupported atomic fields")
        field = ConditionField(_string(value, "field"))
        operator = ConditionOperator(_string(value, "operator"))
        operand = value.get("value")
        values = operand if isinstance(operand, list) else [operand]
        if not values or operand is None:
            raise RecognitionConditionValueError(
                field, "missing_value", "recognition condition requires a matching value"
            )
        if field in NUMERIC_FIELDS:
            if not values or any(
                isinstance(item, bool) or not isinstance(item, (int, float)) for item in values
            ):
                raise ValueError(f"recognition condition {field.value} requires numeric values")
        elif not values or any(not isinstance(item, str) or len(item) > 65536 for item in values):
            raise ValueError(f"recognition condition {field.value} requires string values")
        if isinstance(operand, list) and operator not in {
            ConditionOperator.IN,
            ConditionOperator.NOT_IN,
            ConditionOperator.BETWEEN,
            ConditionOperator.CONTAINS_ANY,
            ConditionOperator.CONTAINS_ALL,
        }:
            raise ValueError(f"recognition condition {operator.value} requires one value")
        return AtomicCondition(field, operator, operand, _boolean(value, "caseSensitive", False))
    if set(value) - {"operator", "children"}:
        raise ValueError("recognition match condition has unsupported logical fields")
    operator = LogicalOperator(_string(value, "operator"))
    children = _objects(value, "children", required=False)
    if operator is not LogicalOperator.ALWAYS and not children:
        raise _EmptyRecognitionCondition(depth)
    return LogicalCondition(
        operator,
        tuple(parse_recognition_condition(child, depth=depth + 1) for child in children),
    )


def recognition_policy_bindings(
    configurations: list[Mapping[str, Any]],
    organize_policies: Mapping[str, OrganizePolicy],
    *,
    types: tuple[RecognitionType, ...] | None = None,
) -> tuple[RecognitionTypePolicy, ...]:
    bindings = []
    if types is None:
        types = tuple(_recognition_type(value) for value in configurations)
    for value, recognition in zip(configurations, types, strict=True):
        if not recognition.enabled:
            continue
        references = {}
        for field in RECOGNITION_REFERENCE_SECTIONS:
            reference = _optional_string(value, field, None)
            if reference is None:
                raise ValueError(
                    f"recognitionConfigurations[{recognition.type_id}].{field} is required"
                )
            references[field] = reference
        organize_id = references["organizePolicy"]
        if organize_id not in organize_policies:
            raise ValueError(
                f"recognitionConfigurations[{recognition.type_id}].organizePolicy "
                f"references unknown OrganizePolicy {organize_id!r}"
            )
        bindings.append(
            RecognitionTypePolicy(
                recognition.type_id,
                recognition,
                references["metadataPolicy"],
                references["namingPolicy"],
                references["classificationPolicy"],
                organize_policies[organize_id],
                recognition.name,
                media_library_id=references["mediaLibraryId"],
            )
        )
    return tuple(bindings)


def _objects(
    document: Mapping[str, Any], key: str, *, required: bool = True
) -> list[Mapping[str, Any]]:
    values = document.get(key)
    if values is None and not required:
        return []
    if not isinstance(values, list) or not all(isinstance(item, Mapping) for item in values):
        raise ValueError(f"strategy configuration {key!r} must be an array of objects")
    return values


def _object(document: Mapping[str, Any], key: str) -> Mapping[str, Any]:
    value = document.get(key)
    if not isinstance(value, Mapping):
        raise ValueError(f"strategy configuration {key!r} must be an object")
    return value


def _string(document: Mapping[str, Any], key: str) -> str:
    value = document.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"strategy configuration {key!r} must be a non-empty string")
    return value


def _optional_string(document: Mapping[str, Any], key: str, default: str | None) -> str | None:
    value = document.get(key, default)
    if value is not None and (not isinstance(value, str) or not value.strip()):
        raise ValueError(f"strategy configuration {key!r} must be a string or null")
    return value


def _boolean(document: Mapping[str, Any], key: str, default: bool) -> bool:
    value = document.get(key, default)
    if not isinstance(value, bool):
        raise ValueError(f"strategy configuration {key!r} must be a boolean")
    return value


def _integer(document: Mapping[str, Any], key: str, default: int) -> int:
    value = document.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"strategy configuration {key!r} must be an integer")
    return value


def _number(document: Mapping[str, Any], key: str, default: float) -> float:
    value = document.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ValueError(f"strategy configuration {key!r} must be a number")
    return float(value)


def _string_list(document: Mapping[str, Any], key: str) -> tuple[str, ...]:
    value = document.get(key, [])
    if not isinstance(value, list) or not all(
        isinstance(item, str) and item.strip() for item in value
    ):
        raise ValueError(f"strategy configuration {key!r} must be an array of strings")
    return tuple(value)


def _optional_integer(document: Mapping[str, Any], key: str) -> int | None:
    value = document.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"strategy configuration {key!r} must be an integer or null")
    return value


def _organize_operation(value: str) -> OrganizeOperationType:
    aliases = {
        "MOVE": "move",
        "COPY": "copy",
        "HARDLINK": "hard_link",
        "HARD_LINK": "hard_link",
        "SYMLINK": "soft_link",
        "SOFTLINK": "soft_link",
        "SOFT_LINK": "soft_link",
    }
    try:
        return OrganizeOperationType(aliases.get(value.upper(), value.lower()))
    except ValueError as error:
        raise InputValidationError(
            InputIssue.ORGANIZE_UNSUPPORTED_OPERATION, f"unsupported organize operation {value!r}"
        ) from error


def _unique(values, key, label):
    ids = [key(item) for item in values]
    if len(set(ids)) != len(ids):
        raise ValueError(f"{label} IDs must be unique")


def _slug(value: str) -> str:
    return value.strip().casefold().replace(" ", "-")
