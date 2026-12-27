from __future__ import annotations

import copy
import json
import math
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from datetime import datetime
from enum import StrEnum
from typing import Any, Protocol
from urllib.parse import urlparse

from mediaflow.domain.input_validation import InputIssue, InputValidationError
from mediaflow.domain.security import ApiRole


class ConfigurationObjectKind(StrEnum):
    STORAGE = "storage"
    RESOURCE_LIBRARY = "resource_library"
    MEDIA_LIBRARY = "media_library"
    METADATA_PROVIDER = "metadata_provider"
    RECOGNITION_CONFIGURATION = "recognition_configuration"
    METADATA_POLICY = "metadata_policy"
    NAMING_POLICY = "naming_policy"
    CLASSIFICATION_POLICY = "classification_policy"
    ORGANIZE_POLICY = "organize_policy"
    SCHEDULE = "schedule"
    # Managed Automation Task Definitions are persisted as a distinct
    # configuration section, while retaining the historical ``schedule`` kind
    # for audit/reference compatibility.  The alias is intentionally not a new
    # enum value so older consumers iterating this enum remain compatible.
    AUTOMATION_TASK_DEFINITION = "schedule"
    SYSTEM_SETTINGS = "system_settings"
    WEBHOOK_DEFINITION = "webhook_definition"


CONFIGURATION_REFERENCE_EVIDENCE_LIMIT = 32
CONFIGURATION_SETUP_CHECK_PATH_LIMIT = 4096
CONFIGURATION_STRATEGY_RESULT_LIMIT = 32 * 1024

#: The stable name of the deployment-internal key that authenticates live
#: Storage browser continuation cursors.  It is generated create-if-absent in
#: the managed configuration store so a cursor issued by one CLI/API process
#: can be verified by a later one.  It is internal metadata: never business
#: configuration, never part of an Active revision document, never portable and
#: never projected to operators.
STORAGE_BROWSER_CURSOR_KEY_NAME = "storage_browser_cursor"

#: The deployment-internal record of database locators this store has legally
#: occupied.  A normal fresh deployment has no such record and its published
#: documents must match the bootstrap exactly.  A formal, explicit offline
#: restore appends its new destination here after copying the verified source,
#: so published snapshots and Task pins keep their original bytes, ID and digest
#: while the runtime still opens the database the deployment now uses.  The last
#: entry is the current locator and must equal the bootstrap path; earlier
#: entries exist only to read already published snapshots and pins.
DEPLOYMENT_LOCATION_KEY_NAME = "deployment_database_locations"

#: Deployment-owned startup authority inside a managed configuration document:
#: the durable database locator and the API principal/role/token identity live
#: with the deployment bootstrap file and environment.  They are never managed
#: configuration, never portable, and never accepted from an imported or
#: advanced-edited document that omits them.
DEPLOYMENT_AUTHORITY_SECTIONS: frozenset[str] = frozenset({"persistence"})
DEPLOYMENT_AUTHORITY_API_FIELDS: frozenset[str] = frozenset({"principals"})

_DEPLOYMENT_ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_DEPLOYMENT_PRINCIPAL_LIMIT = 64
_DEPLOYMENT_FORBIDDEN_PRINCIPAL_FIELDS = frozenset({"token", "secret", "password", "authorization"})
_DEPLOYMENT_AUTHORITY_CONFLICT = (
    "managed configuration cannot change deployment API principal/role authority; "
    "the configured api.principals belong to the deployment bootstrap and environment, "
    "so edit managed settings instead of the deployment identity"
)
_DEPLOYMENT_AUTHORITY_UNREADABLE = (
    "deployment bootstrap API identity is invalid, so a managed document cannot be checked "
    "against this deployment's own api.principals authority"
)


def _deployment_principal(value: object, *, index: int) -> tuple[str, str, tuple[str, ...], bool]:
    """Validate one supplied API principal into a comparison identity."""

    if not isinstance(value, dict):
        raise ValueError(f"API principal {index} must be an object")
    principal_id = value.get("id")
    if not isinstance(principal_id, str) or not principal_id.strip():
        raise ValueError(f"API principal {index} id must be a non-empty string")
    token_env = value.get("tokenEnv")
    if not isinstance(token_env, str) or _DEPLOYMENT_ENV_NAME.fullmatch(token_env) is None:
        raise ValueError(
            f"API principal {index} tokenEnv must be a valid environment variable name"
        )
    forbidden = _DEPLOYMENT_FORBIDDEN_PRINCIPAL_FIELDS.intersection(value)
    if forbidden:
        raise InputValidationError(
            InputIssue.FORBIDDEN_PRINCIPAL_SECRET,
            f"API principal field {sorted(forbidden)[0]!r} is forbidden",
        )
    roles = value.get("roles")
    if not isinstance(roles, list) or not roles:
        raise ValueError(f"API principal {index} roles must be a non-empty array")
    normalized_roles = []
    for item in roles:
        try:
            normalized_roles.append(ApiRole(item).value)
        except (TypeError, ValueError) as error:
            raise ValueError(f"API principal {index} contains an unknown role") from error
    if len(set(normalized_roles)) != len(normalized_roles):
        raise ValueError(f"API principal {index} roles must be unique")
    enabled = value.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ValueError(f"API principal {index} enabled must be boolean")
    return (principal_id, token_env, tuple(sorted(normalized_roles)), enabled)


def portable_managed_configuration_document(document: object) -> dict[str, object]:
    """One shared bounded projection of a managed configuration document.

    The selected revision's identity (revision ID, version, digest, status)
    stays with the response envelope that carries this document, and every
    supported managed family is preserved exactly as stored.  Deployment
    startup authority — the database locator and the API principal/token
    identity — is excluded; permitted deployment status remains a separate,
    secret-free surface rather than part of the managed document.  ``api``
    keeps managed System Settings such as notification and retention values.
    """

    if not isinstance(document, dict):
        raise ValueError("managed configuration document must be an object")
    projected: dict[str, object] = {}
    for key, value in document.items():
        if key in DEPLOYMENT_AUTHORITY_SECTIONS:
            continue
        if key == "api" and isinstance(value, dict):
            managed_api = {
                field: copy.deepcopy(item)
                for field, item in value.items()
                if field not in DEPLOYMENT_AUTHORITY_API_FIELDS
            }
            if managed_api:
                projected["api"] = managed_api
            continue
        projected[key] = copy.deepcopy(value)
    return projected


def _deployment_authority_identity(
    api: object,
    *,
    label: str = "configuration",
) -> tuple[object, ...] | None:
    """Validate and normalize the deployment API identity of one document.

    Returns ``None`` only when the document genuinely omits deployment API
    identity, so a caller can distinguish "omitted" from "malformed".  A
    malformed identity raises instead of being normalized into a different,
    apparently valid authority.
    """

    if not isinstance(api, dict):
        raise ValueError(f"{label} 'api' must be an object")
    if "tokenEnv" in api:
        raise InputValidationError(
            InputIssue.RETIRED_TOKEN_ENV,
            "API tokenEnv is retired; declare api.principals with explicit roles instead",
        )
    if "principals" not in api:
        return None
    if not isinstance(api["principals"], list):
        raise ValueError("API principals must be an array of objects")
    principals = tuple(
        sorted(
            _deployment_principal(item, index=index) for index, item in enumerate(api["principals"])
        )
    )
    if len(principals) > _DEPLOYMENT_PRINCIPAL_LIMIT:
        raise ValueError(f"API supports at most {_DEPLOYMENT_PRINCIPAL_LIMIT} principals")
    if len({item[0] for item in principals}) != len(principals):
        raise ValueError("API principal IDs must be unique")
    if len({item[1] for item in principals}) != len(principals):
        raise ValueError("API principal tokenEnv names must be unique")
    return ("principals", principals)


def _deployment_authority_matches(supplied: tuple, receiving: tuple) -> bool:
    """Whether a supplied identity is exactly this deployment's own authority.

    The supplied principal IDs, roles, environment references and enabled state
    must match the receiving authority exactly; changing any of them is an
    authority rewrite.  There is no single-token spelling anymore.
    """

    return supplied == receiving


