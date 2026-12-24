"""Read exact execution admissions, reviewed scope and linked Task evidence."""

from __future__ import annotations

from collections.abc import Sequence
from urllib.parse import quote, urlencode

from mediaflow.application.manual_organize_worker import (
    TECHNICAL_STOP_ITEM_ERROR as TECHNICAL_STOP_ITEM_ERROR,
)
from mediaflow.application.manual_organize_worker import (
    ManualExecutionSettlement as ManualExecutionSettlement,
)
from mediaflow.domain.manual_execution import (
    MAX_MANUAL_EXECUTION_ITEMS,
    ManualExecution,
    ManualExecutionAuthorization,
    ManualExecutionError,
    ManualExecutionItemStatus,
    ManualExecutionStatus,
)
from mediaflow.domain.manual_organize import MAX_MANUAL_ID_LENGTH
from mediaflow.domain.manual_safety import (
    redact_manual_value,
)


class ManualOrganizeExecutionReadMixin:
    """Read exact execution admissions, reviewed scope and linked Task evidence."""

    def list_for_preview(self, preview_id: str, *, limit: int = 100) -> tuple[ManualExecution, ...]:
        """Durable executions of one reviewed Preview, newest first (bounded)."""

        reader = getattr(self._repository, "list_manual_executions_for_preview", None)
        return tuple(reader(preview_id, limit=limit)) if callable(reader) else ()

    def list_for_intent(self, intent_id: str, *, limit: int = 100) -> tuple[ManualExecution, ...]:
        """Durable executions of one manual intent (bounded)."""

        reader = getattr(self._repository, "list_manual_executions_for_intent", None)
        return tuple(reader(intent_id, limit=limit)) if callable(reader) else ()

    def admission_outcome(
        self,
        preview_id: str,
        *,
        item_ids: Sequence[str],
        intent_version: int,
        actor: str,
        permission: str = "execute_manual_organize",
        allow_overwrite: bool = False,
        allow_source_cleanup: bool = False,
    ) -> dict[str, object]:
        """Prove one submitted Execute from exact durable evidence before any next command.

        A transport error, lost response or malformed answer after an Execute
        leaves the operator with an unknown outcome: the request may or may not
        have admitted work.  This is the one bounded, side-effect-free read
        that answers it from durable admission records only.  Every durable
        execution of the reviewed Preview is compared against the submitted
        reviewed selection with the same fail-closed exactness the admission
        fold applies — the persisted consumed authority plus principal,
        Preview, intent version, configuration pin, the exact selected item
        set, per-item versions and fingerprints, and both destructive
        permissions.  Anything narrower, overlapping or differently bound is
        reported as unexplained instead of being presented as the operator's
        own submission, and this read never admits work or mints, reissues or
        replays execution authority.
        """

        actor = self._actor(actor)
        permission = self._permission(permission)
        preview_id = self._bounded_id(preview_id, "manual Preview ID")
        if (
            isinstance(intent_version, bool)
            or not isinstance(intent_version, int)
            or intent_version < 1
        ):
            raise ManualExecutionError(
                "admission reconciliation intent version is invalid",
                code="malformed_request",
            )
        self._validate_effect_flags(allow_overwrite, allow_source_cleanup)
        submitted_ids = self._bounded_ids(item_ids)
        if not 1 <= len(submitted_ids) <= MAX_MANUAL_EXECUTION_ITEMS or len(
            set(submitted_ids)
        ) != len(submitted_ids):
            raise ManualExecutionError(
                "admission reconciliation selection is outside its bounded shape",
                code="malformed_request",
            )
        submitted = {
            "preview_id": preview_id,
            "intent_version": intent_version,
            "selected_item_ids": frozenset(submitted_ids),
            "allow_overwrite": allow_overwrite,
            "allow_source_cleanup": allow_source_cleanup,
        }
        owned: list[ManualExecution] = []
        for execution in self.list_for_preview(preview_id, limit=MAX_MANUAL_EXECUTION_ITEMS):
            if not isinstance(execution, ManualExecution) or execution.actor != actor:
                # Another principal's durable work is not this operator's
                # evidence and is never confirmed or described here.
                continue
            owned.append(execution)
            authority = self._execution_authorization_for_replay(execution)
            if authority is None or authority.permission != permission or authority.actor != actor:
                continue
            if self._admission_is_equivalent(execution, authority, submitted):
                return self._admission_outcome_document(execution)
        if owned:
            # The operator has durable admissions for this Preview, but none is
            # exactly this submitted selection: the submission stays
            # unexplained and investigation-only.  The most recent own admission
            # is published as inspectable durable evidence of what does exist,
            # never as a confirmation of what was submitted.
            return self._admission_outcome_document(
                owned[-1], reason="selection_or_binding_mismatch"
            )
        return self._admission_outcome_document(None)

    def _admission_outcome_document(
        self,
        execution: ManualExecution | None,
        *,
        reason: str | None = None,
    ) -> dict[str, object]:
        """One bounded, secret-free admission-outcome projection.

        ``known`` proves the durable execution exactly equals the submitted
        reviewed selection and publishes its durable Task identity.
        ``not_equivalent`` says durable admissions exist for this principal and
        Preview but none matches the claimed selection. ``not_admitted`` means
        the durable admission records contain no execution for this principal
        under this Preview — absence proven from the admission authority
        itself, so an explicit resubmission of the same reviewed selection is
        the only follow-up, never an automatic one.
        """

        if reason == "selection_or_binding_mismatch" and execution is not None:
            return {
                "outcome": "not_equivalent",
                "reason": reason,
                "executionId": execution.execution_id,
                "taskId": execution.task_id,
                "status": execution.status.value,
                "selectedItemIds": list(execution.selected_item_ids),
                "completedItemCount": 0,
                "failedItemCount": 0,
                "sideEffects": "none",
                "nextAction": (
                    "the durable admission under this Preview does not match the submitted "
                    "reviewed selection: inspect both durable records before any further "
                    "command; nothing is admitted, broadened or replayed automatically"
                ),
            }
        if execution is None:
            return {
                "outcome": "not_admitted",
                "reason": reason,
                "executionId": None,
                "taskId": None,
                "status": None,
                "selectedItemIds": [],
                "completedItemCount": 0,
                "failedItemCount": 0,
                "sideEffects": "none",
                "nextAction": (
                    "keep the reviewed selection: inspect both durable records before any "
                    "further command; nothing is admitted, broadened or replayed automatically"
                    if reason
                    else "the durable admission records contain no execution for this reviewed "
                    "submission; resubmit only through an explicit action after refreshing the "
                    "current Preview state"
                ),
            }
        return {
            "outcome": "known",
            "reason": None,
            "executionId": execution.execution_id,
            "taskId": execution.task_id,
            "status": execution.status.value,
            "selectedItemIds": list(execution.selected_item_ids),
            "completedItemCount": sum(
                1 for item in execution.items if item.status is ManualExecutionItemStatus.SUCCESS
            ),
            "failedItemCount": sum(
                1 for item in execution.items if item.status is ManualExecutionItemStatus.FAILED
            ),
            "sideEffects": "none",
            "nextAction": (
                "open the unified Operations run for this admitted work; the outcome is "
                "durable and this read never replayed it"
            ),
        }

    def _admission_is_equivalent(
        self,
        execution: ManualExecution,
        authority: ManualExecutionAuthorization,
        submitted: dict[str, object],
    ) -> bool:
        """Bind the durable execution to the submitted reviewed selection exactly.

        The submission is checked against the consumed one-shot authority the
        admission persisted (preview, intent version, destructive flags and
        per-item versions/fingerprints), and the execution is checked against
        both.  Any single difference is a non-match — the same fail-closed
        standard the admission fold applies.
        """

        if (
            submitted["preview_id"] != execution.preview_id
            or authority.preview_id != execution.preview_id
        ):
            return False
        if (
            execution.intent_version != submitted["intent_version"]
            or authority.intent_version != submitted["intent_version"]
        ):
            return False
        if execution.configuration_snapshot_id != authority.configuration_snapshot_id:
            return False
        if execution.configuration_snapshot_digest != authority.configuration_snapshot_digest:
            return False
        if authority.allow_overwrite != execution.allow_overwrite:
            return False
        if authority.allow_source_cleanup != execution.allow_source_cleanup:
            return False
        if bool(submitted["allow_overwrite"]) != execution.allow_overwrite:
            return False
        if bool(submitted["allow_source_cleanup"]) != execution.allow_source_cleanup:
            return False
        selected = set(execution.selected_item_ids)
        if selected != {scope.item_id for scope in authority.scope}:
            return False
        if selected != submitted["selected_item_ids"]:
            return False
        scopes = {scope.item_id: scope for scope in authority.scope}
        if {item.item_id for item in execution.items} != selected:
            return False
        for item in execution.items:
            scope = scopes[item.item_id]
            if (
                item.preview_item_id != scope.preview_item_id
                or item.item_version != scope.item_version
                or item.source_fingerprint != scope.source_fingerprint
                or item.plan_fingerprint != scope.plan_fingerprint
            ):
                return False
        return True

    @staticmethod
    def _bounded_id(value: object, label: str) -> str:
        if not isinstance(value, str) or not value.strip() or len(value) > MAX_MANUAL_ID_LENGTH:
            raise ManualExecutionError(
                f"admission reconciliation {label} is invalid", code="malformed_request"
            )
        return value.strip()

    @staticmethod
    def _bounded_ids(values: object) -> tuple[str, ...]:
        if not isinstance(values, (tuple, list)):
            raise ManualExecutionError(
                "admission reconciliation item selection is invalid", code="malformed_request"
            )
        return tuple(
            ManualOrganizeExecutionReadMixin._bounded_id(value, "item ID") for value in values
        )

    @staticmethod
    def _validate_effect_flags(allow_overwrite: object, allow_source_cleanup: object) -> None:
        for name, value in (
            ("allowOverwrite", allow_overwrite),
            ("allowSourceCleanup", allow_source_cleanup),
        ):
            if not isinstance(value, bool):
                raise ManualExecutionError(
                    f"admission reconciliation {name} must be boolean",
                    code="malformed_request",
                )

    def get(self, execution_id: str) -> ManualExecution:
        getter = getattr(self._repository, "get_manual_execution", None)
        value = getter(execution_id) if callable(getter) else None
        if value is None:
            raise ManualExecutionError(
                "manual execution was not found", code="execution_not_found", status=404
            )
        return value

    get_execution = get

    def document(self, execution_id: str) -> dict[str, object]:
        value = self.get(execution_id)
        document = value.document()
        results = {
            result.item_id: result for result in self._repository.list_results(value.task_id)
        }
        for item in document["items"]:
            task_item_id = item["taskItemId"]
            result = results.get(task_item_id)
            item["primaryCompleted"] = result.primary_completed if result else False
            item["attachmentResults"] = list(result.attachment_results) if result else []
            try:
                checkpoint = self._checkpoint_service.get(task_item_id, task_id=value.task_id)
            except (LookupError, ValueError):
                checkpoint = None
            item["checkpoint"] = checkpoint.document() if checkpoint is not None else None
            item["checkpointPath"] = f"/api/tasks/{value.task_id}/items/{task_item_id}"
        audit_reader = getattr(self._repository, "list_manual_execution_authorization_audit", None)
        if callable(audit_reader):
            item = document.get("authorizationId")
            document["authorizationAudit"] = [value.document() for value in audit_reader(item)]
        document["links"] = self._execution_links(value)
        return redact_manual_value(document)

    execution_document = document

    def discovery_for_intent(self, intent_id: str, *, limit: int = 100) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        authorizations, auth_truncated = self._related_authorizations("intent", intent_id, limit)
        executions, execution_truncated = self._related_executions("intent", intent_id, limit)
        return self._discovery_document(
            authorizations,
            executions,
            truncated=auth_truncated or execution_truncated,
        )

    def discovery_for_preview(self, preview_id: str, *, limit: int = 100) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        authorizations, auth_truncated = self._related_authorizations("preview", preview_id, limit)
        executions, execution_truncated = self._related_executions("preview", preview_id, limit)
        return self._discovery_document(
            authorizations,
            executions,
            truncated=auth_truncated or execution_truncated,
        )

    def discovery_for_task(self, task_id: str, *, limit: int = 100) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        executions, truncated = self._related_executions("task", task_id, limit)
        return self._discovery_document((), executions, truncated=truncated)

    def discovery_for_task_item(
        self, task_id: str, task_item_id: str, *, limit: int = 100
    ) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        reader = getattr(self._repository, "list_manual_executions_for_task_item", None)
        executions, truncated = self._bounded_related(reader, (task_id, task_item_id), limit)
        return self._discovery_document((), executions, truncated=truncated)

    def discovery_for_source(
        self, storage_id: str, path: str, *, limit: int = 100
    ) -> dict[str, object]:
        limit = self._discovery_limit(limit)
        reader = getattr(self._repository, "list_manual_executions_for_source", None)
        executions, truncated = self._bounded_related(reader, (storage_id, path), limit)
        return self._discovery_document((), executions, truncated=truncated)

    @staticmethod
    def _discovery_limit(limit: int) -> int:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("manual execution discovery limit must be between 1 and 100")
        return limit

    def _related_authorizations(
        self, relation: str, value: str, limit: int
    ) -> tuple[tuple[ManualExecutionAuthorization, ...], bool]:
        reader = getattr(
            self._repository,
            f"list_manual_execution_authorizations_for_{relation}",
            None,
        )
        return self._bounded_related(reader, (value,), limit)

    def _related_executions(
        self, relation: str, value: str, limit: int
    ) -> tuple[tuple[ManualExecution, ...], bool]:
        reader = getattr(self._repository, f"list_manual_executions_for_{relation}", None)
        return self._bounded_related(reader, (value,), limit)

    @staticmethod
    def _bounded_related(reader, arguments: tuple[object, ...], limit: int):
        if not callable(reader):
            return (), False
        values = tuple(reader(*arguments, limit=limit + 1))
        return values[:limit], len(values) > limit

    @classmethod
    def _discovery_document(
        cls,
        authorizations: Sequence[ManualExecutionAuthorization],
        executions: Sequence[ManualExecution],
        *,
        truncated: bool,
    ) -> dict[str, object]:
        document = {
            "authorizations": [cls._authorization_summary(value) for value in authorizations],
            "executions": [cls._execution_summary(value) for value in executions],
            "truncated": truncated,
            "sideEffects": "none",
            "nextAction": (
                "inspect the linked authorization or execution; reconcile admitted or running "
                "execution explicitly"
                if any(
                    value.status
                    in {
                        ManualExecutionStatus.ADMITTED,
                        ManualExecutionStatus.RUNNING,
                    }
                    for value in executions
                )
                else "inspect the linked authorization or durable execution state"
            ),
        }
        return redact_manual_value(document)

    @classmethod
    def _authorization_summary(cls, value: ManualExecutionAuthorization) -> dict[str, object]:
        return {
            "authorizationId": value.authorization_id,
            "previewId": value.preview_id,
            "intentId": value.intent_id,
            "actor": value.actor,
            "status": value.status.value,
            "scopeItemIds": [item.item_id for item in value.scope],
            "executionId": value.execution_id,
            "createdAt": value.created_at.isoformat(),
            "expiresAt": value.expires_at.isoformat(),
            "links": cls._authorization_links(value),
            "nextAction": value.document()["nextAction"],
        }

    @classmethod
    def _execution_summary(cls, value: ManualExecution) -> dict[str, object]:
        return {
            "executionId": value.execution_id,
            "authorizationId": value.authorization_id,
            "previewId": value.preview_id,
            "intentId": value.intent_id,
            "taskId": value.task_id,
            "actor": value.actor,
            "status": value.status.value,
            "selectedItemIds": list(value.selected_item_ids),
            "unselectedItemIds": list(value.unselected_item_ids),
            "items": [
                {
                    "itemId": item.item_id,
                    "taskItemId": item.task_item_id,
                    "status": item.status.value,
                    "resultId": item.result_id,
                    "checkpointPath": f"/api/tasks/{item.task_id}/items/{item.task_item_id}",
                }
                for item in value.items
            ],
            "createdAt": value.created_at.isoformat(),
            "updatedAt": value.updated_at.isoformat(),
            "links": cls._execution_links(value),
            "nextAction": value.next_action,
        }

    @staticmethod
    def _authorization_links(value: ManualExecutionAuthorization) -> dict[str, str]:
        links = {
            "preview": (f"/api/operations/organize/previews/{quote(value.preview_id, safe='')}"),
            "intent": (f"/api/operations/organize/intents/{quote(value.intent_id, safe='')}"),
        }
        if value.execution_id:
            links["execution"] = (
                f"/api/operations/organize/executions/{quote(value.execution_id, safe='')}"
            )
        return links

    @staticmethod
    def _execution_links(value: ManualExecution) -> dict[str, str]:
        links = {
            "execution": (
                f"/api/operations/organize/executions/{quote(value.execution_id, safe='')}"
            ),
            "preview": (f"/api/operations/organize/previews/{quote(value.preview_id, safe='')}"),
            "intent": f"/api/operations/organize/intents/{quote(value.intent_id, safe='')}",
            "task": f"/api/tasks/{quote(value.task_id, safe='')}",
        }
        if value.status in {ManualExecutionStatus.ADMITTED, ManualExecutionStatus.RUNNING}:
            query = urlencode(
                {
                    "itemIds": ",".join(value.selected_item_ids),
                    "expectedIntentVersion": value.intent_version,
                    "allowOverwrite": "true" if value.allow_overwrite else "false",
                    "allowSourceCleanup": "true" if value.allow_source_cleanup else "false",
                }
            )
            links["reconcile"] = (
                "/api/operations/organize/previews/"
                f"{quote(value.preview_id, safe='')}/admission?{query}"
            )
        return links
