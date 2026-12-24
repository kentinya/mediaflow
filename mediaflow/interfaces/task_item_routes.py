"""HTTP routes for Task checkpoints and their item-scoped recovery commands."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.manual_organize_execution import ManualOrganizeExecutionService
from mediaflow.application.manual_recovery_continuation import (
    ManualRecoveryContinuationError,
    ManualRecoveryContinuationService,
)
from mediaflow.application.manual_task_continuation import (
    ManualTaskContinuationError,
    ManualTaskContinuationService,
)
from mediaflow.application.processing_checkpoint import ProcessingCheckpointService
from mediaflow.application.recovery_admission import RecoveryAdmissionService
from mediaflow.application.task_item_recovery import TaskItemRecoveryService
from mediaflow.domain.api_tokens import AuthenticatedApiToken
from mediaflow.domain.manual_safety import redact_manual_value
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.operator_documents import operator_record_value


class TaskItemRoutes:
    def __init__(
        self,
        *,
        checkpoints: ProcessingCheckpointService,
        item_recovery: TaskItemRecoveryService,
        recovery_admission: RecoveryAdmissionService,
        manual_execution: ManualOrganizeExecutionService | None,
        manual_recovery: ManualRecoveryContinuationService | None,
        manual_task_continuation: ManualTaskContinuationService | None,
    ) -> None:
        self._checkpoint_service = checkpoints
        self._task_item_recovery = item_recovery
        self._recovery_admission = recovery_admission
        self._manual_execution = manual_execution
        self._manual_recovery = manual_recovery
        self._manual_task_continuation = manual_task_continuation

    def dispatch(
        self,
        path: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
    ) -> list[bytes] | None:
        if not path:
            return None
        item_id, *action = path
        if method == "GET":
            if not action:
                return self._checkpoint(environ, start_response, principal, task_id, item_id)
            if action == ["recovery"]:
                return self._recovery(environ, start_response, principal, task_id, item_id)
        if method == "POST":
            if action == ["recovery"]:
                return self._admit_recovery(environ, start_response, principal, task_id, item_id)
            if action == ["recovery", "decision"]:
                return self._save_decision(environ, start_response, principal, task_id, item_id)
            if action == ["recovery", "metadata-search"]:
                return self._metadata_search(environ, start_response, principal, task_id, item_id)
            if action == ["recovery", "continue"]:
                return self._continue_analysis(environ, start_response, principal, task_id, item_id)
            if action == ["recovery", "prepare-summary"]:
                return self._prepare_summary(environ, start_response, principal, task_id, item_id)
        return None

    def _checkpoint(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        require_empty_query(environ, "task checkpoint")
        checkpoint = self._checkpoint_service.get(item_id, task_id=task_id)
        value = checkpoint.document()
        if self._manual_execution is not None:
            value["manualExecutionDiscovery"] = self._manual_execution.discovery_for_task_item(
                task_id, item_id
            )
        if self._manual_recovery is not None:
            value["manualRecoveryPreparation"] = self._manual_recovery.discovery_for_preparation(
                task_id, item_id
            )
        return json_response(start_response, 200, value)

    def _recovery(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        require_empty_query(environ, "task item recovery detail")
        value = self._recovery_document(task_id, item_id)
        return json_response(start_response, 200, redact_manual_value(value))

    def _save_decision(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_empty_query(environ, "task item review decision")
        document = read_json_object(environ)
        kind = document.get("kind")
        permission = {
            "recognition": ApiPermission.RESOLVE_RECOGNITION_REVIEW,
            "metadata": ApiPermission.RESOLVE_METADATA_REVIEW,
            "metadata_correction": ApiPermission.RESOLVE_METADATA_REVIEW,
            "classification": ApiPermission.RESOLVE_CLASSIFICATION_REVIEW,
            "conflict": ApiPermission.RESOLVE_CONFIRMATION,
        }.get(kind)
        if permission is None:
            raise ValueError("task item decision kind is invalid")
        require_permission(principal, permission)
        fields = {
            "recognition": {"kind", "expectedCheckpointVersion", "recognitionTypeId", "note"},
            "metadata": {"kind", "expectedCheckpointVersion", "candidateRank", "note"},
            "metadata_correction": {
                "kind",
                "expectedCheckpointVersion",
                "query",
                "year",
                "mediaType",
                "providerId",
                "note",
            },
            "classification": {"kind", "expectedCheckpointVersion", "choiceRank", "note"},
            "conflict": {
                "kind",
                "expectedCheckpointVersion",
                "strategy",
                "confirmOverwrite",
                "note",
            },
        }[kind]
        if set(document).difference(fields) or not {
            "kind",
            "expectedCheckpointVersion",
        }.issubset(document):
            raise ValueError("task item decision fields are invalid")
        expected = document["expectedCheckpointVersion"]
        if not isinstance(expected, str) or not expected.strip():
            raise ValueError("expectedCheckpointVersion is required")
        decision_fields = {
            "recognitionTypeId": "recognition_type_id",
            "candidateRank": "candidate_rank",
            "choiceRank": "choice_rank",
            "mediaType": "media_type",
            "providerId": "provider_id",
            "confirmOverwrite": "confirm_overwrite",
        }
        decision = {
            decision_fields.get(key, key): value
            for key, value in document.items()
            if key not in {"kind", "expectedCheckpointVersion"}
        }
        result = self._task_item_recovery.resolve(
            task_id,
            item_id,
            kind=kind,
            expected_checkpoint_version=expected,
            actor=principal.principal_id,
            decision=decision,
        )
        recovery = self._recovery_document(task_id, item_id)
        return json_response(
            start_response,
            200,
            redact_manual_value(
                {
                    **recovery,
                    "decision_kind": kind,
                    "decision_result": operator_record_value(result),
                }
            ),
        )

    def _metadata_search(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.RESOLVE_METADATA_REVIEW)
        require_empty_query(environ, "task item Metadata search")
        document = read_json_object(environ)
        # ``year`` is optional: a legacy body without it keeps the
        # historical original-year semantics, while an explicit JSON null
        # searches without a year. Any other unknown field is refused.
        if set(document) not in (
            {"expectedCheckpointVersion", "query", "mediaType"},
            {"expectedCheckpointVersion", "query", "mediaType", "year"},
        ):
            raise ValueError("task item Metadata search fields are invalid")
        value = self._task_item_recovery.metadata_search(
            task_id,
            item_id,
            expected_checkpoint_version=document["expectedCheckpointVersion"],
            query=document["query"],
            media_type=document["mediaType"],
            **({"year": document["year"]} if "year" in document else {}),
        )
        return json_response(start_response, 200, redact_manual_value(value))

    def _admit_recovery(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.SUBMIT_DRY_RUN)
        require_empty_query(environ, "task item recovery")
        document = read_json_object(environ)
        allowed = {"actionId", "expectedCheckpointVersion", "note"}
        if set(document).difference(allowed):
            raise ValueError("task item recovery request fields are invalid")
        if "actionId" not in document or "expectedCheckpointVersion" not in document:
            raise ValueError("task item recovery requires actionId and expectedCheckpointVersion")
        action_id = document["actionId"]
        expected = document["expectedCheckpointVersion"]
        if not isinstance(action_id, str) or not action_id.strip():
            raise ValueError("recovery actionId is required")
        if not isinstance(expected, str) or not expected.strip():
            raise ValueError("expectedCheckpointVersion is required")
        if (
            "note" in document
            and document["note"] is not None
            and not isinstance(document["note"], str)
        ):
            raise ValueError("recovery note must be a string")
        request = self._recovery_admission.admit(
            task_id,
            item_id,
            action_id=action_id,
            expected_checkpoint_version=expected,
            actor=principal.principal_id,
            note=document.get("note"),
        )
        value = request.document()
        return json_response(
            start_response,
            200,
            {
                "request": value,
                "requestId": request.request_id,
                "taskId": request.task_id,
                "itemId": request.item_id,
                "actionId": request.action_id,
                "status": request.status.value,
                "checkpointVersion": request.checkpoint_version,
                "nextAction": request.next_action,
                "sideEffects": "none",
            },
        )

    def _continue_analysis(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.SUBMIT_DRY_RUN)
        require_empty_query(environ, "task item recovery continuation")
        document = read_json_object(environ)
        allowed = {"expectedCheckpointVersion"}
        if set(document).difference(allowed):
            raise ValueError("task item recovery continuation request fields are invalid")
        if set(document) != allowed:
            raise ValueError("task item recovery continuation requires expectedCheckpointVersion")
        expected = document["expectedCheckpointVersion"]
        if not isinstance(expected, str) or not expected.strip():
            raise ValueError("expectedCheckpointVersion is required")
        native = self._manual_task_continuation
        if native is not None and native.applies(task_id):
            # RO-1/RO-3: this Task is its own scheduling authority, so the
            # operator's saved decision continues *this* Task's bounded
            # analysis.  No Job, child Task or execution authority is
            # created; the same Task keeps its identity, pin and evidence.
            try:
                continuation = native.continue_analysis(
                    task_id,
                    item_id,
                    expected_checkpoint_version=expected,
                    actor=principal.principal_id,
                    api_token_id=principal.token_id
                    if isinstance(principal, AuthenticatedApiToken)
                    else None,
                )
            except ManualTaskContinuationError as error:
                return error_response(
                    start_response,
                    error.status,
                    error.code,
                    str(error),
                    details={
                        "nextAction": error.next_action,
                        "durableState": "rejected_without_mutation",
                        "sideEffects": "none",
                        "retrySafe": error.status < 500,
                        **error.details,
                    },
                )
            return json_response(
                start_response,
                202,
                {**continuation.document(), "executionMethod": "task_engine"},
            )
        return error_response(
            start_response,
            409,
            "continuation_unavailable",
            "this Task has no current same-Task analysis to continue",
            details={
                "durableState": "unchanged",
                "sideEffects": "none",
                "retrySafe": False,
                "nextAction": (
                    "open the Task's current item checkpoint and use its supported "
                    "same-Task recovery action"
                ),
            },
        )

    def _prepare_summary(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.EXECUTE_MANUAL_ORGANIZE)
        if self._manual_recovery is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual recovery continuation service is unavailable",
            )
        require_empty_query(environ, "manual recovery plan summary preparation")
        document = read_json_object(environ)
        if set(document) != {"expectedCheckpointVersion"}:
            raise ValueError(
                "manual recovery plan summary preparation requires only expectedCheckpointVersion"
            )
        expected = document["expectedCheckpointVersion"]
        if not isinstance(expected, str) or not expected.strip():
            raise ValueError("expectedCheckpointVersion is required")
        # The kernel-managed Task's own linked Files/automatic continuation
        # summary already *is* the durable zero-mutation summary.  Preparing
        # it is a bounded read: no second preparation, authority or mutation
        # is made.
        try:
            native = self._manual_recovery.prepare_native_summary(
                task_id,
                item_id,
                expected_checkpoint_version=expected,
                actor=principal.principal_id,
            )
        except ManualRecoveryContinuationError as error:
            return error_response(
                start_response,
                error.status,
                error.code,
                str(error),
                details={
                    "nextAction": error.next_action,
                    "durableState": "rejected_without_mutation",
                    "sideEffects": "none",
                    "retrySafe": error.status < 500,
                    **error.details,
                },
            )
        return json_response(
            start_response,
            201,
            redact_manual_value(
                {
                    **native,
                    "hasExecutionAuthority": False,
                    "sideEffects": "none",
                    "executionMode": "not_authorized_yet",
                }
            ),
        )

    def _recovery_document(self, task_id: str, item_id: str) -> dict[str, object]:
        value = self._task_item_recovery.detail(task_id, item_id)
        if self._manual_recovery is not None:
            value["manualRecoveryPreparation"] = self._manual_recovery.discovery_for_preparation(
                task_id, item_id
            )
            value["manualRecoveryAvailable"] = self._manual_recovery.supports_source_item(
                task_id, item_id
            )
            value["manualRecoveryAnalysisReady"] = self._manual_recovery.analysis_summary_available(
                task_id, item_id
            )
        else:
            value["manualRecoveryAvailable"] = False
            value["manualRecoveryAnalysisReady"] = False
        return value