def bind_deployment_authority(
    document: object,
    *,
    database_path: str | None = None,
    bootstrap_document: object = None,
) -> dict[str, object]:
    """One fail-closed deployment-authority boundary for a submitted document.

    Portable exports and the displayed JSON omit the database locator and the
    API principal/role/token identity, so a managed edit or import of such a
    document must bind those fields back to *this* deployment's own authority
    before the document is persisted.

    Three outcomes are deliberate:

    * **Genuinely omitted** authority is filled from the receiving bootstrap
      (locator and API identity), which is what makes a supported projected
      JSON round trip work.
    * **Supplied authority that matches** the receiving bootstrap identity is
      accepted unchanged, so a whole-document round trip that still carries
      this deployment's own identity keeps working.
    * **Malformed or conflicting** supplied authority raises ``ValueError``.
      A non-object ``api``, a malformed principal, a foreign identity, an
      emptied principal list, or a different principal identity is rejected instead
      of being normalized or persisted for the next runtime startup: the
      database locator and API principal/role/token identity are deployment
      startup authority, not managed configuration.

    A supplied ``persistence`` object is intentionally preserved rather than
    compared here: the shared managed runtime loader already fails closed on a
    locator that differs from the deployment, which keeps a wrong locator a
    correctable Draft validation failure instead of an import error.
    """

    if not isinstance(document, dict):
        raise ValueError("managed configuration document must be an object")
    bound = {key: copy.deepcopy(value) for key, value in document.items()}
    if "persistence" not in bound:
        source_path = database_path if isinstance(database_path, str) else None
        if not source_path and isinstance(bootstrap_document, dict):
            persistence = bootstrap_document.get("persistence")
            if isinstance(persistence, dict) and isinstance(persistence.get("databasePath"), str):
                source_path = persistence["databasePath"]
        if source_path:
            bound["persistence"] = {"databasePath": source_path}

    supplied = _deployment_authority_identity(bound.get("api", {}))
    bootstrap_api = (
        bootstrap_document.get("api", {}) if isinstance(bootstrap_document, dict) else {}
    )
    receiving: tuple[object, ...] | None
    try:
        receiving = _deployment_authority_identity(bootstrap_api, label="deployment bootstrap")
    except ValueError as error:
        # A receiving authority that cannot be read cannot be compared against,
        # so the boundary fails closed instead of binding or accepting anything.
        raise ValueError(_DEPLOYMENT_AUTHORITY_UNREADABLE) from error
    if receiving is None:
        # This deployment declares no API identity authority of its own (for
        # example a locator-only bootstrap), so there is no deployment identity
        # for the document to rewrite.  The document's own declaration is left
        # untouched for the normal validator to judge.
        return bound
    if supplied is not None:
        # A supplied identity that cannot be reproduced by this deployment's
        # own bootstrap is exactly the authority rewrite the boundary exists to
        # stop; it is never silently replaced with the bootstrap identity.
        if not _deployment_authority_matches(supplied, receiving):
            raise ValueError(_DEPLOYMENT_AUTHORITY_CONFLICT)
        return bound
    identity = {
        field: copy.deepcopy(item)
        for field, item in bootstrap_api.items()
        if field in DEPLOYMENT_AUTHORITY_API_FIELDS
    }
    if identity:
        merged = dict(bound["api"]) if isinstance(bound.get("api"), dict) else {}
        merged.update(identity)
        bound["api"] = merged
    return bound


class ManagedConfigurationStatus(StrEnum):
    """Lifecycle state of a user-managed, immutable configuration revision."""

    DRAFT = "draft"
    VALIDATED = "validated"
    ACTIVE = "active"
    SUPERSEDED = "superseded"


class ConfigurationAuthority(StrEnum):
    MANAGEMENT_BOOTSTRAP = "MANAGEMENT_BOOTSTRAP"
    MANAGED = "MANAGED"


class StorageConfigurationType(StrEnum):
    LOCAL = "local"
    SMB = "smb"
    OPENLIST = "openlist"
    S3 = "s3"
    R2 = "r2"
    S3_COMPATIBLE = "s3-compatible"


@dataclass(frozen=True)
class ManagedStorageConfiguration:
    storage_id: str
    storage_type: StorageConfigurationType
    name: str
    root_path: str
    read_only: bool = False
    enabled: bool = True
    options: dict[str, Any] | None = None
    version: int = 1

    def document(self) -> dict[str, object]:
        return {
            "storageId": self.storage_id,
            "type": self.storage_type.value,
            "name": self.name,
            "rootPath": self.root_path,
            "readOnly": self.read_only,
            "enabled": self.enabled,
            "options": copy.deepcopy(self.options or {}),
        }


@dataclass(frozen=True)
class ConfigurationReferencePolicy:
    kind: ConfigurationObjectKind
    block_on_reference: bool = True

    def __post_init__(self) -> None:
        if not isinstance(self.kind, ConfigurationObjectKind):
            raise ValueError("configuration reference policy kind is required")

    def can_delete(self, reference_count: int) -> bool:
        if isinstance(reference_count, bool) or not isinstance(reference_count, int):
            raise ValueError("reference count must be an integer")
        if reference_count < 0:
            raise ValueError("reference count must not be negative")
        return not self.block_on_reference or reference_count == 0


@dataclass(frozen=True)
class ConfigurationChangeAudit:
    audit_id: str
    object_kind: ConfigurationObjectKind
    object_id: str
    action: str
    before: dict[str, object]
    after: dict[str, object]
    occurred_at: datetime
    actor: str
    # Durable, monotonic position in the persisted audit ledger.  A
    # not-yet-persisted audit leaves it ``None``; every repository reader fills
    # it from the stored row, so a caller pages the real ledger with a usable
    # cursor instead of deriving one from wall-clock ordering (which a clock
    # adjustment can invert).
    sequence: int | None = None

    def __post_init__(self) -> None:
        if self.sequence is not None and (
            isinstance(self.sequence, bool) or not isinstance(self.sequence, int)
        ):
            raise ValueError("configuration audit sequence must be an integer")
        if not isinstance(self.object_kind, ConfigurationObjectKind):
            raise ValueError("configuration audit kind is required")
        if not self.audit_id or len(self.audit_id) > 128:
            raise ValueError("configuration audit ID must be a bounded non-empty string")
        if not self.object_id or len(self.object_id) > 128:
            raise ValueError("configuration object ID must be a bounded non-empty string")
        if not self.action or len(self.action) > 32:
            raise ValueError("configuration audit action must be a bounded non-empty string")
        if not isinstance(self.before, dict) or not isinstance(self.after, dict):
            raise ValueError("configuration audit documents must be objects")
        if not isinstance(self.actor, str) or not self.actor.strip() or len(self.actor) > 200:
            raise ValueError("configuration audit actor must be bounded and non-empty")
        if not isinstance(self.occurred_at, datetime):
            raise ValueError("configuration audit time must be a datetime")
        if self.occurred_at.tzinfo is None:
            raise ValueError("configuration audit time must include a timezone")
        for label, document in (("before", self.before), ("after", self.after)):
            try:
                encoded = json.dumps(document, allow_nan=False, sort_keys=True)
            except (TypeError, ValueError) as error:
                raise ValueError(
                    f"configuration audit {label} document must be JSON-compatible"
                ) from error
            if len(encoded.encode("utf-8")) > 128 * 1024:
                raise ValueError(f"configuration audit {label} document must be bounded")

    def safe_before(self) -> dict[str, object]:
        return self._safe_document(self.before)

    def safe_after(self) -> dict[str, object]:
        return self._safe_document(self.after)

    @staticmethod
    def _safe_document(value: dict[str, object]) -> dict[str, object]:
        forbidden = {
            "token",
            "password",
            "secret",
            "access_key",
            "secret_key",
            "session_token",
            "authorization",
            "username",
            "accesskey",
            "secretkey",
            "sessiontoken",
            "cookie",
            "api_key",
            "apikey",
        }
        return ManagedDocumentRedactor.redact(value, forbidden)


class ManagedDocumentRedactor:
    @staticmethod
    def redact(
        value: dict[str, object] | list[object] | object,
        forbidden_keys: set[str],
    ) -> dict[str, object] | list[object] | object:
        if isinstance(value, dict):
            result: dict[str, object] = {}
            for key, item in value.items():
                if str(key).lower() in forbidden_keys:
                    result[key] = "***REDACTED***"
                else:
                    result[key] = ManagedDocumentRedactor.redact(item, forbidden_keys)
            return result
        if isinstance(value, list):
            return [ManagedDocumentRedactor.redact(item, forbidden_keys) for item in value]
        return copy.deepcopy(value)


class ConfigurationVersionConflict(RuntimeError):
    """The persisted configuration object changed before an update could commit."""

    def __init__(
        self,
        message: str,
        *,
        revision_id: str | None = None,
        current_version: int | None = None,
        current_digest: str | None = None,
        durable_state: str | None = None,
        next_action: str | None = None,
    ) -> None:
        super().__init__(message)
        self.revision_id = revision_id
        self.current_version = current_version
        self.current_digest = current_digest
        self.durable_state = durable_state
        self.next_action = next_action


class ConfigurationFirstDraftConflict(RuntimeError):
    """A first-setup Draft already exists or managed authority is present."""

    def __init__(
        self,
        message: str,
        *,
        revision: ManagedConfigurationRevision | None = None,
        revision_id: str | None = None,
        version: int | None = None,
        digest: str | None = None,
        durable_state: str = "existing_configuration_preserved",
        next_action: str = "reload configuration status and resume the current setup Draft",
    ) -> None:
        super().__init__(message)
        self.revision = revision
        self.revision_id = revision.revision_id if revision is not None else revision_id
        self.version = revision.version if revision is not None else version
        self.digest = revision.digest if revision is not None else digest
        self.durable_state = durable_state
        self.next_action = next_action


