"""Translate uncaught application failures into the API's bounded HTTP responses."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime

from mediaflow.application.automation_execution_authority import AutomationExecutionIntentError
from mediaflow.application.configuration_objects import CandidateValidationFailed
from mediaflow.application.configuration_snapshot import InvalidWebhookSecretReference
from mediaflow.application.notification_delivery import NotificationDeliveryService
from mediaflow.application.operations_lifecycle import OperationsLifecycleConflict
from mediaflow.application.storage_browser import StorageBrowserError
from mediaflow.application.task_item_recovery import TaskItemRecoveryError
from mediaflow.domain.api_tokens import ApiTokenAdmissionError
from mediaflow.domain.automation import AutomationQueueFull
from mediaflow.domain.explore import ExploreError, ExploreErrorCode
from mediaflow.domain.input_validation import InputIssue, InputValidationError
from mediaflow.domain.manual_organize import ManualIntentError
from mediaflow.domain.notification import NotificationDeliveryConflict, WebhookFieldError
from mediaflow.domain.recovery import RecoveryAdmissionError, RecoveryAdmissionReason
from mediaflow.interfaces.api_audit import AuditOutcome, audit_route
from mediaflow.interfaces.api_http import (
    ApiPermissionDenied,
    error_response,
    invalid_request_message,
)
from mediaflow.interfaces.automation_inventory import AutomationInventoryCursorStale
from mediaflow.interfaces.configuration_error_responses import configuration_error_response

# One normalized HTTP status per Explore failure category. Upstream TMDB
# 401/403 surface as their own HTTP status with a ``provider_*`` body code, so
# a client can distinguish them from this API's own ``unauthorized``/
# ``forbidden`` answers and never clears the connected principal on an
# upstream credential failure.
_EXPLORE_HTTP_STATUS: dict[ExploreErrorCode, int] = {
    ExploreErrorCode.INVALID_REQUEST: 400,
    ExploreErrorCode.NOT_FOUND: 404,
    ExploreErrorCode.PROVIDER_AUTHENTICATION: 401,
    ExploreErrorCode.PROVIDER_PERMISSION: 403,
    ExploreErrorCode.PROVIDER_RATE_LIMITED: 429,
    ExploreErrorCode.PROVIDER_TIMEOUT: 504,
    ExploreErrorCode.PROVIDER_UNAVAILABLE: 502,
    ExploreErrorCode.PROVIDER_MALFORMED: 502,
    ExploreErrorCode.PROVIDER_NOT_CONFIGURED: 503,
}
#: Read-only Explore failures where repeating the identical request is a
#: useful, safe recovery without any operator configuration change.
_EXPLORE_RETRYABLE: frozenset[ExploreErrorCode] = frozenset(
    {
        ExploreErrorCode.PROVIDER_RATE_LIMITED,
        ExploreErrorCode.PROVIDER_TIMEOUT,
        ExploreErrorCode.PROVIDER_UNAVAILABLE,
        ExploreErrorCode.PROVIDER_MALFORMED,
    }
)

_WEBHOOK_FIELD_GUIDANCE = {
    "url": "use an HTTPS Webhook URL with a hostname and without credentials, query or fragment",
    "secretEnv": "Webhook secretEnv must be a valid environment variable name",
    "events": "choose a non-empty list of distinct supported Webhook events",
    "timeoutSeconds": "Webhook timeoutSeconds must be a bounded positive number",
    "maxAttempts": "Webhook maxAttempts must be a bounded positive integer",
    "baseRetrySeconds": "Webhook baseRetrySeconds must be a bounded positive number",
    "maxRetrySeconds": (
        "Webhook maxRetrySeconds must be a bounded positive number at least baseRetrySeconds"
    ),
}


def _invalid_request(error: ValueError, path: str) -> tuple[str, dict[str, object] | None]:
    if isinstance(error, InputValidationError) and error.issue is InputIssue.RETIRED_SYSTEM_PATHS:
        return error.issue.value, {"reason": error.issue.name.lower()}
    if isinstance(error, InvalidWebhookSecretReference):
        return _WEBHOOK_FIELD_GUIDANCE["secretEnv"], {
            "objectKind": "Webhook",
            "field": "secretEnv",
            "reason": "invalid_environment_variable_name",
        }
    if isinstance(error, WebhookFieldError) and error.field in _WEBHOOK_FIELD_GUIDANCE:
        return _WEBHOOK_FIELD_GUIDANCE[error.field], {"field": error.field}
    if isinstance(error, CandidateValidationFailed) and "/objects/webhooks" in path:
        return "the Webhook candidate failed configuration validation", {
            "objectKind": "Webhook",
            "reason": "candidate_validation_failed",
        }
    return invalid_request_message(error), None


def api_error_response(
    error: Exception,
    start_response: Callable,
    *,
    path: str,
    method: str,
    audit: AuditOutcome,
    notification_deliveries: NotificationDeliveryService,
    delivery_lease_seconds: Callable[[], float],
) -> list[bytes]:
    if isinstance(error, ApiTokenAdmissionError):
        audit("admission", "denied", error.status)
        route = audit_route(path)
        next_action = "use a current credential with permission and review the work"
        if route.endswith("/recovery/continue"):
            next_action = "use a current credential with permission to continue this same item"
        elif route in {
            "/api/operations/organize/discoveries/{id}/analyze",
            "/api/operations/organize/intents/{id}/previews",
        }:
            next_action = (
                "use a current credential with permission to continue analysis "
                "of this same organizing work"
            )
        return error_response(
            start_response,
            error.status,
            error.code,
            str(error),
            details={
                "durableState": "no_new_work_admitted",
                "sideEffects": "none",
                "nextAction": next_action,
            },
        )
    if isinstance(error, ApiPermissionDenied):
        audit("permission", "denied", 403)
        return error_response(start_response, 403, "forbidden", str(error))
    if isinstance(error, AutomationExecutionIntentError):
        audit(
            "automation-execution-intent",
            "denied" if error.status < 500 else "error",
            error.status,
        )
        details = {
            "durableState": error.durable_state,
            "sideEffects": "none",
            "retrySafe": error.retry_safe,
            "nextAction": error.next_action,
            **error.details,
        }
        return error_response(
            start_response,
            error.status,
            error.code,
            str(error),
            details=details,
        )
    if isinstance(error, RecoveryAdmissionError):
        reason = error.reason
        status = (
            404
            if reason
            in {
                RecoveryAdmissionReason.UNKNOWN_ITEM,
                RecoveryAdmissionReason.ITEM_TASK_MISMATCH,
            }
            else 503
            if reason is RecoveryAdmissionReason.SNAPSHOT_UNAVAILABLE
            else 403
            if reason is RecoveryAdmissionReason.INSUFFICIENT_AUTHORITY
            else 400
            if reason
            in {
                RecoveryAdmissionReason.INVALID_INPUT,
                RecoveryAdmissionReason.INVALID_ACTION,
                RecoveryAdmissionReason.INVALID_VERSION,
            }
            else 409
        )
        not_found = reason in {
            RecoveryAdmissionReason.UNKNOWN_ITEM,
            RecoveryAdmissionReason.ITEM_TASK_MISMATCH,
        }
        details: dict[str, object] = {"sideEffects": "none"}
        if not not_found:
            details["reason"] = reason.value
        if error.current_checkpoint_version and not not_found:
            details["currentCheckpointVersion"] = error.current_checkpoint_version
        if error.existing_request is not None and not not_found:
            details["existingRequest"] = error.existing_request.document()
            details["nextAction"] = error.existing_request.next_action
        audit("recovery-admission", "denied", status)
        return error_response(
            start_response,
            status,
            "not_found" if not_found else "recovery_admission_rejected",
            "TaskItem was not found" if not_found else "recovery request was not admitted",
            details=details,
        )
    if isinstance(error, AutomationQueueFull):
        audit("request", "denied", 409)
        return error_response(
            start_response,
            409,
            "queue_full",
            str(error),
            details={
                "durableState": "no new Task or continuation was admitted",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": (
                    "wait for an active Task to finish, then submit the same request again"
                ),
            },
        )
    configuration_response = configuration_error_response(
        error, start_response, path=path, method=method, audit=audit
    )
    if configuration_response is not None:
        return configuration_response
    if isinstance(error, NotificationDeliveryConflict):
        audit("notification-recovery", "denied", 409)
        details: dict[str, object] = {
            "deliveryId": (error.delivery.delivery_id if error.delivery is not None else None),
            "action": error.action,
            "durableState": "delivery_preserved_no_change",
            "sideEffects": "none",
            "retrySafe": True,
            "nextAction": (
                "reload the delivery and inspect its current durable state before "
                "choosing a recovery action"
            ),
        }
        if error.delivery is not None:
            details["delivery"] = notification_deliveries.delivery_document(
                error.delivery,
                now=datetime.now(UTC),
                lease_seconds=delivery_lease_seconds(),
            )
        return error_response(
            start_response,
            409,
            "notification_delivery_conflict",
            str(error),
            details=details,
        )
    if isinstance(error, ManualIntentError):
        audit(
            "manual-intent",
            "conflict" if error.status == 409 else "denied" if error.status < 500 else "error",
            error.status,
        )
        details = {"sideEffects": "none", **error.details}
        if error.next_action:
            details.setdefault("nextAction", error.next_action)
        return error_response(start_response, error.status, error.code, str(error), details=details)
    if isinstance(error, StorageBrowserError):
        audit("storage-browser", "denied" if error.status < 500 else "error", error.status)
        return error_response(
            start_response,
            error.status,
            error.code,
            error.message,
            details=error.details,
        )
    if isinstance(error, LookupError):
        audit("request", "error", 404)
        return error_response(start_response, 404, "not_found", "requested resource was not found")
    if isinstance(error, OperationsLifecycleConflict):
        audit("operations-lifecycle", "conflict", 409)
        return error_response(
            start_response,
            409,
            "lifecycle_conflict",
            str(error),
            details=error.document(),
        )
    if isinstance(error, TaskItemRecoveryError):
        audit(
            "task-item-recovery",
            "conflict" if error.status == 409 else "error" if error.status >= 500 else "denied",
            error.status,
        )
        return error_response(
            start_response,
            error.status,
            error.code,
            str(error),
            details={"sideEffects": "none", "nextAction": error.next_action},
        )
    if isinstance(error, AutomationInventoryCursorStale):
        # A bounded page whose exact boundary definition left the submitted
        # population is a recoverable stale read, not a malformed request:
        # the operator gets the truthful condition and a refresh action.
        audit("request", "error", 409)
        return error_response(
            start_response,
            409,
            "stale_page",
            "the Automation inventory changed since this page was read",
            details={
                "durableState": "inventory_changed_under_cursor",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": (
                    "refresh the Automation inventory to read the current page "
                    "boundary; no work, Draft or grant was created"
                ),
            },
        )
    if isinstance(error, ExploreError):
        # One normalized, secret-free Explore outcome: an invalid query, a
        # genuinely missing title or one bounded upstream failure family,
        # each with its durable state (nothing changed), retry posture and
        # explicit next action. Upstream 401/403 keep their HTTP status but
        # carry a ``provider_*`` body code and no local auth challenge, so
        # a client never confuses them with this API rejecting the caller.
        status = _EXPLORE_HTTP_STATUS[error.code]
        audit("explore-read", "denied" if status < 500 else "error", status)
        details: dict[str, object] = {
            "sideEffects": "none",
            "retrySafe": error.code in _EXPLORE_RETRYABLE,
        }
        if error.next_action is not None:
            details["nextAction"] = error.next_action
        return error_response(
            start_response,
            status,
            error.code.value,
            error.message,
            details=details,
            challenge=error.code is not ExploreErrorCode.PROVIDER_AUTHENTICATION,
        )
    if isinstance(error, ValueError):
        audit("request", "denied", 400)
        message, details = _invalid_request(error, path)
        return error_response(start_response, 400, "invalid_request", message, details=details)
    # One bounded, secret-free diagnostic only: the operator-facing JSON
    # error and the durable audit row already carry the request identity
    # and the exact route.  The raw exception chain may contain
    # credential-shaped content, so it is never written to any log or
    # stream (AGENTS logging invariant, REQ-LOG-003).
    audit("request", "error", 500)
    return error_response(
        start_response, 500, "internal_error", "request failed (details redacted)"
    )
