"""Accepted fields and normalization for managed configuration objects."""

from __future__ import annotations

import copy
import math
import posixpath
import re
from collections.abc import Mapping
from pathlib import PurePath
from typing import TYPE_CHECKING

from mediaflow.application.naming import (
    validate_naming_policy,
)
from mediaflow.domain.automation import AutomationTaskDefinition
from mediaflow.domain.classification import (
    CLASSIFICATION_RESULT_FIELDS,
    ClassificationError,
    ClassificationErrorCode,
    ClassificationPolicy,
    ClassificationRule,
    normalize_classification_path,
)
from mediaflow.domain.configuration_management import (
    ConfigurationObjectKind,
    ManagedStorageConfiguration,
    StorageConfigurationType,
    validate_storage_configuration,
)
from mediaflow.domain.input_validation import InputIssue, InputValidationError
from mediaflow.domain.library import ScanRule, ScanRuleKind
from mediaflow.domain.metadata import (
    METADATA_POLICY_CONFIGURATION_FIELDS,
    MediaQueryType,
    MediaType,
    MetadataPolicy,
    RetryPolicy,
)
from mediaflow.domain.naming import (
    MissingVariableStrategy,
    NamingError,
    NamingErrorCode,
    NamingMediaTypeMode,
    NamingPolicy,
)
from mediaflow.domain.notification import (
    WebhookDefinition,
    WebhookFieldError,
)
from mediaflow.domain.organizer import (
    OrganizeOperationType,
)
from mediaflow.infrastructure.strategy_user_configuration import (
    RECOGNITION_REFERENCE_SECTIONS,
    parse_organize_policy,
    validate_recognition_configuration,
)

if TYPE_CHECKING:
    pass