class RuntimeConfigurationNotConfigured(RuntimeError):
    """Workflow admission was attempted before a managed runtime was active."""

    def __init__(
        self,
        message: str = "runtime configuration is not configured; explicit activation is required",
    ) -> None:
        super().__init__(message)


class ConfigurationActivationConflict(RuntimeError):
    """A managed revision could not be activated without replacing current state."""

    def __init__(
        self,
        message: str,
        *,
        revision_id: str | None = None,
        current_revision_id: str | None = None,
        current_version: int | None = None,
        current_digest: str | None = None,
        next_action: str | None = None,
    ) -> None:
        super().__init__(message)
        self.revision_id = revision_id
        self.current_revision_id = current_revision_id
        self.current_version = current_version
        self.current_digest = current_digest
        self.next_action = next_action


class ResourceLibrarySaveError(RuntimeError):
    """A bounded, recoverable failure from the Files ResourceLibrary Save action."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int = 409,
        revision_id: str | None = None,
        current_revision_id: str | None = None,
        current_version: int | None = None,
        durable_state: str = "active_preserved",
        side_effects: str = "successor_draft_or_read_only_evidence_may_be_retained",
        retry_safe: bool = True,
        next_action: str = "correct the reported condition, then retry or refresh Active state",
        failure_category: str | None = None,
        affected_storage_id: str | None = None,
        affected_storage_name: str | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.revision_id = revision_id
        self.current_revision_id = current_revision_id
        self.current_version = current_version
        self.durable_state = durable_state
        self.side_effects = side_effects
        self.retry_safe = retry_safe
        self.next_action = next_action
        self.failure_category = failure_category
        self.affected_storage_id = affected_storage_id
        self.affected_storage_name = affected_storage_name

    @property
    def details(self) -> dict[str, object]:
        return {
            key: value
            for key, value in {
                "revisionId": self.revision_id,
                "currentRevisionId": self.current_revision_id,
                "currentVersion": self.current_version,
                "durableState": self.durable_state,
                "candidateState": "not_published",
                "sideEffects": self.side_effects,
                "retrySafe": self.retry_safe,
                "failureCategory": self.failure_category,
                "affectedStorageId": self.affected_storage_id,
                "affectedStorageName": self.affected_storage_name,
                "nextAction": self.next_action,
            }.items()
            if value is not None
        }


class RulesWorkspaceSaveError(ResourceLibrarySaveError):
    """A bounded, recoverable failure from one rules-workspace object command.

    It extends the page-local Save semantics with the two facts an operator
    needs to continue safely from the rules workspace: which managed object and
    which stage of the one Save-and-activate command failed.  Everything stays
    secret-free and bounded, so an unknown outcome can prompt Active verification
    instead of an automatic replay, and a known failure keeps naming the
    correctable candidate.
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int = 409,
        object_kind: str | None = None,
        object_id: str | None = None,
        stage: str | None = None,
        revision_id: str | None = None,
        durable_state: str = "active_preserved",
        side_effects: str = "successor_draft_or_read_only_evidence_may_be_retained",
        retry_safe: bool = True,
        next_action: str = "correct the reported condition, then retry or refresh Active state",
        reference_items: tuple[Mapping[str, object], ...] = (),
        field_issue: Mapping[str, object] | None = None,
    ) -> None:
        super().__init__(
            code,
            message,
            status=status,
            revision_id=revision_id,
            durable_state=durable_state,
            side_effects=side_effects,
            retry_safe=retry_safe,
            next_action=next_action,
        )
        self.object_kind = object_kind
        self.object_id = object_id
        self.stage = stage
        self.reference_items = tuple(reference_items)
        self.field_issue = field_issue

    @property
    def details(self) -> dict[str, object]:
        return {
            **super().details,
            **{
                key: value
                for key, value in {
                    "objectKind": self.object_kind,
                    "objectId": self.object_id,
                    "stage": self.stage,
                    "referenceItems": [dict(item) for item in self.reference_items] or None,
                }.items()
                if value is not None
            },
        }


class AutomationDefinitionSaveError(ResourceLibrarySaveError):
    """A bounded, recoverable failure from one Automation definition command.

    It extends the page-local Save semantics with the two facts an operator needs
    to continue safely from the Automation workspace: which managed definition and
    which stage of the one checked command failed.  Everything stays secret-free
    and bounded, so a known failure keeps naming the correctable candidate while an
    unknown outcome prompts Active verification instead of an automatic replay.
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int = 409,
        definition_id: str | None = None,
        stage: str | None = None,
        revision_id: str | None = None,
        durable_state: str = "active_preserved",
        side_effects: str = "successor_draft_or_read_only_evidence_may_be_retained",
        retry_safe: bool = True,
        next_action: str = "correct the reported condition, then retry or refresh Active state",
        authority_state: str | None = None,
    ) -> None:
        super().__init__(
            code,
            message,
            status=status,
            revision_id=revision_id,
            durable_state=durable_state,
            side_effects=side_effects,
            retry_safe=retry_safe,
            next_action=next_action,
        )
        self.definition_id = definition_id
        self.stage = stage
        self.authority_state = authority_state

    @property
    def details(self) -> dict[str, object]:
        return {
            **super().details,
            **{
                key: value
                for key, value in {
                    "definitionId": self.definition_id,
                    "stage": self.stage,
                    "authorityState": self.authority_state,
                }.items()
                if value is not None
            },
        }


class RuntimeSnapshotUnavailable(RuntimeError):
    """The configured managed Active snapshot cannot safely be consumed."""

    def __init__(
        self,
        message: str,
        *,
        revision_id: str | None = None,
        version: int | None = None,
        digest: str | None = None,
        reason: str | None = None,
    ) -> None:
        super().__init__(message)
        self.revision_id = revision_id
        self.version = version
        self.digest = digest
        self.reason = reason or message


class ConfigurationObjectReferenced(ValueError):
    def __init__(
        self,
        kind: ConfigurationObjectKind,
        object_id: str,
        reference_count: int,
        references: tuple[str, ...] = (),
        *,
        evidence: ConfigurationReferenceEvidence | None = None,
    ) -> None:
        super().__init__(
            f"Configuration {kind.value} {object_id!r} has {reference_count} references"
        )
        self.kind = kind
        self.object_id = object_id
        self.reference_count = reference_count
        self.reference_evidence = evidence
        if evidence is not None:
            if evidence.total != reference_count:
                raise ValueError("reference evidence total does not match the exception")
            self.reference_items = evidence.items
            self.references = evidence.labels()
            self.references_truncated = evidence.truncated
        else:
            self.reference_items = ()
            self.references = tuple(references[:CONFIGURATION_REFERENCE_EVIDENCE_LIMIT])
            self.references_truncated = len(self.references) < reference_count


class ConfigurationSetupCheckStatus(StrEnum):
    PASSED = "passed"
    FAILED = "failed"


class ConfigurationStorageCheckStatus(StrEnum):
    PASSED = "passed"
    FAILED = "failed"


# Compatibility spelling for callers that describe this evidence as a setup
# check.  The persisted/API status remains the same bounded pair of outcomes.
StorageSetupCheckStatus = ConfigurationStorageCheckStatus


class ConfigurationStrategyTestStatus(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"


class ConfigurationNamingPreviewStatus(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"


class ConfigurationClassificationPreviewStatus(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"


class ConfigurationOrganizeAuthorityStatus(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"


class ConfigurationDestinationPreviewStatus(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"


class ConfigurationDestinationPrecheckStatus(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"


@dataclass(frozen=True)
class DestinationPrecheckEvidence:
    """Bounded, secret-free read-only destination evidence for one exact revision."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationDestinationPrecheckStatus
    prechecked_at: datetime
    actor: str
    recognition_type: str
    input: dict[str, object]
    result: dict[str, object] | None = None
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("destination precheck revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("destination precheck revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("destination precheck revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("destination precheck revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationDestinationPrecheckStatus):
            raise ValueError("destination precheck status is required")
        if not isinstance(self.prechecked_at, datetime) or self.prechecked_at.tzinfo is None:
            raise ValueError("destination precheck time must include a timezone")
        for label, value, maximum in (
            ("actor", self.actor, 200),
            ("RecognitionType", self.recognition_type, 64),
        ):
            if (
                not isinstance(value, str)
                or not value.strip()
                or len(value) > maximum
                or "\x00" in value
            ):
                raise ValueError(f"destination precheck {label} must be bounded and non-empty")
        for label, value in (("input", self.input), ("result", self.result)):
            if value is None and label == "result":
                continue
            if not isinstance(value, dict):
                raise ValueError(f"destination precheck {label} must be an object")
            encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            if len(encoded.encode("utf-8")) > CONFIGURATION_STRATEGY_RESULT_LIMIT:
                raise ValueError(f"destination precheck {label} is too large")
        for label, value in (
            ("failure category", self.failure_category),
            ("message", self.message),
            ("next action", self.next_action),
        ):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > 500
            ):
                raise ValueError(f"destination precheck {label} must be bounded text")
        if self.status is ConfigurationDestinationPrecheckStatus.COMPLETED and self.result is None:
            raise ValueError("completed destination precheck requires a result")

    def document(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "precheckedAt": self.prechecked_at.isoformat(),
            "actor": self.actor,
            "recognitionType": self.recognition_type,
            "input": copy.deepcopy(self.input),
            "result": copy.deepcopy(self.result),
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "pathScope": "storage_relative",
            "sideEffects": "none",
            "retrySafe": self.failure_category != "read_only_violation",
        }


