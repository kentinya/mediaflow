"""HTTP failure responses for checked configuration and Active runtime reads."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.automation_settings import AutomationSettingsPublicationError
from mediaflow.application.configuration_objects import (
    WebhookDefinitionRemoved,
    WebhookIdentifierInUse,
)
from mediaflow.application.system_settings import SystemSettingsValidationError
from mediaflow.domain.automation_settings import AutomationEngineSettingsError
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationActivationConflict,
    ConfigurationFirstDraftConflict,
    ConfigurationObjectKind,
    ConfigurationObjectReferenced,
    ConfigurationVersionConflict,
    ResourceLibrarySaveError,
    RulesWorkspaceSaveError,
    RuntimeConfigurationNotConfigured,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.package_exchange import PackageExchangeError
from mediaflow.interfaces.api_audit import AuditOutcome
from mediaflow.interfaces.api_http import error_response


def configuration_error_response(
    error: Exception,
    start_response: Callable,
    *,
    path: str,
    method: str,
    audit: AuditOutcome,
) -> list[bytes] | None:
    if isinstance(error, (AutomationSettingsPublicationError, ResourceLibrarySaveError)):
        if isinstance(error, AutomationSettingsPublicationError):
            action = "automation-engine-settings"
        elif isinstance(error, AutomationDefinitionSaveError):
            action = "automation-definition-save"
        elif isinstance(error, RulesWorkspaceSaveError):
            action = "rules-workspace-save"
        else:
            action = "resource-library-save"
        audit(action, "conflict" if error.status < 500 else "error", error.status)
        return error_response(
            start_response,
            error.status,
            error.code,
            str(error),
            details=error.details,
        )
    if isinstance(error, AutomationEngineSettingsError):
        audit("automation-engine-settings", "validation_failed", 422)
        return error_response(
            start_response,
            422,
            error.code,
            str(error),
            details={
                **error.as_detail(),
                "durableState": "active_unchanged",
                "sideEffects": "none",
                "retrySafe": True,
            },
        )
    if isinstance(error, ConfigurationActivationConflict):
        audit("configuration", "conflict", 409)
        is_library_save = _is_page_local_save(path, method)
        is_document_publish = method == "POST" and path in {
            "/api/configuration/publish",
            "/api/configuration/packages",
        }
        details = {
            key: value
            for key, value in {
                "revisionId": error.revision_id,
                "currentRevisionId": error.current_revision_id,
                "currentVersion": error.current_version,
                "currentDigest": error.current_digest,
                "durableState": (
                    "active_winner_preserved"
                    if (is_library_save or is_document_publish) and error.current_revision_id
                    else (
                        "draft_preserved_active_unchanged"
                        if error.current_revision_id
                        else "draft_preserved"
                    )
                ),
                "candidateState": (
                    "not_published" if is_library_save or is_document_publish else None
                ),
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": (
                    error.next_action
                    or "refresh the current Active/Draft, review the diff, and revalidate"
                ),
            }.items()
            if value is not None
        }
        return error_response(
            start_response,
            409,
            "configuration_conflict",
            str(error),
            details=details,
        )
    if isinstance(error, ConfigurationFirstDraftConflict):
        audit("configuration-first-draft", "conflict", 409)
        existing = error.revision.summary() if error.revision is not None else None
        details = {
            key: value
            for key, value in {
                "revisionId": error.revision_id,
                "version": error.version,
                "digest": error.digest,
                "existingRevision": existing,
                "durableState": error.durable_state,
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": error.next_action,
                "resumeAction": (
                    {
                        "method": "GET",
                        "path": (f"/api/configuration/revisions/{error.revision_id}"),
                    }
                    if error.revision_id
                    else None
                ),
            }.items()
            if value is not None
        }
        return error_response(
            start_response,
            409,
            "configuration_first_draft_conflict",
            str(error),
            details=details,
        )
    if isinstance(error, ConfigurationVersionConflict):
        audit("configuration", "conflict", 409)
        is_library_save = _is_page_local_save(path, method)
        details = {
            key: value
            for key, value in {
                "revisionId": error.revision_id,
                "currentVersion": error.current_version,
                "currentDigest": error.current_digest,
                "durableState": (
                    "active_winner_preserved"
                    if is_library_save and error.current_version is not None
                    else error.durable_state or "draft_preserved"
                ),
                "candidateState": ("not_published" if is_library_save else None),
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": error.next_action
                or "refresh the Draft, review the current version, and edit again",
            }.items()
            if value is not None
        }
        return error_response(
            start_response,
            409,
            "configuration_version_conflict",
            str(error),
            details=details,
        )
    if isinstance(error, WebhookDefinitionRemoved):
        # The submitted form named a definition that left the exact Active
        # it was read from. Nothing was written and the served Active is
        # intact, so the card can say this request saved nothing.
        audit("configuration", "conflict", 409)
        return error_response(
            start_response,
            409,
            "webhook_definition_not_found",
            str(error),
            details={
                "durableState": "active_preserved",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": "read the current Webhook list; this form was not saved",
            },
        )
    if isinstance(error, WebhookIdentifierInUse):
        audit("configuration", "conflict", 409)
        return error_response(
            start_response,
            409,
            "webhook_id_already_exists",
            str(error),
            details={
                "field": "id",
                "durableState": "active_preserved",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": "请更换标识符，再保存。",
            },
        )
    if isinstance(error, RuntimeConfigurationNotConfigured):
        audit("runtime-admission", "denied", 503)
        is_library_save = _is_page_local_save(path, method)
        return error_response(
            start_response,
            503,
            "runtime_not_configured",
            str(error),
            details={
                "managementReady": True,
                "setupRequired": True,
                "runtimeConfigured": False,
                "workflowAvailable": False,
                "durableState": (
                    "no_active_configuration" if is_library_save else "no_workflow_work_created"
                ),
                "candidateState": "not_saved" if is_library_save else None,
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": (
                    "create or resume the first setup Draft, complete guided setup, "
                    "validate it, and activate it"
                ),
            },
        )
    if isinstance(error, SystemSettingsValidationError):
        audit("system-settings", "validation_failed", 422)
        return error_response(
            start_response,
            422,
            "system_settings_invalid",
            str(error),
            details={
                "errors": error.errors,
                "durableState": "active_preserved",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": "correct invalid settings values and submit again",
            },
        )
    if isinstance(error, ConfigurationObjectReferenced):
        audit("configuration", "conflict", 409)
        media_library_disable = (
            method == "PUT"
            and path.startswith("/api/media-libraries/")
            and error.kind is ConfigurationObjectKind.MEDIA_LIBRARY
        )
        return error_response(
            start_response,
            409,
            "configuration_object_referenced",
            str(error),
            details={
                "objectKind": error.kind.value,
                "objectId": error.object_id,
                "referenceCount": error.reference_count,
                "references": list(error.references),
                "referenceItems": [item.document() for item in error.reference_items],
                "referenceEvidence": (
                    error.reference_evidence.document()
                    if error.reference_evidence is not None
                    else {
                        "total": error.reference_count,
                        "items": [{"label": label} for label in error.references],
                        "truncated": error.references_truncated,
                    }
                ),
                "referencesTruncated": error.references_truncated,
                "durableState": "active_preserved" if media_library_disable else "draft_preserved",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": (
                    "update the enabled recognition configurations or keep the library enabled"
                    if media_library_disable
                    else "update the references or cancel deletion"
                ),
            },
        )
    if isinstance(error, RuntimeSnapshotUnavailable):
        audit("configuration", "error", 503)
        is_library_save = _is_page_local_save(path, method)
        active_unavailable_state = (
            "no_active_configuration"
            if is_library_save and error.reason == "active_missing"
            else "managed_active_unavailable"
        )
        next_action = (
            (
                "activate a valid managed configuration, then retry Save"
                if error.reason == "active_missing"
                else "repair or replace the unavailable Active configuration, then retry Save"
            )
            if is_library_save
            else (
                "read configuration status and apply an explicit full replacement"
                if method == "POST" and path == "/api/configuration/publish"
                else "inspect configuration status and stage a replacement Draft"
            )
        )
        details = {
            key: value
            for key, value in {
                "revisionId": error.revision_id,
                "version": error.version,
                "digest": error.digest,
                "reason": error.reason,
                "durableState": active_unavailable_state,
                "candidateState": "not_saved" if is_library_save else None,
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": next_action,
            }.items()
            if value is not None
        }
        return error_response(
            start_response,
            503,
            "configuration_unavailable",
            str(error),
            details=details,
        )
    if isinstance(error, PackageExchangeError):
        audit("package-exchange", "denied" if error.status < 500 else "error", error.status)
        return error_response(
            start_response,
            error.status,
            error.code,
            error.message,
            details=error.document(),
        )
    return None


def _is_page_local_save(path: str, method: str) -> bool:
    """Whether the request is a page-local checked Save command.

    The Files ResourceLibrary, MediaLibrary and Storage workspace saves
    capture the save-time Active, run the checked admission gates and
    publish one atomic successor, so their conflict/unavailable failures
    report the candidate truthfully (`not_published` / `not_saved`) instead
    of a generic Draft-only state.  The V2 rules-workspace object commands
    are the same class of page-local publication intent, so they report it
    the same way.
    """

    if path in (
        "/api/resource-libraries",
        "/api/media-libraries",
        "/api/storages",
    ):
        return method == "POST"
    if method in {"POST", "PUT", "DELETE"} and path.startswith("/api/operations/rules/objects/"):
        return True
    if path.startswith("/api/operations/automation/definitions"):
        return method in {"POST", "PUT", "DELETE"} and not path.endswith("schedule-preview")
    return method == "PUT" and path.startswith("/api/storages/")