class ConfigurationObjectNormalization:
    """Apply the shared field contract without reading or writing a revision."""

    _SECTIONS = {
        ConfigurationObjectKind.STORAGE: "storages",
        ConfigurationObjectKind.RESOURCE_LIBRARY: "resourceLibraries",
        ConfigurationObjectKind.MEDIA_LIBRARY: "mediaLibraries",
        ConfigurationObjectKind.RECOGNITION_CONFIGURATION: "recognitionConfigurations",
        ConfigurationObjectKind.METADATA_POLICY: "metadataPolicies",
        ConfigurationObjectKind.NAMING_POLICY: "namingPolicies",
        ConfigurationObjectKind.CLASSIFICATION_POLICY: "classificationPolicies",
        ConfigurationObjectKind.ORGANIZE_POLICY: "organizePolicies",
        ConfigurationObjectKind.SCHEDULE: "automationTaskDefinitions",
        ConfigurationObjectKind.WEBHOOK_DEFINITION: "webhooks",
    }
    _RECOGNITION_FIELDS = frozenset(
        {"id", "name", "description", "enabled", "matches", *RECOGNITION_REFERENCE_SECTIONS}
    )
    _MAX_OBJECT_BYTES = 64 * 1024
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
    _RESOURCE_STABILITY_FIELDS = {
        "minimumAgeSeconds",
        "modifiedThresholdSeconds",
        "stableSizeDurationSeconds",
    }
    _RESOURCE_SCAN_RULE_FIELDS = {"kind", "pattern"}
    _MEDIA_FIELDS = {"id", "name", "storageId", "rootPath", "enabled"}
    _METADATA_POLICY_FIELDS = METADATA_POLICY_CONFIGURATION_FIELDS
    _NAMING_POLICY_FIELDS = {
        "id",
        "name",
        "description",
        "enabled",
        "mediaTypeMode",
        "useMovieDirectory",
        "directoryTemplate",
        "filenameTemplate",
        "seriesDirectoryTemplate",
        "seasonDirectoryTemplate",
        "episodeFilenameTemplate",
        "multiEpisodeFileTemplate",
        "missingVariableStrategy",
        "maxComponentLength",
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

    @classmethod
    def _normalize(
        cls, kind: ConfigurationObjectKind, value: Mapping[str, object]
    ) -> dict[str, object]:
        section = cls._section(kind)
        allowed = {
            ConfigurationObjectKind.STORAGE: cls._STORAGE_FIELDS,
            ConfigurationObjectKind.RESOURCE_LIBRARY: cls._RESOURCE_FIELDS,
            ConfigurationObjectKind.MEDIA_LIBRARY: cls._MEDIA_FIELDS,
            ConfigurationObjectKind.RECOGNITION_CONFIGURATION: cls._RECOGNITION_FIELDS,
            ConfigurationObjectKind.METADATA_POLICY: (cls._METADATA_POLICY_FIELDS - {"mediaType"}),
            ConfigurationObjectKind.NAMING_POLICY: cls._NAMING_POLICY_FIELDS,
            ConfigurationObjectKind.CLASSIFICATION_POLICY: cls._CLASSIFICATION_POLICY_FIELDS,
            ConfigurationObjectKind.ORGANIZE_POLICY: cls._ORGANIZE_POLICY_FIELDS,
            ConfigurationObjectKind.SCHEDULE: cls._AUTOMATION_TASK_DEFINITION_FIELDS,
            ConfigurationObjectKind.WEBHOOK_DEFINITION: cls._WEBHOOK_FIELDS,
        }[kind]
        unknown = set(value).difference(allowed)
        if unknown:
            raise InputValidationError(
                InputIssue.UNSUPPORTED_OBJECT_FIELD,
                f"{section} contains unsupported field {sorted(unknown)[0]!r}",
            )
        object_id = value.get("id")
        if not isinstance(object_id, str) or not object_id.strip() or len(object_id) > 64:
            raise ValueError(f"{section} id must be a bounded non-empty string")
        if any(character in object_id for character in "/\\\x00"):
            raise ValueError(f"{section} id contains an invalid character")
        if kind is ConfigurationObjectKind.RECOGNITION_CONFIGURATION:
            result = copy.deepcopy(dict(value))
            result.setdefault("matches", [])
            validate_recognition_configuration(result)
            return cls._bounded_object(section, result)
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
                if isinstance(error, WebhookFieldError):
                    raise WebhookFieldError(error.field, f"Webhook {message}") from error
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
            except InputValidationError:
                raise
            except ValueError as error:
                raise ValueError(f"OrganizePolicy {cls._bounded_utf8(str(error), 384)}") from error
            if policy.operation not in {
                OrganizeOperationType.MOVE,
                OrganizeOperationType.COPY,
                OrganizeOperationType.HARD_LINK,
                OrganizeOperationType.SOFT_LINK,
            }:
                raise InputValidationError(InputIssue.ORGANIZE_OPERATION)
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
            use_movie_directory = cls._bool(value, "useMovieDirectory", True, "NamingPolicy")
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
                use_movie_directory=use_movie_directory,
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
            if not use_movie_directory:
                result["useMovieDirectory"] = False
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
        if unknown := set(result).difference(CLASSIFICATION_RESULT_FIELDS):
            raise ClassificationError(
                ClassificationErrorCode.INVALID_RULE,
                f"ClassificationPolicy rules[{index}].result contains unsupported field "
                f"{sorted(unknown)[0]!r}",
            )

        grouped = cls._bool(
            result, "groupByCatalogPrefix", False, f"ClassificationPolicy rules[{index}].result"
        )
        try:
            relative_path, path_parts = normalize_classification_path(
                result.get("path"), allow_empty=grouped
            )
        except ClassificationError as error:
            raise ClassificationError(
                error.code, f"ClassificationPolicy rules[{index}].result.path: {error}"
            ) from error
        if len(path_parts) + int(grouped) > 32 or any(len(part) > 200 for part in path_parts):
            raise ClassificationError(
                ClassificationErrorCode.UNSAFE_PATH,
                f"ClassificationPolicy rules[{index}].result.path must be a bounded path",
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
                group_by_catalog_prefix=grouped,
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
            "path": list(path_parts),
        }
        if grouped:
            normalized_result["groupByCatalogPrefix"] = True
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
            raise InputValidationError(InputIssue.LOCAL_ROOT_PATH)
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