@dataclass(frozen=True)
class DestinationPreviewEvidence:
    """Bounded, secret-free composed destination evidence for one exact revision."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationDestinationPreviewStatus
    previewed_at: datetime
    actor: str
    recognition_type: str
    input: dict[str, object]
    result: dict[str, object] | None = None
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("destination preview revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("destination preview revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("destination preview revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("destination preview revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationDestinationPreviewStatus):
            raise ValueError("destination preview status is required")
        if not isinstance(self.previewed_at, datetime) or self.previewed_at.tzinfo is None:
            raise ValueError("destination preview time must include a timezone")
        for label, value, maximum in (
            ("actor", self.actor, 200),
            ("RecognitionType", self.recognition_type, 64),
        ):
            if (
                not isinstance(value, str)
                or not value.strip()
                or len(value) > maximum
                or "\x00" in value
            ):
                raise ValueError(f"destination preview {label} must be bounded and non-empty")
        for label, value in (("input", self.input), ("result", self.result)):
            if value is None and label == "result":
                continue
            if not isinstance(value, dict):
                raise ValueError(f"destination preview {label} must be an object")
            encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            if len(encoded.encode("utf-8")) > CONFIGURATION_STRATEGY_RESULT_LIMIT:
                raise ValueError(f"destination preview {label} is too large")
        for label, value in (
            ("failure category", self.failure_category),
            ("message", self.message),
            ("next action", self.next_action),
        ):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > 500
            ):
                raise ValueError(f"destination preview {label} must be bounded text")
        if self.status is ConfigurationDestinationPreviewStatus.COMPLETED and self.result is None:
            raise ValueError("completed destination preview requires a result")

    def document(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "previewedAt": self.previewed_at.isoformat(),
            "actor": self.actor,
            "recognitionType": self.recognition_type,
            "input": copy.deepcopy(self.input),
            "result": copy.deepcopy(self.result),
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "pathScope": "storage_relative",
            "sideEffects": "none",
            "retrySafe": True,
        }


@dataclass(frozen=True)
class OrganizeAuthorityEvidence:
    """Bounded, secret-free organize authority evidence for one exact revision."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationOrganizeAuthorityStatus
    explained_at: datetime
    actor: str
    recognition_type: str
    result: dict[str, object] | None = None
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("organize authority revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("organize authority revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("organize authority revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("organize authority revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationOrganizeAuthorityStatus):
            raise ValueError("organize authority status is required")
        if not isinstance(self.explained_at, datetime) or self.explained_at.tzinfo is None:
            raise ValueError("organize authority time must include a timezone")
        for label, value, maximum in (
            ("actor", self.actor, 200),
            ("RecognitionType", self.recognition_type, 64),
        ):
            if (
                not isinstance(value, str)
                or not value.strip()
                or len(value) > maximum
                or "\x00" in value
            ):
                raise ValueError(f"organize authority {label} must be bounded and non-empty")
        if self.result is not None:
            if not isinstance(self.result, dict):
                raise ValueError("organize authority result must be an object")
            encoded = json.dumps(
                self.result, ensure_ascii=False, separators=(",", ":"), allow_nan=False
            )
            if len(encoded.encode("utf-8")) > CONFIGURATION_STRATEGY_RESULT_LIMIT:
                raise ValueError("organize authority result is too large")
        for label, value in (
            ("failure category", self.failure_category),
            ("message", self.message),
            ("next action", self.next_action),
        ):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > 500
            ):
                raise ValueError(f"organize authority {label} must be bounded text")
        if self.status is ConfigurationOrganizeAuthorityStatus.COMPLETED and self.result is None:
            raise ValueError("completed organize authority explanation requires a result")

    def document(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "explainedAt": self.explained_at.isoformat(),
            "actor": self.actor,
            "recognitionType": self.recognition_type,
            "result": copy.deepcopy(self.result),
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "sideEffects": "none",
            "retrySafe": True,
        }


@dataclass(frozen=True)
class ClassificationPreviewEvidence:
    """Bounded, secret-free classification evidence for one exact managed revision."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationClassificationPreviewStatus
    previewed_at: datetime
    actor: str
    policy_id: str
    input: dict[str, object]
    result: dict[str, object] | None = None
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("classification preview revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("classification preview revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("classification preview revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("classification preview revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationClassificationPreviewStatus):
            raise ValueError("classification preview status is required")
        if not isinstance(self.previewed_at, datetime) or self.previewed_at.tzinfo is None:
            raise ValueError("classification preview time must include a timezone")
        for label, value, maximum in (
            ("actor", self.actor, 200),
            ("policy ID", self.policy_id, 64),
        ):
            if not isinstance(value, str) or not value.strip() or len(value) > maximum:
                raise ValueError(f"classification preview {label} must be bounded and non-empty")
        for label, value in (("input", self.input), ("result", self.result)):
            if value is None and label == "result":
                continue
            if not isinstance(value, dict):
                raise ValueError(f"classification preview {label} must be an object")
            encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            if len(encoded.encode("utf-8")) > CONFIGURATION_STRATEGY_RESULT_LIMIT:
                raise ValueError(f"classification preview {label} is too large")
        for label, value in (
            ("failure category", self.failure_category),
            ("message", self.message),
            ("next action", self.next_action),
        ):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > 500
            ):
                raise ValueError(f"classification preview {label} must be bounded text")
        if (
            self.status is ConfigurationClassificationPreviewStatus.COMPLETED
            and self.result is None
        ):
            raise ValueError("completed classification preview requires a result")

    def document(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "previewedAt": self.previewed_at.isoformat(),
            "actor": self.actor,
            "policyId": self.policy_id,
            "input": copy.deepcopy(self.input),
            "result": copy.deepcopy(self.result),
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "sideEffects": "none",
            "retrySafe": True,
        }


@dataclass(frozen=True)
class NamingPreviewEvidence:
    """Bounded, secret-free naming evidence for one exact managed revision."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationNamingPreviewStatus
    previewed_at: datetime
    actor: str
    policy_id: str
    input: dict[str, object]
    result: dict[str, object] | None = None
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("naming preview revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("naming preview revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("naming preview revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("naming preview revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationNamingPreviewStatus):
            raise ValueError("naming preview status is required")
        if not isinstance(self.previewed_at, datetime) or self.previewed_at.tzinfo is None:
            raise ValueError("naming preview time must include a timezone")
        for label, value, maximum in (
            ("actor", self.actor, 200),
            ("policy ID", self.policy_id, 64),
        ):
            if not isinstance(value, str) or not value.strip() or len(value) > maximum:
                raise ValueError(f"naming preview {label} must be bounded and non-empty")
        for label, value in (("input", self.input), ("result", self.result)):
            if value is None and label == "result":
                continue
            if not isinstance(value, dict):
                raise ValueError(f"naming preview {label} must be an object")
            encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            if len(encoded.encode("utf-8")) > CONFIGURATION_STRATEGY_RESULT_LIMIT:
                raise ValueError(f"naming preview {label} is too large")
        for label, value in (
            ("failure category", self.failure_category),
            ("message", self.message),
            ("next action", self.next_action),
        ):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > 500
            ):
                raise ValueError(f"naming preview {label} must be bounded text")
        if self.status is ConfigurationNamingPreviewStatus.COMPLETED and self.result is None:
            raise ValueError("completed naming preview requires a result")

    def document(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "previewedAt": self.previewed_at.isoformat(),
            "actor": self.actor,
            "policyId": self.policy_id,
            "input": copy.deepcopy(self.input),
            "result": copy.deepcopy(self.result),
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "sideEffects": "none",
            "retrySafe": True,
        }


