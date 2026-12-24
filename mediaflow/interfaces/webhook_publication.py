"""Bind Webhook publication and refusal receipts to the submitted command."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.configuration_objects import (
    CandidateValidationFailed,
    WebhookDefinitionRemoved,
    WebhookIdentifierInUse,
)
from mediaflow.application.system_settings import SystemSettingsService
from mediaflow.domain.configuration_management import (
    ConfigurationActivationConflict,
    ConfigurationObjectKind,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ResourceLibrarySaveError,
)
from mediaflow.domain.notification import WebhookFieldError
from mediaflow.domain.security import ResolvedApiPrincipal


class WebhookPublication:
    def __init__(
        self,
        publish_configuration: Callable[..., ManagedConfigurationRevision],
        system_settings: SystemSettingsService | None,
    ) -> None:
        self._publish_configuration = publish_configuration
        self._system_settings = system_settings

    def publish_form(
        self,
        *,
        submission_id: str | None,
        target_id: str | None,
        actor: str,
        action: str,
        object_id: str | None,
        expected_version: int,
        source_revision_id: str,
        receipt_action: str | None = None,
        **kwargs,
    ) -> ManagedConfigurationRevision:
        receipt_action = receipt_action or (
            "copy" if action == "copy" else "guided_update" if object_id else "guided_create"
        )
        context = {
            "submissionId": submission_id,
            "baselineRevisionId": source_revision_id,
            "baselineVersion": expected_version,
        }
        rolled_back = False
        prepared = False

        def record_prepared() -> None:
            nonlocal prepared
            prepared = True

        def record_rollback() -> None:
            nonlocal rolled_back
            rolled_back = True

        try:
            return self._publish_configuration(
                ConfigurationObjectKind.WEBHOOK_DEFINITION,
                actor=actor,
                action=action,
                object_id=object_id,
                expected_version=expected_version,
                source_revision_id=source_revision_id,
                audit_metadata=context if submission_id is not None else None,
                on_prepared=record_prepared,
                on_rollback=record_rollback,
                **kwargs,
            )
        except Exception as error:
            if rolled_back:
                refusal = ResourceLibrarySaveError(
                    "webhook_persistence_failed",
                    "the Webhook publication was rolled back",
                    status=503,
                    durable_state="active_preserved",
                    side_effects="none",
                    next_action="restore configuration database writes, then read Active",
                )
            elif (
                isinstance(error, ResourceLibrarySaveError)
                and error.code == "resource_library_runtime_failed"
            ):
                refusal = ResourceLibrarySaveError(
                    "webhook_runtime_failed",
                    "the Webhook candidate could not be bound to the runtime",
                    status=503,
                    durable_state="active_preserved",
                    side_effects="none",
                    next_action="restore configuration runtime readiness, then read Active",
                )
            else:
                refusal = error

            if isinstance(refusal, ResourceLibrarySaveError):
                code = refusal.code
            elif isinstance(error, WebhookDefinitionRemoved):
                code = "webhook_definition_not_found"
            elif isinstance(error, LookupError):
                # The selected definition left the exact Active this command was
                # submitted against. Nothing was written, and the operator needs
                # this request's own durable answer instead of a silent 404.
                code = "webhook_definition_not_found"
            elif isinstance(error, WebhookIdentifierInUse):
                code = "webhook_id_already_exists"
            elif isinstance(error, (ConfigurationActivationConflict, ConfigurationVersionConflict)):
                code = "configuration_version_conflict"
            elif isinstance(error, ValueError) and not prepared:
                code = "invalid_request"
            else:
                code = None
            if (
                code is not None
                and submission_id is not None
                and target_id is not None
                and self._system_settings is not None
            ):
                self._system_settings.record_submission_outcome(
                    actor=actor,
                    submission_id=submission_id,
                    stage="publish",
                    next_action="review the reported condition before saving again",
                    kind=ConfigurationObjectKind.WEBHOOK_DEFINITION.value,
                    object_id=target_id,
                    action=receipt_action,
                    extra={
                        **context,
                        "sourceId": object_id if action == "copy" else None,
                        "code": code,
                        **(
                            {"field": error.field}
                            if code == "invalid_request" and isinstance(error, WebhookFieldError)
                            else {}
                        ),
                        **(
                            {"reason": "candidate_validation_failed"}
                            if isinstance(error, CandidateValidationFailed)
                            else {}
                        ),
                    },
                )
            if refusal is not error:
                raise refusal from error
            if code is None and isinstance(error, ValueError):
                raise RuntimeError("Webhook publication outcome is unconfirmed") from error
            raise

    def publish_object(
        self,
        *,
        document: dict,
        expected: int,
        value: dict | None,
        source_revision_id: str,
        principal: ResolvedApiPrincipal,
        webhook_id: str,
        action: str,
        delete: bool = False,
    ) -> tuple[ManagedConfigurationRevision, str | None]:
        """Publish one Webhook command and retain its exact submission outcome.

        ``action`` is the configuration command this call performs (``save``,
        ``enable``, ``disable`` or ``remove``); the receipt action recorded
        beside the retained request identity names the operator action the
        browser submitted, so a lost reply is only ever reconciled against the
        same operator, object and action.
        """

        submission_id = document.get("submissionId")
        if submission_id is not None and (
            not isinstance(submission_id, str) or not submission_id.strip()
        ):
            raise ValueError("submissionId must be a non-empty string")
        # Only a form command submits replacement values. Enable, disable and
        # delete compose their candidate from the stored definition, and the
        # removal command reports no published object back at all.
        receipt_action = {
            "create": "guided_create",
            "save": "guided_update",
            "enable": "enable",
            "disable": "disable",
            "remove": "guided_delete",
        }[action]
        revision = self.publish_form(
            object_id=webhook_id if action != "create" else None,
            value=value if action in {"create", "save"} else None,
            expected_version=expected,
            actor=principal.principal_id,
            action=action,
            source_revision_id=source_revision_id,
            submission_id=submission_id,
            target_id=webhook_id,
            receipt_action=receipt_action,
            **({} if not delete else {"delete": True}),
        )
        return revision, submission_id
