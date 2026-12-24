"""Operator projections for discovery progress and Files organizing work."""

from __future__ import annotations

from datetime import datetime

from mediaflow.application.automation import ProcessingWorkerService
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.domain.media_discovery import (
    TERMINAL_DISCOVERY_STATUSES,
    DiscoveryAdmissionOutcome,
    DiscoveryError,
    DiscoveryIncompleteReason,
    DiscoveryStatus,
    MediaDiscovery,
    discovery_material_refusal,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.task_persistence import PersistentTaskRepository
from mediaflow.interfaces.manual_organize_documents import organize_flow_document


class ManualDiscoveryDocuments:
    def __init__(
        self,
        repository: PersistentTaskRepository,
        *,
        worker_service: ProcessingWorkerService | None,
        discovery: MediaDiscoveryService | None,
    ) -> None:
        self._repository = repository
        self._worker_service = worker_service
        self._media_discovery = discovery

    def discovery(
        self,
        discovery: MediaDiscovery,
        principal: ResolvedApiPrincipal,
        *,
        include_sources: bool = True,
        requested_by: str | None = None,
    ):
        """The bounded, secret-free operator projection of one discovery.

        It publishes exact relative scopes, progress, counters, bounded findings
        and a native next action.  It never publishes a claim token, a
        configuration digest, a fingerprint, an occurrence ID or a physical
        Storage path.
        """

        progress = discovery.progress
        counters = progress.counters
        incomplete = progress.incomplete_reason
        # The durable, monotonic material refusal is the single authority for
        # the finalize gate: an ordinary read failure in another subtree can
        # never re-enable Finalize for a truncated or unconfined walk.
        material_refusal = discovery_material_refusal(progress)
        terminal = discovery.status in TERMINAL_DISCOVERY_STATUSES
        frozen = discovery.intent_id is not None
        worker = self._discovery_worker_evidence()
        can_manage = ApiPermission.MANAGE_MANUAL_ORGANIZE in principal.permissions
        next_action = self._discovery_next_action(
            discovery, terminal=terminal, frozen=frozen, worker_ready=worker["ready"]
        )
        # PATCH-20261109-3: one bounded projection of the flow-eligibility fact.
        # An ended organizing flow replaces the walk/analysis-oriented native
        # guidance ("the Worker is running the analysis", "open the linked plan
        # summary to confirm") with the truthful ended state: the summary is
        # read-only history and the files re-enter through a fresh Files
        # organize.  The durable discovery record itself is never rewritten.
        organize_flow = organize_flow_document(self._repository, discovery.organize_task_id)
        if organize_flow is not None and not organize_flow["continuable"]:
            next_action = (
                "this organizing flow has already ended; its read-only summary and "
                "recorded results stay available in Task Center, and these files "
                "re-enter through a fresh organize from Files"
            )
        analysis_available, analysis_refusal, analysis_next_action, analysis_pending = (
            self._media_discovery.analysis_availability(discovery)
            if self._media_discovery is not None
            else (False, "discovery_not_preparation", None, False)
        )
        # The per-request admission outcome: which items of *this* request were
        # admitted, which already belonged to the same durable work, and which of
        # this request's own items were refused.  A converging request is answered
        # with its own evidence, never with the first request's; a read without a
        # request identity falls back to the shared work evidence.
        request_outcome = self._discovery_request_outcome(discovery, requested_by)
        if request_outcome is not None:
            admitted_entries = request_outcome.admitted
            existing_entries = request_outcome.existing
            refused_documents = [item.document() for item in request_outcome.refused]
            selection_scope_count = len(request_outcome.scope)
            echoed_request_id = request_outcome.request_id
        else:
            admitted_entries = progress.scope_entries
            existing_entries = ()
            refused_documents = [item.document() for item in progress.refused_entries]
            selection_scope_count = len(progress.scope_entries)
            echoed_request_id = discovery.admission_request_id
        document: dict[str, object] = {
            "journey": "discovery",
            "discoveryId": discovery.discovery_id,
            "resourceLibraryId": discovery.resource_library_id,
            "storageId": discovery.storage_id,
            "configurationSnapshotId": discovery.snapshot_id,
            "status": discovery.status.value,
            "version": discovery.version,
            "createdAt": discovery.created_at.isoformat(),
            "updatedAt": discovery.updated_at.isoformat(),
            "selection": {
                "scopeCount": selection_scope_count,
                "scopes": [
                    {"path": item.path, "kind": item.kind.value} for item in admitted_entries
                ],
                # Items of the same request that the same durable work already
                # holds.  They are not duplicated execution and are not a refusal
                # either: the operator sees the exact existing work.
                "existing": [
                    {"path": item.path, "kind": item.kind.value} for item in existing_entries
                ],
                "existingCount": len(existing_entries),
                # RO-2/AC-16: the selected items this request refused, with their
                # own bounded reason and next action.  They are durable evidence of
                # this request, never a silent drop, so the operator sees the exact
                # refused item beside the eligible siblings that really became
                # organizing work.
                "refused": refused_documents,
                "refusedCount": len(refused_documents),
            },
            "budgets": discovery.budgets.document(),
            "progress": {
                "phase": progress.phase,
                "visitedEntries": counters.visited_entries,
                "visitedDirectories": counters.visited_directories,
                "pageFetches": counters.page_fetches,
                "primarySources": len(discovery.sources),
                "excludedEntries": counters.excluded_entries,
                "unstableEntries": counters.unstable_entries,
                "errorEntries": counters.error_entries,
                "activeSeconds": round(counters.active_seconds, 3),
                "incomplete": incomplete is not DiscoveryIncompleteReason.NONE,
                "incompleteReason": (
                    None if incomplete is DiscoveryIncompleteReason.NONE else incomplete.value
                ),
                # The durable, monotonic material refusals of this walk.  They
                # survive a later ordinary read failure, a later pass and a
                # restart, so the operator can always see why Finalize stays
                # refused even when the current dominant fact is a read failure.
                "refusalReasons": [item.value for item in progress.refusal_reasons],
                "materialRefusal": (None if material_refusal is None else material_refusal.value),
                "findings": [item.document() for item in progress.findings],
                "reasons": [item.document() for item in progress.reasons],
                "message": progress.message,
            },
            "primarySourceCount": len(discovery.sources),
            # The caller's own admission request identity, echoed so a client
            # that lost the admission response can prove which durable record
            # its request actually became.  It is the client's own value and
            # reveals nothing about the server, the pin or the Storage path.
            "admissionRequestId": echoed_request_id,
            # The exact durable shape of *this* request's result, so a client can
            # read admitted/existing/refused beside the shared progress without
            # merging another request's evidence.
            "request": (None if request_outcome is None else request_outcome.document()),
            # The durable organizing Task this admitted Files selection created, so
            # the operator (and a reload) can open the exact task context instead
            # of inferring one from a recent list.
            "organizeTaskId": discovery.organize_task_id,
            # PATCH-20261109-3: the backend-computed continuation eligibility of
            # that exact flow.  The summary page and the Task Center consume this
            # same durable fact instead of guessing from the record's own walk
            # status: an ended flow keeps its read-only evidence and its ordinary
            # Files re-organize path, and never offers a confirmation the backend
            # would refuse.
            "organizeFlow": organize_flow,
            "autoPrepare": discovery.auto_prepare,
            "prepared": discovery.prepared,
            "previewId": discovery.preview_id,
            "intentId": discovery.intent_id,
            "frozen": frozen,
            "frozenAt": (
                discovery.frozen_at.isoformat() if discovery.frozen_at is not None else None
            ),
            "cancelRequested": discovery.cancel_requested,
            # The durable instant at which waiting work may be re-observed.  It
            # is published so the operator can see that a still-waiting
            # discovery is deliberately idle rather than stalled.
            "nextObservationAt": (
                discovery.next_observation_at.isoformat()
                if discovery.next_observation_at is not None
                else None
            ),
            "worker": worker,
            "actions": {
                # Cancellation keeps its cooperative boundary and remains the
                # only stop control.
                "cancel": {
                    "available": can_manage and not terminal and not discovery.cancel_requested,
                    "method": "POST",
                    "path": (
                        f"/api/operations/organize/discoveries/{discovery.discovery_id}/cancel"
                    ),
                    "requiresVersion": True,
                    "sideEffects": "none",
                },
                "finalize": {
                    "available": can_manage
                    and not frozen
                    and bool(discovery.sources)
                    and discovery.status
                    in {DiscoveryStatus.COMPLETED, DiscoveryStatus.PARTIAL_SUCCESS}
                    # A budget/safety/cursor/unsafe-entry-limited walk recorded
                    # a truncated or unconfined prefix, never a complete scope:
                    # the backend refuses to freeze it, so the action is not
                    # advertised either.  The refusal is durable and monotonic,
                    # so a later ordinary read failure cannot re-enable it.  An
                    # ordinary read-failure-only subset keeps its explicit-review
                    # path and stays available.
                    and material_refusal is None,
                    "method": "POST",
                    "path": (
                        f"/api/operations/organize/discoveries/{discovery.discovery_id}/finalize"
                    ),
                    "requiresVersion": True,
                    "sideEffects": "none",
                    "durableOutcome": (
                        "one immutable deduplicated source list is linked to a durable manual "
                        "intent; a separate exact Preview and confirmed execution are still "
                        "required"
                    ),
                    "refusal": (
                        "discovery_budget_limited" if material_refusal is not None else None
                    ),
                },
                "prepare": {
                    # A full preparation that already linked its read-only plan
                    # summary can re-run the analysis after an operator
                    # correction on its linked intent.  Availability is the
                    # exact same predicate ``request_analysis`` enforces, so an
                    # advertised action can never disagree with the real
                    # admission.  It never grants execution authority.
                    "available": can_manage and analysis_available,
                    "method": "POST",
                    "path": (
                        f"/api/operations/organize/discoveries/{discovery.discovery_id}/analyze"
                    ),
                    "requiresVersion": True,
                    "sideEffects": "none",
                    "durableOutcome": (
                        "the resident Worker re-runs the complete zero-mutation analysis "
                        "under the same pinned configuration and links a new exact Preview"
                    ),
                    "reason": analysis_refusal,
                    "nextAction": analysis_next_action,
                    "pendingReason": ("discovery_analysis_pending" if analysis_pending else None),
                },
            },
            "nextAction": next_action,
            "failure": discovery.error,
            "sideEffects": "none",
            "zeroMutation": True,
            "execution": "not_available_from_discovery",
        }
        if include_sources:
            document["sources"] = [
                {
                    "path": str(value.get("path", "")),
                    "filename": str(value.get("filename", "")),
                    "extension": str(value.get("extension", "")),
                    "size": int(value.get("size", 0)),
                    "modifiedAt": value.get("modifiedAt"),
                }
                for value in discovery.sources
            ]
        return document

    def files_work(
        self,
        principal: ResolvedApiPrincipal,
        *,
        resource_library_id: str,
        limit: int,
        before: tuple[datetime, str] | None,
        request_id: str | None,
    ) -> dict[str, object]:
        """This principal's durable Files organizing work for one library.

        ``request_id`` is the lost-admission reconciliation read: it proves the exact
        admission *this* request created.  Without it the caller gets a bounded,
        cursor-paged list of its own work, so Files can reopen several known runs and
        never needs a recent-N guess.  A proved absence is an honest empty answer,
        and nothing in this read creates, resumes or re-submits work.
        """

        service = self._media_discovery
        if service is None:
            return {"items": [], "nextBefore": None}
        reader = getattr(service, "find_by_request_id", None)
        if request_id is not None and callable(reader):
            try:
                found = reader(actor=principal.principal_id, admission_request_id=request_id)
            except DiscoveryError as error:
                raise ValueError(error.code) from error
            if found is None or found.resource_library_id != resource_library_id:
                return {"items": [], "nextBefore": None}
            return {
                "items": [self._files_organize_work_item(found, principal, request_id)],
                "nextBefore": None,
            }
        lister = getattr(service, "list_files_work", None)
        if not callable(lister):
            return {"items": [], "nextBefore": None}
        try:
            values = lister(
                actor=principal.principal_id,
                resource_library_id=resource_library_id,
                limit=limit + 1,
                before=before,
            )
        except DiscoveryError as error:
            raise ValueError(error.code) from error
        page = tuple(values)[:limit]
        next_before = None
        if len(values) > limit and page:
            last = page[-1]
            next_before = f"{last.created_at.isoformat()}|{last.discovery_id}"
        return {
            "items": [self._files_organize_work_item(value, principal, None) for value in page],
            "nextBefore": next_before,
        }

    def _files_organize_work_item(
        self,
        discovery: MediaDiscovery,
        principal: ResolvedApiPrincipal,
        request_id: str | None,
    ) -> dict[str, object]:
        """One bounded Files work row: identity, stage and next action only.

        Files needs to reopen the exact context, so this publishes the durable
        identities and the real stage, never a claim token, a pin digest, a
        fingerprint or a physical Storage path.
        """

        document = self.discovery(
            discovery, principal, include_sources=False, requested_by=request_id
        )
        scope = discovery.progress.scope_entries
        return {
            "discoveryId": discovery.discovery_id,
            "resourceLibraryId": discovery.resource_library_id,
            "organizeTaskId": discovery.organize_task_id,
            "intentId": discovery.intent_id,
            "previewId": discovery.preview_id,
            "status": discovery.status.value,
            "phase": discovery.progress.phase,
            "autoPrepare": discovery.auto_prepare,
            "prepared": discovery.prepared,
            "createdAt": discovery.created_at.isoformat(),
            "updatedAt": discovery.updated_at.isoformat(),
            "version": discovery.version,
            "scopeCount": len(scope),
            "scopes": [{"path": entry.path, "kind": entry.kind.value} for entry in scope[:20]],
            "selection": document["selection"],
            "admissionRequestId": document["admissionRequestId"],
            "nextAction": document["nextAction"],
            "failure": document["failure"],
        }

    def _discovery_request_outcome(
        self, discovery: MediaDiscovery, requested_by: str | None
    ) -> DiscoveryAdmissionOutcome | None:
        """One exact request's own resolved admission outcome, if it names one.

        The lookup is principal-bound and identity-bound: a request identity proves
        only the record it actually created, so a caller can never read another
        principal's or another request's per-item result.  ``None`` means no
        per-request evidence was recorded (an automatic admission, or a read without
        an identity), and the shared work evidence is then the honest answer.
        """

        if not requested_by:
            return None
        reader = getattr(self._repository, "find_media_discovery_admission_outcome", None)
        if not callable(reader):
            return None
        try:
            outcome = reader(actor=discovery.actor, admission_request_id=requested_by)
        except Exception:  # noqa: BLE001 - an unprovable outcome is a bounded absence
            return None
        return outcome

    def _discovery_worker_evidence(self) -> dict[str, object]:
        """Whether a live resident Worker can actually consume this discovery.

        Process health alone never implies discovery can run: a live,
        schema-compatible Worker that does not advertise the ``media_discovery``
        command family would leave the admitted discovery queued forever.  The
        projection therefore reports the *command-specific* readiness of the
        same WorkerService the discovery Worker registers with, so the operator
        sees the real condition (missing/stale/schema/unsupported command) and
        its own meaningful next action.  Existing manual/transfer readiness is
        unaffected: this answers only the discovery command family.
        """

        service = self._worker_service
        evaluator = getattr(service, "evaluate_command_readiness", None)
        if service is None or not callable(evaluator):
            return {
                "ready": False,
                "condition": "no_worker",
                "durableState": "processing worker service is unavailable",
                "nextAction": "start the resident Processing Worker",
            }
        try:
            readiness = evaluator(("media_discovery",))
        except Exception:
            return {
                "ready": False,
                "condition": "no_worker",
                "durableState": "processing worker readiness could not be read",
                "nextAction": "inspect the resident Processing Worker and retry",
            }
        return {
            "ready": bool(readiness.get("ready")),
            "condition": readiness.get("condition"),
            "durableState": readiness.get("durableState"),
            "nextAction": readiness.get("nextAction"),
        }

    @staticmethod
    def _discovery_next_action(
        discovery: MediaDiscovery, *, terminal: bool, frozen: bool, worker_ready: bool
    ) -> str:
        if discovery.auto_prepare:
            if discovery.preview_id is not None:
                return (
                    "open the linked exact plan summary, review it and explicitly confirm the "
                    "ready subset to organize"
                )
            if discovery.status is DiscoveryStatus.ANALYZING:
                if not worker_ready:
                    return "start or repair the resident Processing Worker so the analysis can run"
                return "the resident Processing Worker is running the complete analysis"
            if discovery.terminal and discovery_material_refusal(discovery.progress) is not None:
                return (
                    "the selected scope exceeded a discovery budget; narrow the scope and start "
                    "a new preparation instead of freezing this incomplete subset"
                )
        if frozen:
            return "open the linked manual intent to review choices and create an exact Preview"
        if discovery.status is DiscoveryStatus.CANCELLED:
            return "start a new bounded discovery from Files if this scope is still wanted"
        if discovery.status is DiscoveryStatus.FAILED:
            return "inspect the recorded failure and start a new bounded discovery"
        if discovery.cancel_requested:
            # An accepted cancellation that is not yet terminal is settled by the
            # resident Worker at its next safe boundary.  The readback states the
            # pending acknowledgement truthfully instead of promising more work.
            return (
                "the accepted cancellation is acknowledged by the resident Processing "
                "Worker at its next safe boundary; known findings are preserved and no "
                "execution authority is created"
            )
        if terminal and discovery_material_refusal(discovery.progress) is not None:
            # A budget/safety-limited walk is never an executable subset: the
            # native next action is the honest narrowing action, not finalize.
            return (
                "the selected scope exceeded a discovery budget; narrow the scope and start "
                "a new bounded discovery instead of freezing this incomplete subset"
            )
        if terminal and not discovery.sources:
            return "narrow the selected scope or correct the configured filters, then retry"
        if terminal:
            return "finalize the frozen source list, then review choices and Preview"
        if not worker_ready:
            return "start or repair the resident Processing Worker so discovery can continue"
        return "the resident Processing Worker continues this bounded discovery"