@dataclass(frozen=True)
class RecognitionStrategyTestEvidence:
    """Secret-free synthetic recognition evidence for one exact managed revision."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationStrategyTestStatus
    tested_at: datetime
    actor: str
    resource_library_id: str
    synthetic_path: str
    result: dict[str, object] | None = None
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("strategy test revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("strategy test revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("strategy test revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("strategy test revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationStrategyTestStatus):
            raise ValueError("strategy test status is required")
        if not isinstance(self.tested_at, datetime) or self.tested_at.tzinfo is None:
            raise ValueError("strategy test time must include a timezone")
        for label, value, maximum in (
            ("actor", self.actor, 200),
            ("ResourceLibrary ID", self.resource_library_id, 128),
            ("synthetic path", self.synthetic_path, CONFIGURATION_SETUP_CHECK_PATH_LIMIT),
        ):
            if (
                not isinstance(value, str)
                or not value.strip()
                or len(value) > maximum
                or "\x00" in value
            ):
                raise ValueError(f"strategy test {label} must be bounded and non-empty")
        if self.result is not None:
            if not isinstance(self.result, dict):
                raise ValueError("strategy test result must be an object")
            encoded = json.dumps(
                self.result,
                ensure_ascii=False,
                separators=(",", ":"),
                allow_nan=False,
            )
            if len(encoded.encode("utf-8")) > CONFIGURATION_STRATEGY_RESULT_LIMIT:
                raise ValueError("strategy test result is too large")
        for label, value in (
            ("failure category", self.failure_category),
            ("message", self.message),
            ("next action", self.next_action),
        ):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > 500
            ):
                raise ValueError(f"strategy test {label} must be bounded text")
        if self.status is ConfigurationStrategyTestStatus.COMPLETED and self.result is None:
            raise ValueError("completed strategy test requires a result")

    def document(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "testedAt": self.tested_at.isoformat(),
            "actor": self.actor,
            "resourceLibraryId": self.resource_library_id,
            "syntheticPath": self.synthetic_path,
            "result": copy.deepcopy(self.result),
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "sideEffects": "none",
            "retrySafe": True,
        }


@dataclass(frozen=True)
class LocalSetupCheckEvidence:
    """Bounded read-only setup evidence for one exact managed Draft revision."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationSetupCheckStatus
    checked_at: datetime
    actor: str
    storage_ids: tuple[str, ...] = ()
    resource_library_id: str | None = None
    media_library_id: str | None = None
    source_path: str | None = None
    destination_path: str | None = None
    operations: tuple[str, ...] = ()
    duration_ms: int = 0
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("setup check revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("setup check revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("setup check revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("setup check revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationSetupCheckStatus):
            raise ValueError("setup check status is required")
        if not isinstance(self.checked_at, datetime) or self.checked_at.tzinfo is None:
            raise ValueError("setup check time must include a timezone")
        if not isinstance(self.actor, str) or not self.actor.strip() or len(self.actor) > 200:
            raise ValueError("setup check actor must be bounded and non-empty")
        if not isinstance(self.storage_ids, tuple) or len(self.storage_ids) > 32:
            raise ValueError("setup check Storage IDs must be bounded")
        if any(
            not isinstance(value, str) or not value.strip() or len(value) > 128
            for value in self.storage_ids
        ):
            raise ValueError("setup check Storage IDs must be bounded strings")
        for label, value in (
            ("source path", self.source_path),
            ("destination path", self.destination_path),
        ):
            if value is not None and (
                not isinstance(value, str)
                or len(value) > CONFIGURATION_SETUP_CHECK_PATH_LIMIT
                or "\x00" in value
            ):
                raise ValueError(f"setup check {label} must be bounded and NUL-free")
        if isinstance(self.duration_ms, bool) or not isinstance(self.duration_ms, int):
            raise ValueError("setup check duration must be an integer")
        if self.duration_ms < 0 or self.duration_ms > 86_400_000:
            raise ValueError("setup check duration is out of bounds")
        for label, value, maximum in (
            ("failure category", self.failure_category, 128),
            ("message", self.message, 500),
            ("next action", self.next_action, 500),
        ):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > maximum
            ):
                raise ValueError(f"setup check {label} must be bounded text")

    def document(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "checkedAt": self.checked_at.isoformat(),
            "actor": self.actor,
            "storageIds": list(self.storage_ids),
            "resourceLibraryId": self.resource_library_id,
            "mediaLibraryId": self.media_library_id,
            "sourcePath": self.source_path,
            "destinationPath": self.destination_path,
            "operations": list(self.operations),
            "durationMs": self.duration_ms,
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "sideEffects": "none",
            "retrySafe": True,
        }


@dataclass(frozen=True)
class StorageSetupCheckEvidence:
    """Bounded, secret-free read-only evidence for one configured Storage."""

    revision_id: str
    revision_version: int
    revision_digest: str
    status: ConfigurationStorageCheckStatus
    checked_at: datetime
    actor: str
    storage_id: str
    storage_type: str
    read_only: bool
    capabilities: dict[str, bool]
    operations: tuple[str, ...] = ()
    attempted_operations: tuple[str, ...] = ()
    secret_readiness: tuple[dict[str, str], ...] = ()
    duration_ms: int = 0
    failure_category: str | None = None
    message: str | None = None
    next_action: str | None = None

    CAPABILITY_FIELDS = (
        "can_move",
        "can_copy",
        "can_delete",
        "can_hard_link",
        "can_soft_link",
    )
    FAILURE_CATEGORIES = frozenset(
        {
            "invalid_path",
            "not_found",
            "permission_denied",
            "authentication_failed",
            "connection_failed",
            "timeout",
            "rate_limited",
            "unsupported_operation",
            "unknown",
            "missing_secret",
            "disabled",
            "invalid_configuration",
            "read_only_violation",
            "capacity_unavailable",
            "worker_unavailable",
        }
    )

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("Storage check revision ID is required")
        if isinstance(self.revision_version, bool) or not isinstance(self.revision_version, int):
            raise ValueError("Storage check revision version must be an integer")
        if self.revision_version < 1:
            raise ValueError("Storage check revision version must be positive")
        if not isinstance(self.revision_digest, str) or not re.fullmatch(
            r"[0-9a-f]{64}", self.revision_digest
        ):
            raise ValueError("Storage check revision digest must be a SHA-256 hex digest")
        if not isinstance(self.status, ConfigurationStorageCheckStatus):
            raise ValueError("Storage check status is required")
        if not isinstance(self.checked_at, datetime) or self.checked_at.tzinfo is None:
            raise ValueError("Storage check time must include a timezone")
        for label, value, maximum in (
            ("actor", self.actor, 200),
            ("Storage ID", self.storage_id, 128),
            ("Storage type", self.storage_type, 32),
        ):
            if (
                not isinstance(value, str)
                or not value.strip()
                or len(value) > maximum
                or "\x00" in value
            ):
                raise ValueError(f"Storage check {label} must be bounded and non-empty")
        if not isinstance(self.read_only, bool):
            raise ValueError("Storage check read-only intent must be boolean")
        if not isinstance(self.capabilities, dict):
            raise ValueError("Storage check capabilities must be an object")
        if set(self.capabilities) != set(self.CAPABILITY_FIELDS):
            raise ValueError("Storage check capabilities must declare every supported operation")
        if any(not isinstance(self.capabilities[key], bool) for key in self.CAPABILITY_FIELDS):
            raise ValueError("Storage check capability values must be boolean")
        if self.read_only and any(self.capabilities.values()):
            raise ValueError("read-only Storage cannot declare mutation capabilities")
        if not isinstance(self.operations, tuple) or len(self.operations) > 32:
            raise ValueError("Storage check operations must be bounded")
        if any(
            not isinstance(value, str) or not value.strip() or len(value) > 128 or "\x00" in value
            for value in self.operations
        ):
            raise ValueError("Storage check operations must be bounded strings")
        if not isinstance(self.attempted_operations, tuple) or len(self.attempted_operations) > 32:
            raise ValueError("Storage check attempted operations must be bounded")
        if any(
            not isinstance(value, str) or not value.strip() or len(value) > 128 or "\x00" in value
            for value in self.attempted_operations
        ):
            raise ValueError("Storage check attempted operations must be bounded strings")
        if not isinstance(self.secret_readiness, tuple) or len(self.secret_readiness) > 16:
            raise ValueError("Storage check secret readiness must be bounded")
        for entry in self.secret_readiness:
            if not isinstance(entry, dict) or set(entry) != {"field", "env", "state"}:
                raise ValueError("Storage check secret readiness is malformed")
            if any(
                not isinstance(entry[key], str)
                or not entry[key].strip()
                or len(entry[key]) > 128
                or "\x00" in entry[key]
                for key in ("field", "env")
            ):
                raise ValueError("Storage check secret readiness names are malformed")
            if entry["state"] not in {"SET", "UNSET"}:
                raise ValueError("Storage check secret readiness state is invalid")
        if isinstance(self.duration_ms, bool) or not isinstance(self.duration_ms, int):
            raise ValueError("Storage check duration must be an integer")
        if self.duration_ms < 0 or self.duration_ms > 86_400_000:
            raise ValueError("Storage check duration is out of bounds")
        if self.failure_category is not None and (
            not isinstance(self.failure_category, str)
            or self.failure_category not in self.FAILURE_CATEGORIES
        ):
            raise ValueError("Storage check failure category is not supported")
        for label, value in (("message", self.message), ("next action", self.next_action)):
            if value is not None and (
                not isinstance(value, str) or not value.strip() or len(value) > 500
            ):
                raise ValueError(f"Storage check {label} must be bounded text")
        if self.status is ConfigurationStorageCheckStatus.PASSED:
            if self.failure_category is not None or self.message is not None:
                raise ValueError("a passed Storage check cannot contain failure details")
        elif self.failure_category is None or self.message is None or self.next_action is None:
            raise ValueError("a failed Storage check requires bounded recovery details")

    def document(self) -> dict[str, object]:
        capabilities = dict(self.capabilities)
        operations = list(self.operations)
        return {
            "revisionId": self.revision_id,
            "revisionVersion": self.revision_version,
            "revisionDigest": self.revision_digest,
            "status": self.status.value,
            "checkedAt": self.checked_at.isoformat(),
            "actor": self.actor,
            "storageId": self.storage_id,
            "storageType": self.storage_type,
            "readOnly": self.read_only,
            "capabilities": capabilities,
            "declaredCapabilities": dict(capabilities),
            "capabilitySource": "configured_storage_abstraction",
            "capabilityProbe": "not_run",
            "operations": operations,
            "completedReadOperations": list(operations),
            "attemptedOperations": list(self.attempted_operations),
            "secretReadiness": [dict(entry) for entry in self.secret_readiness],
            "durationMs": self.duration_ms,
            "failureCategory": self.failure_category,
            "message": self.message,
            "nextAction": self.next_action,
            "sideEffects": "none",
            "retrySafe": self.failure_category != "read_only_violation",
        }


