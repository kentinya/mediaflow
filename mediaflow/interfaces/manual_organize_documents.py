"""Operator projections for manual organizing intent, plan and execution records."""

from __future__ import annotations

from mediaflow.application.automation import ProcessingWorkerService
from mediaflow.application.manual_organize import ManualOrganizeIntentService
from mediaflow.application.manual_organize_execution import ManualOrganizeExecutionService
from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.application.operations_lifecycle import (
    manual_execution_operator_document,
    manual_intent_analysis_document,
    manual_intent_latest_plan_document,
    manual_intent_operator_document,
    manual_preview_operator_document,
)
from mediaflow.domain.manual_execution import ManualExecution
from mediaflow.domain.manual_organize import ManualOrganizeIntent
from mediaflow.domain.manual_organize_preview import ManualOrganizePreview, ManualPreviewError
from mediaflow.domain.media_discovery import TERMINAL_DISCOVERY_STATUSES
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.task_persistence import SETTLED_TASK_FLOW_STATUSES, PersistentTaskRepository
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION
from mediaflow.interfaces.operator_documents import permission_unavailable_reason


class ManualOrganizeDocuments:
    def __init__(
        self,
        repository: PersistentTaskRepository,
        *,
        worker_service: ProcessingWorkerService | None,
        intents: ManualOrganizeIntentService | None,
        previews: ManualOrganizePreviewService | None,
        executions: ManualOrganizeExecutionService | None,
        discovery: MediaDiscoveryService | None,
    ) -> None:
        self._repository = repository
        self._worker_service = worker_service
        self._manual_intents = intents
        self._manual_previews = previews
        self._manual_execution = executions
        self._media_discovery = discovery

    def intent(self, intent: ManualOrganizeIntent, principal: ResolvedApiPrincipal) -> dict:
        document = manual_intent_operator_document(intent.document(include_audit=False))
        document["journey"] = "organize"
        intent_id = document.get("intentId")
        # The durable plan association is read-only evidence: the intent page
        # restores the exact plan it already produced after a reload/return
        # without re-analysing, re-authorizing or guessing a recent Task.
        latest_plan = self._organize_intent_latest_plan(intent_id)
        document["latestPlan"] = (
            manual_intent_latest_plan_document(latest_plan) if latest_plan is not None else None
        )
        # The durable analysis stage of this intent's own organize run: the
        # same-page summary request records one versioned stage and the resident
        # Worker links the exact plan here.  A run without a linked intent is
        # still observing, and a cancelled run explains its control
        # instead of re-advertising a superseded summary.
        document["analysis"] = self._organize_intent_analysis(intent_id, principal)
        items = [item for item in document.get("items") or [] if isinstance(item, dict)]
        open_intent = document.get("status") == "open"
        manage_permitted = ApiPermission.MANAGE_MANUAL_ORGANIZE in principal.permissions
        execute_permitted = ApiPermission.EXECUTE_MANUAL_ORGANIZE in principal.permissions
        # The bounded, source-grounded identity options per item.  These are
        # exactly the authorities a save re-validates against, so an ordinary
        # operator can make a legal identity correction without inventing a
        # provider payload or falling back to the standalone intent editor.
        self._attach_allowed_metadata_identities(document, intent)
        choice_reason = permission_unavailable_reason(
            manage_permitted,
            ApiPermission.MANAGE_MANUAL_ORGANIZE,
            "the connected API principal cannot edit this manual intent",
        ) or (
            None
            if open_intent and items
            else "this manual intent is closed and no longer accepts a choice edit"
        )
        document["actions"] = {
            "choice": {
                "available": choice_reason is None,
                "reason": choice_reason,
                "method": "POST",
                "path": (
                    f"/api/operations/organize/intents/{intent_id}/items/{{itemId}}/choice"
                    if isinstance(intent_id, str) and intent_id
                    else None
                ),
                "sideEffects": "none",
                "durableOutcome": (
                    "a durable optimistic choice revision is stored and every earlier Preview "
                    "of this intent becomes historical evidence"
                ),
                "nextAction": (
                    "edit one item choice with its current intent and item versions"
                    if choice_reason is None
                    else "reopen this intent from current Files if its choices must change"
                ),
            },
            "execute": {
                "available": False,
                "reason": (
                    "exact execution is only offered from a current, complete fixed plan"
                    if execute_permitted
                    else "the connected API principal does not hold the "
                    "execute_manual_organize permission"
                ),
                "method": None,
                "path": None,
                "sideEffects": "none",
                "durableOutcome": None,
                "nextAction": ("generate a fresh analysis summary after the last choice change"),
            },
        }
        document["limits"] = {"intentMaxItems": self._organize_intent_limit()}
        return document

    def preview(self, preview: ManualOrganizePreview, principal: ResolvedApiPrincipal) -> dict:
        document = manual_preview_operator_document(preview.document())
        document["journey"] = "organize"
        preview_id = document.get("previewId")
        items = [item for item in document.get("items") or [] if isinstance(item, dict)]
        executable = [
            item
            for item in items
            if item.get("current") is True
            and item.get("truncated") is False
            and item.get("status") == "previewed"
            and item.get("executionState") == "ready_for_explicit_authorization"
        ]
        blocked = len(items) - len(executable)
        manage_permitted = ApiPermission.MANAGE_MANUAL_ORGANIZE in principal.permissions
        execute_permitted = ApiPermission.EXECUTE_MANUAL_ORGANIZE in principal.permissions
        worker = self._organize_worker_evidence()
        reason: str | None = None
        if not manage_permitted or not execute_permitted:
            reason = (
                "the connected API principal does not hold the permissions required to "
                "execute reviewed manual work"
            )
        elif not document.get("current"):
            reason = "this fixed plan is historical evidence and can no longer be executed"
        elif document.get("truncated"):
            reason = "this fixed plan is truncated and cannot authorize exact work"
        elif not executable:
            reason = "no plan item is current, complete and executable"
        elif not worker["ready"]:
            reason = str(
                worker.get("durableState")
                or "the resident Processing Worker cannot claim admitted work"
            )
        # PATCH-20261109-3: a Files plan summary whose linked organizing flow has
        # already ended is read-only history.  The execute action is refused with
        # the exact reason, so a stale page can never offer a confirmation that
        # the admission boundary would refuse: the ordinary Files journey is the
        # only way that scope becomes work again.
        organize_flow = self._organize_flow_for_intent(
            document.get("intentId") if isinstance(document.get("intentId"), str) else None
        )
        if organize_flow is not None and not organize_flow["continuable"] and reason is None:
            reason = (
                "the organizing flow of this plan summary has already ended; "
                "start a fresh organize from Files"
            )
        document["executionCandidateItemIds"] = [item.get("itemId") for item in executable]
        document["blockedItemCount"] = blocked
        document["worker"] = worker
        document["organizeFlow"] = organize_flow
        document["actions"] = {
            "execute": {
                "available": reason is None,
                "reason": reason,
                "method": "POST",
                "path": (
                    f"/api/operations/organize/previews/{preview_id}/execute"
                    if isinstance(preview_id, str) and preview_id
                    else None
                ),
                "requiresConfirmation": True,
                "sideEffects": "reported_per_item",
                "durableOutcome": (
                    "one durable admitted execution and its Processing Worker outcome are "
                    "stored; only OrganizerExecutor may then mutate Storage"
                ),
                "nextAction": (
                    "confirm one Execute action for the selected exact items"
                    if reason is None
                    else str(
                        worker.get("nextAction")
                        if not worker["ready"]
                        else "request a fresh Preview after repairing the blocked items"
                    )
                ),
            },
            "intent": {
                "available": isinstance(document.get("intentId"), str),
                "reason": None,
                "method": "GET",
                "path": (
                    f"/api/operations/organize/intents/{document.get('intentId')}"
                    if isinstance(document.get("intentId"), str)
                    else None
                ),
                "sideEffects": "none",
                "durableOutcome": None,
                "nextAction": "reopen the durable intent to change a choice",
            },
        }
        return document

    def execution(self, execution: ManualExecution) -> dict:
        document_reader = (
            getattr(self._manual_execution, "document", None)
            if self._manual_execution is not None
            else None
        )
        if callable(document_reader):
            source = document_reader(execution.execution_id)
        else:
            source = execution.document()
        document = manual_execution_operator_document(source)
        document["journey"] = "organize"
        execution_id = document.get("executionId")
        status = document.get("status")
        if status == "admitted":
            next_action = (
                "the reviewed work is durably admitted and waits for the resident Processing "
                "Worker to claim it"
            )
            durable_state = "admitted"
        elif status == "running":
            next_action = (
                "the resident Processing Worker owns this exact execution; refresh to read "
                "each independent item outcome"
            )
            durable_state = "running"
        elif status == "completed":
            next_action = "inspect the verified per-item Results; no replay is required"
            durable_state = "completed"
        elif status == "partial_success":
            next_action = (
                "主文件已完成的项无需重放；请按逐附件结果核查或补正，效果未知仅核查。"
                if any(item.get("primaryCompleted") for item in document.get("items", []))
                else "inspect each failed item and use Review & Recovery; uncertain effects are "
                "never replayed automatically"
            )
            durable_state = "partially_completed"
        elif status == "cancelled":
            next_action = "this execution was cancelled; inspect the preserved item outcomes"
            durable_state = "cancelled"
        else:
            next_action = (
                "inspect each failed item, repair the cause and request a fresh Preview; "
                "uncertain effects are never replayed automatically"
            )
            durable_state = "terminal_failure"
        document["durableState"] = durable_state
        document["nextAction"] = next_action
        document["actions"] = {
            "detail": {
                "available": True,
                "reason": None,
                "method": "GET",
                "path": (
                    f"/api/operations/organize/executions/{execution_id}"
                    if isinstance(execution_id, str) and execution_id
                    else None
                ),
                "sideEffects": "none",
                "durableOutcome": None,
                "nextAction": next_action,
            },
            "task": {
                "available": isinstance(document.get("taskId"), str),
                "reason": None,
                "method": "GET",
                "path": (
                    f"/api/operations/tasks/{document.get('taskId')}"
                    if isinstance(document.get("taskId"), str)
                    else None
                ),
                "sideEffects": "none",
                "durableOutcome": None,
                "nextAction": "inspect the durable Task and its per-item Results",
            },
            "recovery": {
                "available": status in {"partial_success", "failed"},
                "reason": (
                    None
                    if status in {"partial_success", "failed"}
                    else "recovery is only offered for an execution with a failed item"
                ),
                "method": None,
                "path": None,
                "sideEffects": "none",
                "durableOutcome": None,
                "nextAction": (
                    "open Review & Recovery to inspect the failed item; MediaFlow never "
                    "replays an uncertain mutation automatically"
                ),
            },
        }
        return document

    def _organize_intent_analysis(self, intent_id: object, principal: ResolvedApiPrincipal):
        """The bounded durable-analysis projection of the intent's organize run.

        The same-page summary is built by the resident Worker on the intent's
        own durable run, so a reload, return or reconnect shows the real stage
        (observing/analyzing/cancelled/prepared) instead of admitting a
        second inline analysis.  Only identity and stage facts are published;
        the complete plan is read from its own Preview detail route after
        normal authentication.
        """

        service = self._media_discovery
        finder = getattr(service, "discovery_for_intent", None) if service is not None else None
        if not callable(finder) or not isinstance(intent_id, str) or not intent_id:
            return None
        try:
            discovery = finder(intent_id)
        except Exception:  # noqa: BLE001 - an unreadable run is a truthful absence
            return None
        if discovery is None:
            return None
        progress = discovery.progress
        can_manage = ApiPermission.MANAGE_MANUAL_ORGANIZE in principal.permissions
        terminal = discovery.status in TERMINAL_DISCOVERY_STATUSES
        base = f"/api/operations/organize/discoveries/{discovery.discovery_id}"
        return manual_intent_analysis_document(
            {
                "discoveryId": discovery.discovery_id,
                "status": discovery.status.value,
                "phase": progress.phase,
                "version": discovery.version,
                "frozen": discovery.intent_id is not None,
                "prepared": discovery.prepared,
                "previewId": discovery.preview_id,
                "cancelRequested": discovery.cancel_requested,
                "message": progress.message,
                "actions": {
                    # The analysis run advertises cancellation only.  The
                    # reviewed problem item's own explicit decision re-analyses
                    # it.
                    "cancel": {
                        "available": can_manage and not terminal and not discovery.cancel_requested,
                        "method": "POST",
                        "path": f"{base}/cancel",
                        "requiresVersion": True,
                    },
                },
            }
        )

    def _organize_intent_latest_plan(self, intent_id: object) -> dict[str, object] | None:
        """Bounded identity of this intent's latest durable organize plan.

        A same-page plan summary is only ever projected from a durable record,
        so a browser reload, reconnect or restart re-reads the plan this intent
        already produced instead of admitting a second analysis.  The read is
        the bounded, non-publishing ``latest_readonly`` projection: it never
        marks evidence stale merely because the page was opened.  Only identity
        and lifecycle facts are published here; the complete plan is read from
        its own Preview detail route after normal authentication.
        """

        previews = self._manual_previews
        if previews is None or not isinstance(intent_id, str) or not intent_id:
            return None
        latest_readonly = getattr(previews, "latest_readonly", None)
        if not callable(latest_readonly):
            return None
        try:
            preview = latest_readonly(intent_id)
        except ManualPreviewError:
            # No plan exists yet for this intent: the supported next action is
            # the explicit analysis the same page offers.
            return None
        return {
            "previewId": preview.preview_id,
            "status": preview.status.value,
            "current": bool(preview.current),
            "intentVersion": preview.intent_version,
            "createdAt": preview.created_at.isoformat(),
            "updatedAt": preview.updated_at.isoformat(),
            "truncated": bool(preview.truncated),
        }

    def _attach_allowed_metadata_identities(
        self, document: dict, intent: ManualOrganizeIntent
    ) -> None:
        """Publish each intent item's bounded source-grounded identity options.

        The values are read from the same durable authority the choice save
        validates against, so the page can offer a real, legal identity
        correction without exposing a provider payload or widening the choice.
        A read never creates work and never calls a Provider.
        """

        service = self._manual_intents
        lister = getattr(service, "allowed_metadata_identities", None)
        if service is None or not callable(lister):
            return
        raw_items = document.get("items")
        if not isinstance(raw_items, list):
            return
        by_id = {item.item_id: item for item in intent.items}
        for item in raw_items:
            if not isinstance(item, dict):
                continue
            item_id = item.get("itemId")
            model = by_id.get(item_id)
            if model is None:
                continue
            try:
                identities = lister(model, intent)
            except Exception:  # noqa: BLE001 - a read must not fail the document
                identities = ()
            item["allowedMetadataIdentities"] = [
                {
                    "provider": value.get("provider"),
                    "providerId": value.get("providerId"),
                    "mediaType": value.get("mediaType"),
                    "title": value.get("title"),
                    "year": value.get("year"),
                }
                for value in identities
                if isinstance(value, dict)
            ]

    def _organize_intent_limit(self) -> int:
        limit = getattr(self._manual_intents, "MAX_ITEMS", None)
        return limit if isinstance(limit, int) else 0

    def _organize_worker_evidence(self) -> dict[str, object]:
        """Backend-authoritative Worker evidence for the admitted execution queue."""

        if self._worker_service is None:
            return {
                "ready": False,
                "condition": "worker_service_unavailable",
                "durableState": "the Processing Worker service is unavailable",
                "nextAction": ("restore the resident Processing Worker, then refresh this journey"),
            }
        readiness = self._worker_service.evaluate_manual_organize_readiness(
            runtime_schema_version=SCHEMA_VERSION
        )
        return {
            "ready": bool(readiness.get("ready")),
            "condition": readiness.get("condition"),
            "durableState": readiness.get("durableState"),
            "nextAction": readiness.get("nextAction"),
        }

    def _organize_flow_for_intent(self, intent_id: str | None) -> dict[str, object] | None:
        """The flow document of the Files run that owns one intent, if any."""

        if not isinstance(intent_id, str) or not intent_id:
            return None
        finder = getattr(self._repository, "find_media_discovery_for_intent", None)
        if not callable(finder):
            return None
        discovery = finder(intent_id)
        if discovery is None:
            return None
        return organize_flow_document(self._repository, discovery.organize_task_id)


def organize_flow_document(
    repository: PersistentTaskRepository, task_id: str | None
) -> dict[str, object] | None:
    """The bounded continuation eligibility of one linked organizing flow.

    PATCH-20261109-3: the durable Task flow status is the single backend fact
    behind the Task Center's "继续整理" entry, the summary page's read-only
    presentation and the old-summary confirmation refusal.  ``null`` means
    this record has no linked organizing flow (an ordinary intent or a
    recovery preparation keeps its own existing lineage).  A Task whose row
    cannot be read answers ``continuable: false`` fail-closed; the ordinary
    read failure still raises to the caller instead of being hidden here.
    """

    if not isinstance(task_id, str) or not task_id:
        return None
    task = repository.get_task(task_id)
    if task is None:
        return None
    return {
        "taskId": task_id,
        "status": task.status.value,
        "continuable": task.status not in SETTLED_TASK_FLOW_STATUSES,
    }