@dataclass(frozen=True)
class ConfigurationReference:
    source_kind: ConfigurationObjectKind
    source_id: str
    target_kind: ConfigurationObjectKind
    target_id: str


@dataclass(frozen=True)
class ConfigurationReferenceItem:
    """One safe, structured inbound reference shown to an operator."""

    section: str
    object_id: str
    field: str

    def __post_init__(self) -> None:
        for label, value, maximum in (
            ("reference section", self.section, 128),
            ("reference object ID", self.object_id, 128),
            ("reference field", self.field, 128),
        ):
            if (
                not isinstance(value, str)
                or not value.strip()
                or len(value) > maximum
                or "\x00" in value
            ):
                raise ValueError(f"{label} must be bounded and non-empty")

    def document(self) -> dict[str, str]:
        return {
            "section": self.section,
            "id": self.object_id,
            "field": self.field,
        }

    def label(self) -> str:
        return f"{self.section}:{self.object_id}.{self.field}"


@dataclass(frozen=True)
class ConfigurationReferenceEvidence:
    """Exact reference count with a bounded, structured display projection."""

    total: int
    items: tuple[ConfigurationReferenceItem, ...] = ()
    truncated: bool = False
    max_items: int = CONFIGURATION_REFERENCE_EVIDENCE_LIMIT

    def __post_init__(self) -> None:
        if isinstance(self.total, bool) or not isinstance(self.total, int) or self.total < 0:
            raise ValueError("reference total must be a non-negative integer")
        if isinstance(self.max_items, bool) or not isinstance(self.max_items, int):
            raise ValueError("reference evidence bound must be an integer")
        if self.max_items < 1 or self.max_items > 256:
            raise ValueError("reference evidence bound is out of range")
        if not isinstance(self.items, tuple) or len(self.items) > self.max_items:
            raise ValueError("reference evidence items exceed the bound")
        if any(not isinstance(item, ConfigurationReferenceItem) for item in self.items):
            raise ValueError("reference evidence items are invalid")
        expected_truncated = self.total > len(self.items)
        if not isinstance(self.truncated, bool) or self.truncated != expected_truncated:
            raise ValueError("reference evidence truncation does not match its total")

    @classmethod
    def empty(
        cls, *, max_items: int = CONFIGURATION_REFERENCE_EVIDENCE_LIMIT
    ) -> ConfigurationReferenceEvidence:
        return cls(total=0, max_items=max_items)

    def document(self) -> dict[str, object]:
        return {
            "total": self.total,
            "items": [item.document() for item in self.items],
            "truncated": self.truncated,
        }

    def labels(self) -> tuple[str, ...]:
        return tuple(item.label() for item in self.items)


@dataclass(frozen=True)
class ManagedConfigurationRevision:
    """A persisted canonical configuration document and its lifecycle evidence."""

    revision_id: str
    version: int
    status: ManagedConfigurationStatus
    schema_version: int
    digest: str
    document: dict[str, object]
    created_at: datetime
    updated_at: datetime
    validation_errors: tuple[str, ...] = ()
    validated_at: datetime | None = None
    activated_at: datetime | None = None
    base_active_revision_id: str | None = None
    # Immutable sequence assigned when the revision is first persisted.  The
    # mutable ``version`` remains an optimistic Draft edit token; these two
    # identities must not be conflated in operator-visible state.
    revision_sequence: int | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.revision_id, str) or not self.revision_id.strip():
            raise ValueError("configuration revision ID is required")
        if len(self.revision_id) > 128:
            raise ValueError("configuration revision ID is too long")
        if isinstance(self.version, bool) or not isinstance(self.version, int) or self.version < 1:
            raise ValueError("configuration revision version must be positive")
        if not isinstance(self.status, ManagedConfigurationStatus):
            raise ValueError("configuration revision status is required")
        if isinstance(self.schema_version, bool) or not isinstance(self.schema_version, int):
            raise ValueError("configuration revision schema version must be an integer")
        if self.schema_version < 1:
            raise ValueError("configuration revision schema version must be positive")
        if not isinstance(self.digest, str) or not re.fullmatch(r"[0-9a-f]{64}", self.digest):
            raise ValueError("configuration revision digest must be a SHA-256 hex digest")
        if not isinstance(self.document, dict):
            raise ValueError("configuration revision document must be an object")
        try:
            encoded = json.dumps(self.document, allow_nan=False, sort_keys=True)
        except (TypeError, ValueError) as error:
            raise ValueError("configuration revision document must be JSON-compatible") from error
        if len(encoded.encode("utf-8")) > 1024 * 1024:
            raise ValueError("configuration revision document must be at most 1 MiB")
        if not isinstance(self.validation_errors, tuple) or len(self.validation_errors) > 64:
            raise ValueError("configuration revision validation errors must be bounded")
        for error in self.validation_errors:
            if not isinstance(error, str) or not error.strip() or len(error) > 500:
                raise ValueError("configuration revision validation errors must be bounded text")
        for label, value in (("created_at", self.created_at), ("updated_at", self.updated_at)):
            if not isinstance(value, datetime) or value.tzinfo is None:
                raise ValueError(f"configuration revision {label} must include a timezone")
        for label, value in (
            ("validated_at", self.validated_at),
            ("activated_at", self.activated_at),
        ):
            if value is not None and (not isinstance(value, datetime) or value.tzinfo is None):
                raise ValueError(f"configuration revision {label} must include a timezone")
        if self.base_active_revision_id is not None and (
            not isinstance(self.base_active_revision_id, str)
            or not self.base_active_revision_id.strip()
            or len(self.base_active_revision_id) > 128
        ):
            raise ValueError("configuration revision base Active ID must be bounded")
        if self.revision_sequence is not None and (
            isinstance(self.revision_sequence, bool)
            or not isinstance(self.revision_sequence, int)
            or self.revision_sequence < 1
        ):
            raise ValueError("configuration revision sequence must be positive")

    def summary(self) -> dict[str, object]:
        return {
            "revisionId": self.revision_id,
            "version": self.version,
            "revisionSequence": self.revision_sequence,
            "status": self.status.value,
            "schemaVersion": self.schema_version,
            "digest": self.digest,
            "createdAt": self.created_at.isoformat(),
            "updatedAt": self.updated_at.isoformat(),
            "validatedAt": self.validated_at.isoformat() if self.validated_at else None,
            "activatedAt": self.activated_at.isoformat() if self.activated_at else None,
            "validationErrors": list(self.validation_errors),
        }


class StorageConfigurationRepository(Protocol):
    def create_storage(
        self, storage: ManagedStorageConfiguration, audit: ConfigurationChangeAudit
    ) -> ManagedStorageConfiguration: ...

    def get_storage(self, storage_id: str) -> ManagedStorageConfiguration | None: ...

    def list_storages(
        self, *, include_disabled: bool = True
    ) -> tuple[ManagedStorageConfiguration, ...]: ...

    def update_storage(
        self,
        storage: ManagedStorageConfiguration,
        expected_version: int,
        audit: ConfigurationChangeAudit,
    ) -> ManagedStorageConfiguration: ...

    def delete_storage(self, storage_id: str, audit: ConfigurationChangeAudit) -> None: ...

    def list_references(self, kind: ConfigurationObjectKind, object_id: str) -> int: ...

    def record_storage_reference(self, reference: ConfigurationReference) -> None: ...

    def list_audits(
        self,
        kind: ConfigurationObjectKind,
        object_id: str,
        *,
        limit: int = 50,
    ) -> tuple[ConfigurationChangeAudit, ...]: ...


@dataclass(frozen=True, repr=False)
class PublishedRuntimeSource:
    """Exact persisted Active inputs from one read, decoded only on demand."""

    evidence: tuple[object, ...]
    read_revision: Callable[[], ManagedConfigurationRevision]
    read_database_locations: Callable[[], tuple[str, ...]]


class ManagedConfigurationRepository(Protocol):
    def create_revision(
        self, revision: ManagedConfigurationRevision
    ) -> ManagedConfigurationRevision: ...

    def create_revision_with_audit(
        self,
        revision: ManagedConfigurationRevision,
        audit: ConfigurationChangeAudit,
    ) -> ManagedConfigurationRevision: ...

    def create_first_draft_with_audit(
        self,
        revision: ManagedConfigurationRevision,
        audit: ConfigurationChangeAudit,
    ) -> ManagedConfigurationRevision: ...

    def get_revision(self, revision_id: str) -> ManagedConfigurationRevision | None: ...

    def list_revisions(self, *, limit: int = 100) -> tuple[ManagedConfigurationRevision, ...]: ...

    def update_revision(
        self, revision: ManagedConfigurationRevision, expected_version: int
    ) -> ManagedConfigurationRevision: ...

    def update_revision_with_audit(
        self,
        revision: ManagedConfigurationRevision,
        expected_version: int,
        audit: ConfigurationChangeAudit,
    ) -> ManagedConfigurationRevision: ...

    def get_active_revision(self) -> ManagedConfigurationRevision | None: ...

    def get_active_runtime_source(self) -> PublishedRuntimeSource | None: ...

    def has_managed_activation(self) -> bool: ...

    def last_known_active(self) -> dict[str, object] | None: ...

    def activate_revision(
        self,
        revision_id: str,
        expected_version: int,
        audit: ConfigurationChangeAudit,
    ) -> ManagedConfigurationRevision: ...

    def discard_revision(self, revision_id: str, audit: ConfigurationChangeAudit) -> None: ...

    def list_revision_audits(
        self, revision_id: str, *, limit: int = 50
    ) -> tuple[ConfigurationChangeAudit, ...]: ...

    def record_configuration_audit(self, audit: ConfigurationChangeAudit) -> None: ...

    def save_local_setup_check(
        self, evidence: LocalSetupCheckEvidence
    ) -> LocalSetupCheckEvidence: ...

    def get_local_setup_check(self, revision_id: str) -> LocalSetupCheckEvidence | None: ...

    def save_storage_setup_check(
        self, evidence: StorageSetupCheckEvidence
    ) -> StorageSetupCheckEvidence: ...

    def get_storage_setup_check(
        self, revision_id: str, storage_id: str
    ) -> StorageSetupCheckEvidence | None: ...

    def list_storage_setup_checks(
        self, revision_id: str, *, limit: int = 64
    ) -> tuple[StorageSetupCheckEvidence, ...]: ...

    def save_recognition_strategy_test(
        self, evidence: RecognitionStrategyTestEvidence
    ) -> RecognitionStrategyTestEvidence: ...

    def replace_recognition_strategy_test(
        self,
        evidence: RecognitionStrategyTestEvidence,
        *,
        expected_revision_version: int,
        expected_revision_digest: str,
        expected_tested_at: datetime,
    ) -> RecognitionStrategyTestEvidence: ...

    def get_recognition_strategy_test(
        self, revision_id: str
    ) -> RecognitionStrategyTestEvidence | None: ...

    def save_naming_preview(self, evidence: NamingPreviewEvidence) -> NamingPreviewEvidence: ...

    def get_naming_preview(self, revision_id: str) -> NamingPreviewEvidence | None: ...

    def save_classification_preview(
        self, evidence: ClassificationPreviewEvidence
    ) -> ClassificationPreviewEvidence: ...

    def get_classification_preview(
        self, revision_id: str
    ) -> ClassificationPreviewEvidence | None: ...

    def save_organize_authority(
        self, evidence: OrganizeAuthorityEvidence
    ) -> OrganizeAuthorityEvidence: ...

    def get_organize_authority(self, revision_id: str) -> OrganizeAuthorityEvidence | None: ...

    def save_destination_preview(
        self, evidence: DestinationPreviewEvidence
    ) -> DestinationPreviewEvidence: ...

    def get_destination_preview(self, revision_id: str) -> DestinationPreviewEvidence | None: ...

    def save_destination_precheck(
        self, evidence: DestinationPrecheckEvidence
    ) -> DestinationPrecheckEvidence: ...

    def get_destination_precheck(self, revision_id: str) -> DestinationPrecheckEvidence | None: ...


class StorageConfigurationValidator:
    ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
    ENV_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
    SECRET_FIELDS = {
        "token",
        "password",
        "secret",
        "access_key",
        "secret_key",
        "session_token",
        "authorization",
        "username",
        "cookie",
        "api_key",
        "accesskey",
        "secretkey",
        "sessiontoken",
    }
    MAX_NAME = 120
    MAX_ROOT = 4096
    MAX_OPTIONS_BYTES = 64 * 1024
    OPTION_FIELDS = {
        StorageConfigurationType.LOCAL: frozenset(),
        StorageConfigurationType.OPENLIST: frozenset(
            {
                "tokenEnv",
                "baseUrl",
                "connectTimeout",
                "requestTimeout",
                "maxConcurrency",
                "maxRetries",
                "pageSize",
            }
        ),
        StorageConfigurationType.SMB: frozenset(
            {
                "usernameEnv",
                "passwordEnv",
                "host",
                "share",
                "domain",
                "port",
                "connectTimeout",
                "operationTimeout",
                "maxConcurrency",
            }
        ),
        StorageConfigurationType.S3: frozenset(
            {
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
        ),
        StorageConfigurationType.R2: frozenset(
            {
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
        ),
        StorageConfigurationType.S3_COMPATIBLE: frozenset(
            {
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
        ),
    }
    OPTION_DEFAULTS = {
        StorageConfigurationType.OPENLIST: {
            "connectTimeout": 10,
            "requestTimeout": 60,
            "maxConcurrency": 4,
            "maxRetries": 2,
            "pageSize": 100,
        },
        StorageConfigurationType.SMB: {
            "port": 445,
            "connectTimeout": 30,
            "operationTimeout": 60,
            "maxConcurrency": 4,
        },
        StorageConfigurationType.S3: {
            "connectTimeout": 10,
            "requestTimeout": 60,
            "maxConcurrency": 4,
            "forcePathStyle": False,
            "maxRetries": 2,
            "pageSize": 1000,
            "multipartThreshold": 64 * 1024 * 1024,
            "multipartPartSize": 16 * 1024 * 1024,
        },
        StorageConfigurationType.R2: {
            "connectTimeout": 10,
            "requestTimeout": 60,
            "maxConcurrency": 4,
            "forcePathStyle": False,
            "maxRetries": 2,
            "pageSize": 1000,
            "multipartThreshold": 64 * 1024 * 1024,
            "multipartPartSize": 16 * 1024 * 1024,
        },
        StorageConfigurationType.S3_COMPATIBLE: {
            "connectTimeout": 10,
            "requestTimeout": 60,
            "maxConcurrency": 4,
            "forcePathStyle": False,
            "maxRetries": 2,
            "pageSize": 1000,
            "multipartThreshold": 64 * 1024 * 1024,
            "multipartPartSize": 16 * 1024 * 1024,
        },
    }

    @classmethod
    def validate(cls, value: ManagedStorageConfiguration) -> ManagedStorageConfiguration:
        storage_id = cls._identifier(value.storage_id, "Storage ID")
        name = cls._text(value.name, "Storage name", cls.MAX_NAME)
        root_path = value.root_path
        if not isinstance(root_path, str) or "\x00" in root_path:
            raise ValueError("Storage rootPath must be a string without NUL")
        if len(root_path) > cls.MAX_ROOT:
            raise ValueError("Storage rootPath must be at most 4096 characters")
        if not isinstance(value.read_only, bool):
            raise ValueError("Storage readOnly must be boolean")
        if not isinstance(value.enabled, bool):
            raise ValueError("Storage enabled must be boolean")
        if (
            isinstance(value.version, bool)
            or not isinstance(value.version, int)
            or value.version < 1
        ):
            raise ValueError("Storage version must be a positive integer")
        storage_type = cls._storage_type(value.storage_type)
        options = cls._options(value.options, storage_type)
        if storage_type is StorageConfigurationType.LOCAL:
            if not root_path:
                raise ValueError("Local Storage rootPath must be non-empty")
        elif storage_type in {
            StorageConfigurationType.SMB,
            StorageConfigurationType.S3,
            StorageConfigurationType.R2,
            StorageConfigurationType.S3_COMPATIBLE,
        }:
            cls._validate_remote_root(root_path)
        if storage_type is StorageConfigurationType.OPENLIST:
            cls._env(options, "tokenEnv")
            cls._absolute_http_url(options, "baseUrl", required=True)
            cls._positive_number(options, "connectTimeout")
            cls._positive_number(options, "requestTimeout")
            cls._positive_integer(options, "maxConcurrency")
            cls._nonnegative_integer(options, "maxRetries")
            cls._positive_integer(options, "pageSize")
        elif storage_type is StorageConfigurationType.SMB:
            cls._env(options, "usernameEnv")
            cls._env(options, "passwordEnv")
            cls._required_text(options, "host", 255)
            cls._required_text(options, "share", 255)
            cls._optional_text(options, "domain", 255)
            cls._port(options)
            cls._positive_number(options, "connectTimeout")
            cls._positive_number(options, "operationTimeout")
            cls._positive_integer(options, "maxConcurrency")
        elif storage_type in {
            StorageConfigurationType.S3,
            StorageConfigurationType.R2,
            StorageConfigurationType.S3_COMPATIBLE,
        }:
            cls._env(options, "accessKeyEnv")
            cls._env(options, "secretKeyEnv")
            cls._env(options, "sessionTokenEnv", required=False)
            bucket = cls._required_text(options, "bucket", 63)
            if "/" in bucket or bucket.startswith("s3:"):
                raise ValueError("Storage bucket must be a bucket name")
            endpoint = cls._absolute_http_url(options, "endpoint", required=False)
            if storage_type is not StorageConfigurationType.S3 and not endpoint:
                raise ValueError("R2 and S3-compatible Storage require an endpoint")
            cls._optional_text(options, "region", 128)
            cls._boolean(options, "forcePathStyle")
            cls._positive_number(options, "connectTimeout")
            cls._positive_number(options, "requestTimeout")
            cls._positive_integer(options, "maxConcurrency")
            cls._nonnegative_integer(options, "maxRetries")
            cls._positive_integer(options, "pageSize")
            cls._positive_integer(options, "multipartThreshold")
            cls._positive_integer(options, "multipartPartSize", minimum=5 * 1024 * 1024)

        return replace(
            value,
            storage_id=storage_id,
            storage_type=storage_type,
            name=name,
            root_path=root_path,
            options=options,
        )

    @staticmethod
    def _identifier(value: object, label: str) -> str:
        pattern = StorageConfigurationValidator.ID_PATTERN
        if not isinstance(value, str) or not pattern.fullmatch(value):
            raise ValueError(f"{label} must match [a-z0-9][a-z0-9_-] and be at most 64 characters")
        return value

    @staticmethod
    def _text(value: object, label: str, maximum: int) -> str:
        if not isinstance(value, str) or not value.strip() or len(value) > maximum:
            raise ValueError(f"{label} must be a non-empty string of at most {maximum} characters")
        if any(character in value for character in ("\r", "\n", "\x00")):
            raise ValueError(f"{label} must not contain control characters")
        return value

    @staticmethod
    def _storage_type(value: object) -> StorageConfigurationType:
        if isinstance(value, StorageConfigurationType):
            return value
        if not isinstance(value, str):
            raise ValueError("Storage type must be a supported string")
        try:
            return StorageConfigurationType(value.lower())
        except ValueError as error:
            supported = ", ".join(item.value for item in StorageConfigurationType)
            raise ValueError(f"unsupported Storage type; expected one of {supported}") from error

    @classmethod
    def _options(
        cls,
        value: object,
        storage_type: StorageConfigurationType,
    ) -> dict[str, Any]:
        if value is None:
            value = {}
        if not isinstance(value, dict):
            raise ValueError("Storage options must be an object")
        for key in value:
            if not isinstance(key, str) or not key or len(key) > 128:
                raise ValueError(
                    "Storage option names must be non-empty strings of at most 128 characters"
                )
            if key.lower() in cls.SECRET_FIELDS:
                raise ValueError(
                    f"literal Storage secret field {key!r} is forbidden; use Env fields"
                )
        allowed = cls.OPTION_FIELDS[storage_type]
        if unknown := set(value).difference(allowed):
            raise ValueError(
                f"Storage {storage_type.value} contains unsupported option {sorted(unknown)[0]!r}"
            )
        cls._validate_json_value(value, "Storage options")
        encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
        if len(encoded.encode("utf-8")) > cls.MAX_OPTIONS_BYTES:
            raise ValueError("Storage options must be at most 65536 bytes")
        normalized = copy.deepcopy(cls.OPTION_DEFAULTS.get(storage_type, {}))
        normalized.update(copy.deepcopy(value))
        return normalized

    @classmethod
    def _validate_json_value(cls, value: object, label: str) -> None:
        if value is None or isinstance(value, bool | str):
            if isinstance(value, str) and ("\x00" in value or len(value) > 4096):
                raise ValueError(f"{label} strings must be non-NUL and at most 4096 characters")
            return
        if isinstance(value, int):
            return
        if isinstance(value, float):
            if not math.isfinite(value):
                raise ValueError(f"{label} numbers must be finite")
            return
        if isinstance(value, list):
            if len(value) > 256:
                raise ValueError(f"{label} arrays must contain at most 256 values")
            for item in value:
                cls._validate_json_value(item, label)
            return
        if isinstance(value, dict):
            if len(value) > 256:
                raise ValueError(f"{label} objects must contain at most 256 fields")
            for key, item in value.items():
                if not isinstance(key, str) or not key or len(key) > 128:
                    raise ValueError(f"{label} object names must be bounded strings")
                if key.lower() in cls.SECRET_FIELDS:
                    raise ValueError(
                        f"literal Storage secret field {key!r} is forbidden; use Env fields"
                    )
                cls._validate_json_value(item, label)
            return
        raise ValueError(f"{label} must contain only JSON-compatible values")

    @staticmethod
    def _validate_remote_root(value: str) -> None:
        from posixpath import normpath

        normalized = normpath(value or ".")
        if (
            value.startswith(("/", "\\"))
            or "\\" in value
            or normalized == ".."
            or normalized.startswith("../")
        ):
            raise ValueError("remote Storage rootPath must be a safe relative path")

    @staticmethod
    def _absolute_http_url(
        options: dict[str, Any],
        key: str,
        *,
        required: bool,
    ) -> str | None:
        value = options.get(key)
        if value is None:
            if required:
                raise ValueError(f"Storage {key} is required")
            return None
        if not isinstance(value, str) or len(value) > 2048 or "\x00" in value:
            raise ValueError(f"Storage {key} must be a bounded URL string")
        parsed = urlparse(value)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError(f"Storage {key} must be an absolute HTTP(S) URL")
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError(f"Storage {key} must not contain credentials, query, or fragment")
        return value

    @classmethod
    def _env(cls, options: dict[str, Any], key: str, *, required: bool = True) -> str | None:
        value = options.get(key)
        if value is None and not required:
            return None
        if not isinstance(value, str) or not cls.ENV_PATTERN.fullmatch(value):
            raise ValueError(f"Storage {key} must be a valid environment variable name")
        return value

    @staticmethod
    def _required_text(options: dict[str, Any], key: str, maximum: int) -> str:
        value = options.get(key)
        if not isinstance(value, str) or not value or len(value) > maximum or "\x00" in value:
            raise ValueError(f"Storage {key} must be a non-empty bounded string")
        return value

    @staticmethod
    def _optional_text(options: dict[str, Any], key: str, maximum: int) -> str | None:
        value = options.get(key)
        if value is None:
            return None
        if not isinstance(value, str) or len(value) > maximum or "\x00" in value:
            raise ValueError(f"Storage {key} must be a bounded string")
        return value

    @staticmethod
    def _boolean(options: dict[str, Any], key: str, *, default: object = None) -> object:
        if key not in options:
            return default
        if not isinstance(options[key], bool):
            raise ValueError(f"Storage {key} must be boolean")
        return options[key]

    @staticmethod
    def _positive_number(options: dict[str, Any], key: str, *, default: object = None) -> object:
        if key not in options:
            return default
        value = options[key]
        if isinstance(value, bool) or not isinstance(value, int | float) or value <= 0:
            raise ValueError(f"Storage {key} must be a positive number")
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError(f"Storage {key} must be a positive number")
        return value

    @classmethod
    def _positive_integer(
        cls,
        options: dict[str, Any],
        key: str,
        *,
        default: object = None,
        minimum: int = 1,
    ) -> object:
        if key not in options:
            return default
        value = options[key]
        if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
            raise ValueError(f"Storage {key} must be an integer of at least {minimum}")
        return value

    @classmethod
    def _nonnegative_integer(cls, options: dict[str, Any], key: str) -> object:
        if key not in options:
            return None
        value = options[key]
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError(f"Storage {key} must be a non-negative integer")
        return value

    @classmethod
    def _port(cls, options: dict[str, Any]) -> object:
        if "port" not in options:
            return None
        value = cls._positive_integer(options, "port")
        assert isinstance(value, int)
        if value > 65535:
            raise ValueError("Storage port must be between 1 and 65535")
        return value


def validate_storage_configuration(
    value: ManagedStorageConfiguration,
) -> ManagedStorageConfiguration:
    return StorageConfigurationValidator.validate(value)


def validate_configuration_object_id(value: str) -> str:
    return StorageConfigurationValidator._identifier(value, "Configuration object ID")


class ConfigurationManagementRepository(Protocol):
    def list_references(self, kind: ConfigurationObjectKind, object_id: str) -> int: ...
    def audit_change(self, audit: ConfigurationChangeAudit) -> None: ...
