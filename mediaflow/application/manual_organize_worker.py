"""Run admitted organizing work and settle each fenced item outcome."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from uuid import uuid4

from mediaflow.application.result_publication import (
    RESULT_PUBLICATION_STAGE,
    ResultPublicationFailed,
)
from mediaflow.domain.manual_execution import (
    ManualExecution,
    ManualExecutionAuthorization,
    ManualExecutionAuthorizationAudit,
    ManualExecutionEffect,
    ManualExecutionError,
    ManualExecutionItem,
    ManualExecutionItemStatus,
    ManualExecutionStatus,
)
from mediaflow.domain.manual_safety import (
    safe_manual_error,
)
from mediaflow.domain.organizer import (
    AttachmentPlan,
    AttachmentType,
    ExecutionEffectCertainty,
    ExecutionResult,
    ExecutionStatus,
    OrganizeOperationType,
    OrganizePlan,
    PlanOperation,
    PlanStatus,
    StorageLocation,
)
from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTaskItem,
    PersistentTaskStatus,
    TaskItemStatus,
    task_item_counts,
    task_work_status,
)
from mediaflow.domain.task_scheduling import TaskClaimFenceLost, TaskControlRejected

_MAX_EFFECTS = 256


_CLAIM_LEASE_SECONDS = 300.0


_TERMINAL_ITEM_STATUSES = frozenset(
    {
        ManualExecutionItemStatus.SUCCESS,
        ManualExecutionItemStatus.SKIPPED,
        ManualExecutionItemStatus.FAILED,
        ManualExecutionItemStatus.PARTIAL,
        ManualExecutionItemStatus.CANCELLED,
    }
)


_TERMINAL_EXECUTION_STATUSES = frozenset(
    {
        ManualExecutionStatus.COMPLETED,
        ManualExecutionStatus.PARTIAL_SUCCESS,
        ManualExecutionStatus.FAILED,
        ManualExecutionStatus.CANCELLED,
    }
)


#: The bounded, secret-free outcome recorded when one organizing attempt ended
#: on a technical stop (the pass raised while the item held a mutation boundary)
#: and never published its own Result.  The wording states the honest facts —
#: the attempt ended, no result was recorded, the actual effect is unknown —
#: without asserting a remote Storage outcome or inviting a replay.  The Task
#: kernel's retirement and the execution-item projection share one wording so
#: the same attempt never carries two stories about its own end.
TECHNICAL_STOP_ITEM_ERROR = (
    "the organizing attempt ended on a technical stop; no result was recorded "
    "and the actual effect is unknown"
)


@dataclass(frozen=True)
class ManualExecutionSettlement:
    """The exact durable projection of one settled execution boundary.

    ``items`` contains only the execution items whose status changes.  A
    completed/successful sibling is deliberately left out so the same Task and
    its recorded Result/attachment effects stay history; the caller publishes
    these rows together with the Task's own settlement.  The two legitimate
    projections are an accepted cancellation and the technical-stop close of
    one pass whose calls already returned while its Result publication failed.
    """

    execution: ManualExecution
    items: tuple[ManualExecutionItem, ...]


def _safe_error(value: object) -> str:
    return safe_manual_error(value, "manual execution failed")


class ManualOrganizeWorkerMixin:
    """Run admitted organizing work and settle each fenced item outcome."""

    def run_admitted(
        self,
        execution_id: str,
        *,
        worker_id: str | None = None,
        claim_token: str | None = None,
        heartbeat: Callable[[], bool] | None = None,
        lease_seconds: float = _CLAIM_LEASE_SECONDS,
        task_context,
    ) -> ManualExecution:
        """Run one already admitted exact execution as its Processing Worker.

        The reviewed Preview items, the pinned runtime snapshot and the
        server-held authority are reconstructed from durable state; no request
        value participates.  ``claim_token`` fences the transition from
        "nothing was mutated yet" to "OrganizerExecutor may run" so a second
        Worker can never take over an execution that already crossed the
        mutation boundary, and every pending item is rechecked immediately
        before its own not-yet-performed mutation.  A recheck failure publishes
        one truthful pre-mutation failure for that item only; independent
        siblings keep their own outcome, while a sibling that shares any exact
        path with an earlier item's unverified effect is refused before its own
        request and left for inspection.
        """

        execution = self.get(execution_id)
        if execution.status in {
            ManualExecutionStatus.COMPLETED,
            ManualExecutionStatus.PARTIAL_SUCCESS,
            ManualExecutionStatus.FAILED,
            ManualExecutionStatus.CANCELLED,
        }:
            return execution
        if execution.status is not ManualExecutionStatus.ADMITTED:
            raise ManualExecutionError(
                "the manual execution is already owned by another execution boundary",
                code="concurrent_execution",
                next_action="inspect the durable execution; automatic replay is refused",
            )
        if claim_token is not None:
            beginner = getattr(self._repository, "begin_manual_execution", None)
            if not callable(beginner):
                raise ManualExecutionError(
                    "the Processing Worker claim boundary is unavailable",
                    code="execution_unavailable",
                    status=503,
                    next_action="restore the runtime Task repository, then retry",
                )
            if not beginner(execution.execution_id, claim_token, self._clock()):
                raise ManualExecutionError(
                    "the manual execution lease is no longer owned by this Worker",
                    code="concurrent_execution",
                    next_action="inspect the durable execution; automatic replay is refused",
                )
        del worker_id, lease_seconds
        execution = replace(
            execution,
            status=ManualExecutionStatus.RUNNING,
            next_action=(
                "the Processing Worker owns this exact execution; inspect each independent "
                "item outcome"
            ),
            updated_at=self._clock(),
        )
        self._repository.update_manual_execution(execution)
        authority = self._load_execution_authority(execution)
        try:
            selected, storages, runtime = self._reconstruct_reviewed_scope(authority)
        except ManualExecutionError as error:
            return self._fail_pending_before_mutation(execution, error, task_context=task_context)
        return self._run_worker_items(
            execution,
            selected,
            storages=storages,
            runtime=runtime,
            authority=authority,
            heartbeat=heartbeat,
            task_context=task_context,
        )

    def cancellation_settlement(
        self, execution_id: str, *, now: datetime | None = None
    ) -> ManualExecutionSettlement | None:
        """Project the safe cancellation of an execution that is not running.

        This is a zero-mutation projection, not an execution boundary.  It is
        only offered once no item is still inside an OrganizerExecutor call and
        no unproved effect exists; an item that already recorded its own result
        is preserved exactly, and every item that was never started becomes a
        cancelled sibling with effect certainty ``none``.  ``None`` means the
        current effect is not yet certain, so the caller keeps the Task claim,
        its slot and its mutation marker for inspection instead of fabricating
        a cancelled outcome.
        """

        current = now or self._clock()
        if current.tzinfo is None:
            raise ValueError("manual execution cancellation timestamp needs timezone")
        execution = self.get(execution_id)
        if execution.status in _TERMINAL_EXECUTION_STATUSES:
            return ManualExecutionSettlement(execution, ())
        changed: list[ManualExecutionItem] = []
        for item in execution.items:
            if item.status in _TERMINAL_ITEM_STATUSES:
                # A recorded success/skip/failure/partial sibling is history and
                # is never rewritten by the operator's cancellation.
                continue
            if item.status is not ManualExecutionItemStatus.ADMITTED:
                return None
            if item.effect_certainty in {
                ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED.value,
                ExecutionEffectCertainty.UNKNOWN.value,
            } and (item.result_id is not None or item.completed_operations):
                return None
            changed.append(
                replace(
                    item,
                    status=ManualExecutionItemStatus.CANCELLED,
                    stage="cancelled",
                    result_id=None,
                    effect_certainty=ExecutionEffectCertainty.NONE.value,
                    completed_operations=(),
                    uncertain_effects=(),
                    error="task cancelled",
                    next_action=(
                        "this item was not executed; the accepted cancellation stops the "
                        "remaining work at its safe boundary"
                    ),
                    updated_at=current,
                )
            )
        cancelled = replace(
            execution,
            items=tuple(
                next(
                    (
                        value
                        for value in changed
                        if value.execution_item_id == item.execution_item_id
                    ),
                    item,
                )
                for item in execution.items
            ),
            status=ManualExecutionStatus.CANCELLED,
            next_action=(
                "cancelled at the operator's safe boundary; completed item results are "
                "preserved and unfinished siblings were not executed"
            ),
            error="task cancelled",
            updated_at=current,
            completed_at=current,
        )
        return ManualExecutionSettlement(cancelled, tuple(changed))

    def technical_stop_settlement(
        self,
        execution_id: str,
        *,
        ended_item_id: str,
        publication: ResultPublicationFailed | None = None,
        cancelled: bool = False,
        now: datetime | None = None,
    ) -> ManualExecutionSettlement | None:
        """Project the honest close of one technically ended execution pass.

        The owning pass raised, so every call of this round has returned —
        including the marked attempt's OrganizerExecutor call — while that
        attempt's Result publication failed.  The marked attempt closes as a
        bounded technical stop: no Result is manufactured, known executor
        effects are kept and unproved effects stay unknown. A
        never-started sibling closes as not executed with zero effect — or, when
        the operator's cancel was accepted, as cancelled by that accepted
        control.  A terminal execution is returned unchanged; ``None`` means
        this execution cannot be closed honestly (an unexpected unfinished item
        that this projection does not own), so the caller keeps the boundary for
        inspection instead of settling a Task beside a lying execution record.
        """

        current = now or self._clock()
        if current.tzinfo is None:
            raise ValueError("manual execution technical-stop timestamp needs timezone")
        execution = self.get(execution_id)
        if execution.status in _TERMINAL_EXECUTION_STATUSES:
            return ManualExecutionSettlement(execution, ())
        changed: list[ManualExecutionItem] = []
        for item in execution.items:
            if item.status in _TERMINAL_ITEM_STATUSES:
                continue
            if item.status is ManualExecutionItemStatus.RUNNING:
                if item.task_item_id != ended_item_id:
                    return None
                evidence = publication.evidence if publication is not None else None
                result = publication.result if publication is not None else None
                changed.append(
                    replace(
                        item,
                        status=(
                            ManualExecutionItemStatus.PARTIAL
                            if evidence is not None and evidence.primary_completed
                            else ManualExecutionItemStatus.FAILED
                        ),
                        stage=RESULT_PUBLICATION_STAGE
                        if evidence is not None
                        else "uncertain_effects",
                        effect_certainty=(
                            evidence.effect_certainty
                            if evidence is not None
                            else ExecutionEffectCertainty.UNKNOWN.value
                        ),
                        completed_operations=(
                            result.completed_operations
                            if result is not None
                            else item.completed_operations
                        ),
                        uncertain_effects=tuple(
                            dict.fromkeys(
                                (*item.uncertain_effects, *result.uncertain_effects)
                                if result is not None
                                else (*item.uncertain_effects, RESULT_PUBLICATION_STAGE)
                            )
                        ),
                        error=str(publication)
                        if publication is not None
                        else TECHNICAL_STOP_ITEM_ERROR,
                        next_action="inspect the recorded effects; do not replay this attempt",
                        updated_at=current,
                    )
                )
                continue
            if item.status is ManualExecutionItemStatus.ADMITTED:
                changed.append(
                    replace(
                        item,
                        status=(
                            ManualExecutionItemStatus.CANCELLED
                            if cancelled
                            else ManualExecutionItemStatus.FAILED
                        ),
                        stage="cancelled" if cancelled else "admission_interrupted",
                        effect_certainty=ExecutionEffectCertainty.NONE.value,
                        error=(
                            "task cancelled"
                            if cancelled
                            else "this item was not executed; the pass ended before its "
                            "OrganizerExecutor call and nothing was mutated for it"
                        ),
                        next_action=(
                            "the accepted cancellation stopped this item; it was not executed "
                            "and is not replayed automatically"
                            if cancelled
                            else "continue the remaining sources of this Task from its Task Center"
                        ),
                        updated_at=current,
                    )
                )
                continue
            return None
        if not changed:
            return ManualExecutionSettlement(execution, ())
        closed = tuple(
            next(
                (value for value in changed if value.execution_item_id == item.execution_item_id),
                item,
            )
            for item in execution.items
        )
        if cancelled:
            settled = replace(
                execution,
                items=closed,
                status=ManualExecutionStatus.CANCELLED,
                next_action=(
                    "cancelled at the operator's safe boundary; the ended attempt keeps its "
                    "unknown-effect evidence and unfinished siblings were not executed"
                ),
                error="task cancelled",
                updated_at=current,
                completed_at=current,
            )
            return ManualExecutionSettlement(settled, tuple(changed))
        settled = replace(
            execution,
            items=closed,
            **self._aggregate_execution(closed),
            error=(
                "the organizing pass ended before its durable outcomes were published; "
                "inspect the recorded effects; never replay the ended attempt"
            ),
            updated_at=current,
        )
        return ManualExecutionSettlement(settled, tuple(changed))

    def _load_execution_authority(self, execution) -> ManualExecutionAuthorization:
        """Reload the exact consumed one-shot authority that admitted the execution."""

        getter = getattr(self._repository, "get_manual_execution_authorization", None)
        value = getter(execution.authorization_id) if callable(getter) else None
        if value is None or value.execution_id != execution.execution_id:
            raise ManualExecutionError(
                "the admitted execution no longer has its exact persisted authority",
                code="authorization_unavailable",
                status=503,
                next_action="inspect the durable execution; automatic replay is refused",
            )
        if (
            value.preview_id != execution.preview_id
            or value.intent_version != execution.intent_version
            or value.configuration_snapshot_id != execution.configuration_snapshot_id
            or value.configuration_snapshot_digest != execution.configuration_snapshot_digest
            or value.allow_overwrite != execution.allow_overwrite
            or value.allow_source_cleanup != execution.allow_source_cleanup
        ):
            raise ManualExecutionError(
                "the admitted execution authority binding changed",
                code="authorization_changed",
                next_action="inspect the durable execution; automatic replay is refused",
            )
        return value

    def _reconstruct_reviewed_scope(self, authority):
        """Reload the exact reviewed items, pinned runtime and Storage adapters.

        The Worker already owns a durably admitted execution, so this reload
        reads the immutable Preview record (see ``_durable_preview``) and relies
        on the per-item revalidation below instead of a read-time projection.
        """

        preview = self._durable_preview(authority.preview_id)
        self._validate_preview_parent(
            preview, authority.configuration_snapshot_id, authority.configuration_snapshot_digest
        )
        selected = self._selected_authorized_items(preview, authority)
        runtime = self._load_runtime(
            authority.configuration_snapshot_id, authority.configuration_snapshot_digest
        )
        storage_ids: set[str] = set()
        for item in selected:
            storage_ids.update(self._plan_storage_ids(item.plan))
        storages = self._create_storages(runtime, storage_ids)
        return selected, storages, runtime

    def _fail_pending_before_mutation(
        self,
        execution: ManualExecution,
        error: ManualExecutionError,
        *,
        task_context=None,
    ) -> ManualExecution:
        """Publish one truthful pre-mutation failure for every unfinished item.

        The recheck found that the exact reviewed work can no longer run.  No
        Storage mutation happened, so every unfinished item is closed with
        effect certainty ``none`` and a fresh-Preview next action instead of
        silently claiming success or leaving the execution running forever.
        """

        if task_context is not None:
            # The Task kernel owns the Task/item/Result publication.  Publishing
            # each pre-mutation failure through the ordinary fenced item path
            # keeps a kernel-managed Task from being rewritten by the legacy
            # recovery writer; nothing here invokes Storage.
            for item in execution.items:
                if item.status in _TERMINAL_ITEM_STATUSES:
                    continue
                plan = self._recovery_plan(item)
                result = ExecutionResult(
                    ExecutionStatus.FAILED,
                    plan.operation,
                    plan.source,
                    plan.target,
                    plan_id=plan.plan_id,
                    resolved_destination=plan.target,
                    errors=(_safe_error(error),),
                    effect_certainty=ExecutionEffectCertainty.NONE,
                )
                execution = self._publish_item_outcome(
                    execution,
                    item,
                    plan,
                    result,
                    self._plan_locks(plan),
                    stage="revalidation_failed",
                    task_context=task_context,
                )
            return self.get(execution.execution_id)
        plans = {item.item_id: self._recovery_plan(item) for item in execution.items}
        return self._reconcile_unfinished(
            execution,
            plans,
            audit_action="worker_recheck_rejected",
            audit_details={
                "boundary": "before_organizer_executor",
                "code": getattr(error, "code", "manual_execution_rejected"),
            },
        )

    def _run_worker_items(
        self,
        execution: ManualExecution,
        selected: Sequence,
        *,
        storages,
        runtime,
        authority: ManualExecutionAuthorization,
        heartbeat: Callable[[], bool] | None,
        task_context=None,
    ) -> ManualExecution:
        for preview_item in selected:
            execution = self.get(execution.execution_id)
            item = next(
                (value for value in execution.items if value.item_id == preview_item.item_id),
                None,
            )
            if item is None or item.status in _TERMINAL_ITEM_STATUSES:
                continue
            if heartbeat is not None and not heartbeat():
                raise ManualExecutionError(
                    "the Processing Worker lease was lost before the next mutation",
                    code="claim_lost",
                    next_action="inspect the durable execution; automatic replay is refused",
                )
            unproved = self._unproved_paths(execution, exclude=item)
            try:
                self._validate_plan_authority(
                    preview_item.plan, authority.allow_overwrite, authority.allow_source_cleanup
                )
                plan = self._plan_from_document(preview_item.plan, preview_item, runtime)
                self._validate_runtime_policy(plan, preview_item, runtime)
                self._validate_current_storage(plan, preview_item, authority, storages)
            except ManualExecutionError as error:
                execution = self._publish_pre_mutation_failure(
                    execution, item, error, storages, task_context=task_context
                )
                continue
            locks = self._plan_locks(plan)
            if self._path_conflict(self._mutation_paths(plan), unproved):
                # A sibling of this same confirmed batch left an unproved effect
                # on one of these exact paths.  Its evidence decides this item:
                # nothing is written for it, and the operator inspects the real
                # Storage state instead of a second blind request.
                execution = self._publish_pre_mutation_failure(
                    execution,
                    item,
                    ManualExecutionError(
                        "an earlier item of this confirmed batch left an unverified effect "
                        "on one of these paths",
                        code="path_unverified",
                        next_action=(
                            "inspect the earlier item's Result and the actual Storage state, "
                            "then request a fresh Preview"
                        ),
                    ),
                    storages,
                    stage="path_unverified",
                    task_context=task_context,
                )
                continue
            if not self._locks_owned(execution.task_id, locks):
                execution = self._publish_pre_mutation_failure(
                    execution,
                    item,
                    ManualExecutionError(
                        "the exact Storage fence was lost before execution",
                        code="concurrent_execution",
                        next_action="inspect the durable Task and request a fresh Preview",
                    ),
                    storages,
                    task_context=task_context,
                )
                continue
            execution = self._mutate_worker_item(
                execution,
                item,
                plan,
                locks,
                storages,
                protected_paths=unproved,
                heartbeat=heartbeat,
                task_context=task_context,
            )
        return self.get(execution.execution_id)

    def _live_mutation_authority(
        self,
        execution: ManualExecution,
        locks: Sequence[tuple[str, str]],
        *,
        heartbeat: Callable[[], bool] | None,
        task_context=None,
    ) -> Callable[[OrganizePlan, str], None]:
        """Recheck live ownership and control before one native request.

        The same confirmed batch is a human-authorized work list, not a blanket
        permission for every later native request: a cancel accepted or a claim
        replaced during an adapter's settle wait must stop the next request of
        the file whose earlier request already returned.  The executor turns a
        refusal into that item's own outcome, so an acknowledged earlier step
        keeps its evidence while nothing new is written.
        """

        def check(_plan: OrganizePlan, _boundary: str) -> None:
            if heartbeat is not None and not heartbeat():
                raise ManualExecutionError(
                    "the Processing Worker lease was lost before the next mutation",
                    code="claim_lost",
                    next_action=(
                        "inspect the durable TaskItem and the actual Storage state; "
                        "automatic replay is refused"
                    ),
                )
            if task_context is not None:
                scheduling, claim = task_context
                state = scheduling.state(claim.task_id)
                if state is None:
                    raise ManualExecutionError(
                        "the Task control state could not be read before the next mutation",
                        code="execution_unavailable",
                        next_action="restore the runtime Task repository, then inspect the item",
                    )
                if state.control_request is not None:
                    raise ManualExecutionError(
                        "an accepted Task control stopped the next mutation",
                        code="execution_stopped",
                        next_action=(
                            "inspect the completed item results; unfinished items were not replayed"
                        ),
                    )
                if (
                    state.claim_token != claim.claim_token
                    or state.claim_generation != claim.generation
                ):
                    raise ManualExecutionError(
                        "the Processing Worker claim was replaced before the next mutation",
                        code="claim_lost",
                        next_action=(
                            "inspect the durable TaskItem and the actual Storage state; "
                            "automatic replay is refused"
                        ),
                    )
            if not self._locks_owned(execution.task_id, locks):
                raise ManualExecutionError(
                    "the exact Storage fence was lost before the next mutation",
                    code="concurrent_execution",
                    next_action="inspect the durable Task and request a fresh Preview",
                )

        return check

    def _publish_pre_mutation_failure(
        self,
        execution: ManualExecution,
        item: ManualExecutionItem,
        error: ManualExecutionError,
        storages,
        *,
        stage: str = "revalidation_failed",
        task_context=None,
    ) -> ManualExecution:
        """Close one item that was rechecked and refused before any mutation."""

        plan = self._recovery_plan(item)
        result = ExecutionResult(
            ExecutionStatus.FAILED,
            plan.operation,
            plan.source,
            plan.target,
            plan_id=plan.plan_id,
            resolved_destination=plan.target,
            errors=(_safe_error(error),),
            effect_certainty=ExecutionEffectCertainty.NONE,
        )
        return self._publish_item_outcome(
            execution,
            item,
            plan,
            result,
            self._plan_locks(plan),
            stage=stage,
            next_action=getattr(error, "next_action", None),
            storages=storages,
            task_context=task_context,
        )

    def _mutate_worker_item(
        self,
        execution: ManualExecution,
        item: ManualExecutionItem,
        plan: OrganizePlan,
        locks: Sequence[tuple[str, str]],
        storages,
        *,
        protected_paths: Sequence[tuple[str, str]] = (),
        heartbeat: Callable[[], bool] | None = None,
        task_context=None,
    ) -> ManualExecution:
        """Publish the running boundary, run OrganizerExecutor once, then record it."""

        now = self._clock()
        task_item = self._repository.get_item(item.task_item_id)
        if task_item is None:
            raise ManualExecutionError(
                "admitted Task scope could not be reloaded",
                code="execution_unavailable",
                status=503,
            )
        running_item = replace(
            item,
            status=ManualExecutionItemStatus.RUNNING,
            stage="organizing",
            updated_at=now,
        )
        try:
            if task_context is not None:
                task_service, task_claim = task_context
                running_task_item = task_service.begin_existing_item(
                    task_claim, task_item, stage="organizing", now=now
                )
            else:
                running_task_item = replace(
                    task_item,
                    status=TaskItemStatus.PROCESSING,
                    stage="organizing",
                    attempts=task_item.attempts + 1,
                    updated_at=now,
                )
                self._repository.upsert_item(running_task_item)
            self._repository.update_manual_execution_item(running_item)
        except Exception:
            if task_context is None:
                self._reconcile_unfinished(
                    execution,
                    {item.item_id: plan},
                    audit_action="execution_start_interrupted",
                    audit_details={"boundary": "before_organizer_executor"},
                )
            raise
        if task_context is not None:
            task_service, task_claim = task_context
            task_service.begin_mutation(
                task_claim,
                running_task_item,
                plan.operation.value if hasattr(plan.operation, "value") else str(plan.operation),
                now=now,
            )
        result = (
            self._execute_plan(
                plan,
                storages,
                protected_paths=protected_paths,
                # A confirmed Files pass keeps exactly the same live boundary as
                # the scheduled one: the claim, an accepted control and the
                # exact Storage fences are rechecked immediately before every
                # native request the executor has not sent yet.
                mutation_authority=self._live_mutation_authority(
                    execution, locks, heartbeat=heartbeat, task_context=task_context
                ),
            )
            if self._locks_owned(execution.task_id, locks)
            else ExecutionResult(
                ExecutionStatus.FAILED,
                plan.operation,
                plan.source,
                plan.target,
                plan_id=plan.plan_id,
                resolved_destination=plan.target,
                errors=("the exact Storage fence was lost before mutation",),
                effect_certainty=ExecutionEffectCertainty.NONE,
            )
        )
        try:
            return self._publish_item_outcome(
                execution,
                item,
                plan,
                result,
                locks,
                task_item=running_task_item,
                storages=storages,
                task_context=task_context,
            )
        except (TaskClaimFenceLost, TaskControlRejected):
            raise
        except Exception as error:
            if task_context is not None:
                raise ResultPublicationFailed(running_task_item, plan, result, error) from error
            raise

    def _publish_item_outcome(
        self,
        execution: ManualExecution,
        item: ManualExecutionItem,
        plan: OrganizePlan,
        result: ExecutionResult,
        locks: Sequence[tuple[str, str]],
        *,
        stage: str | None = None,
        next_action: str | None = None,
        task_item: PersistentTaskItem | None = None,
        storages=None,
        task_context=None,
    ) -> ManualExecution:
        """Persist exactly one independent item outcome with its Result and effects."""

        result_record = self._result_record(execution, item, plan, result)
        effects = self._effects(item, plan, result)
        terminal_item = replace(
            item,
            status=self._item_status(result.status),
            stage=stage or self._item_stage(result),
            result_id=result_record.result_id,
            effect_certainty=result.effect_certainty.value,
            completed_operations=result.completed_operations,
            uncertain_effects=result.uncertain_effects,
            error=self._result_error(result),
            next_action=next_action or self._next_action(result),
            effects=effects,
            updated_at=self._clock(),
        )
        current_task_item = task_item or self._repository.get_item(item.task_item_id)
        task = self._repository.get_task(execution.task_id)
        if current_task_item is None or task is None:
            raise ManualExecutionError(
                "admitted Task scope could not be reloaded",
                code="execution_unavailable",
                status=503,
            )
        if task_context is not None and current_task_item.status is not TaskItemStatus.PROCESSING:
            task_service, task_claim = task_context
            current_task_item = task_service.begin_existing_item(
                task_claim,
                current_task_item,
                stage=stage or "organizing",
                now=terminal_item.updated_at,
            )
        terminal_task_item = replace(
            current_task_item,
            status=self._task_item_status(terminal_item.status),
            stage=terminal_item.stage,
            updated_at=terminal_item.updated_at,
            plan_id=plan.plan_id,
            destination_storage_id=plan.target_storage_id,
            destination_path=plan.target,
            execution_status=result.status.value,
            error=terminal_item.error,
        )
        current_items = tuple(
            terminal_item if value.item_id == terminal_item.item_id else value
            for value in execution.items
        )
        execution = replace(
            execution,
            items=current_items,
            **self._aggregate_execution(current_items),
            updated_at=terminal_item.updated_at,
        )
        task = self._task_after_item(
            task,
            terminal_task_item,
            current_items,
            execution,
            # A kernel-managed Task's aggregate describes every concrete source
            # it owns, not only the subset this execution confirmed.  The
            # terminal row is overlaid because it is published in the same
            # transaction below.
            durable_items=(
                self._durable_task_items(task.task_id, overrides=(terminal_task_item,))
                if task_context is not None
                else None
            ),
        )
        task_fence = None
        if task_context is not None:
            task_service, task_claim = task_context
            task_fence = task_claim.fence(self._clock())
        try:
            self._repository.complete_manual_execution_item(
                execution,
                terminal_item,
                terminal_task_item,
                task,
                result_record,
                effects,
                tuple(locks),
                task_fence=task_fence,
            )
        except (TaskClaimFenceLost, TaskControlRejected):
            raise
        except Exception:
            if task_context is not None:
                # The transaction publishes the exact Result link with the
                # execution item. Read it back if the acknowledgement was lost.
                loaded = self._repository.get_manual_execution(execution.execution_id)
                if loaded is not None and any(
                    stored.execution_item_id == terminal_item.execution_item_id
                    and stored.result_id == result_record.result_id
                    for stored in loaded.items
                ):
                    return loaded
                raise
            recovery_execution = replace(
                execution,
                items=tuple(
                    item if value.item_id == terminal_item.item_id else value
                    for value in execution.items
                ),
            )
            uncertain_result = self._uncertain_publication_result(result)
            self._reconcile_unfinished(
                recovery_execution,
                {value.item_id: self._recovery_plan(value) for value in recovery_execution.items},
                uncertain_results={terminal_item.item_id: uncertain_result},
                storages=storages,
                audit_action="result_publication_interrupted",
                audit_details={"boundary": "after_organizer_executor"},
            )
            raise
        loaded = self._repository.get_manual_execution(execution.execution_id)
        if loaded is None:
            raise ManualExecutionError(
                "manual execution could not be reloaded after publication",
                code="execution_unavailable",
                status=503,
            )
        return loaded

    def _recovery_plan(self, item: ManualExecutionItem) -> OrganizePlan:
        """Reconstruct only the persisted exact plan needed to record an interruption."""

        document = item.plan
        execution = document.get("executionPlan")
        policies = document.get("policies")
        if not isinstance(execution, dict) or not isinstance(policies, dict):
            raise ManualExecutionError(
                "the persisted exact plan cannot be reconciled safely",
                code="plan_unavailable",
                status=503,
                next_action="inspect the durable execution and request a fresh Preview",
            )
        values = {
            "sourceStorageId": execution.get("sourceStorageId"),
            "targetStorageId": execution.get("targetStorageId"),
            "sourcePath": execution.get("sourcePath"),
            "targetPath": execution.get("targetPath"),
            "planId": execution.get("planId") or document.get("planId"),
        }
        if any(not isinstance(value, str) or not value.strip() for value in values.values()):
            raise ManualExecutionError(
                "the persisted exact plan is incomplete",
                code="plan_unavailable",
                status=503,
                next_action="inspect the durable execution and request a fresh Preview",
            )
        try:
            operation = PlanOperation(execution["operation"])
            source_location = StorageLocation(values["sourceStorageId"], values["sourcePath"])
            destination_location = StorageLocation(values["targetStorageId"], values["targetPath"])
        except (KeyError, TypeError, ValueError) as error:
            raise ManualExecutionError(
                "the persisted exact plan operation or location is invalid",
                code="plan_unavailable",
                status=503,
                next_action="inspect the durable execution and request a fresh Preview",
            ) from error
        link_operation = None
        if execution.get("linkOperation") is not None:
            try:
                link_operation = OrganizeOperationType(execution["linkOperation"])
            except ValueError as error:
                raise ManualExecutionError(
                    "the persisted exact link operation is invalid",
                    code="plan_unavailable",
                    status=503,
                ) from error
        attachments: list[AttachmentPlan] = []
        for value in execution.get("attachments", ()):
            if not isinstance(value, dict):
                continue
            try:
                attachments.append(
                    AttachmentPlan(
                        StorageLocation(value["source"]["storageId"], value["source"]["path"]),
                        StorageLocation(
                            value["destination"]["storageId"], value["destination"]["path"]
                        ),
                        AttachmentType(value["type"]),
                        operation,
                        str(value.get("suffix", "")),
                    )
                )
            except (KeyError, TypeError, ValueError):
                # Admission already validated this document.  If a legacy row is malformed,
                # retain the primary plan and the investigation-only handoff rather than guess.
                continue
        identity = None
        try:
            identity = self._media_identity(
                document.get("mediaIdentity"), item.choice.recognition_type_id
            )
        except ManualExecutionError:
            pass
        return OrganizePlan(
            source_storage_id=values["sourceStorageId"],
            target_storage_id=values["targetStorageId"],
            source=values["sourcePath"],
            target=values["targetPath"],
            recognition_type_id=str(
                document.get("recognitionType") or item.choice.recognition_type_id
            ),
            naming_policy_id=str(policies.get("namingPolicyId") or item.choice.naming_policy_id),
            classification_policy_id=str(
                policies.get("classificationPolicyId") or item.choice.classification_policy_id
            ),
            organize_policy_id=str(
                policies.get("organizePolicyId") or item.choice.organize_policy_id
            ),
            operation=operation,
            media_identity=identity,
            status=PlanStatus.NOOP if operation is PlanOperation.SKIP else PlanStatus.READY,
            plan_id=values["planId"],
            link_operation=link_operation,
            source_location=source_location,
            destination_location=destination_location,
            overwrite_authorized=bool(execution.get("overwriteAuthorized", False)),
            attachment_plans=tuple(attachments),
        )

    def _recovery_storages(
        self, execution: ManualExecution, plans: Mapping[str, OrganizePlan]
    ) -> dict[str, object]:
        values = dict(self._storages)
        # The persisted plan is the only input here; Storage is read only and unavailable Storage
        # must not prevent the durable investigation handoff.
        ids = {
            storage_id
            for plan in plans.values()
            for storage_id in {
                plan.source_storage_id,
                plan.target_storage_id,
                *(value.source.storage_id for value in plan.attachment_plans),
                *(value.destination.storage_id for value in plan.attachment_plans),
            }
        }
        try:
            runtime = self._load_runtime(
                execution.configuration_snapshot_id,
                execution.configuration_snapshot_digest,
            )
            values.update(self._create_storages(runtime, ids))
        except Exception:
            pass
        return values

    @staticmethod
    def _observed_completed_operations(plan: OrganizePlan, storages) -> tuple[str, ...]:
        if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}:
            return ()
        try:
            source = storages[plan.source_storage_id]
            target = storages[plan.target_storage_id]
            source_path = plan.source_location.path if plan.source_location else plan.source
            target_path = (
                plan.destination_location.path if plan.destination_location else plan.target
            )
            if not target.exists(target_path):
                return ()
            if plan.operation is PlanOperation.MOVE and source.exists(source_path):
                return ()
            return (plan.operation.value,)
        except Exception:
            return ()

    @staticmethod
    def _interrupted_result(
        plan: OrganizePlan, *, before_executor: bool, storages
    ) -> ExecutionResult:
        if before_executor:
            return ExecutionResult(
                ExecutionStatus.FAILED,
                plan.operation,
                plan.source,
                plan.target,
                plan_id=plan.plan_id,
                resolved_destination=plan.target,
                errors=(
                    "manual execution was interrupted before OrganizerExecutor started; "
                    "Storage was not mutated",
                ),
                effect_certainty=ExecutionEffectCertainty.NONE,
            )
        return ExecutionResult(
            ExecutionStatus.PARTIAL,
            plan.operation,
            plan.source,
            plan.target,
            completed_operations=ManualOrganizeWorkerMixin._observed_completed_operations(
                plan, storages
            ),
            plan_id=plan.plan_id,
            resolved_destination=plan.target,
            errors=(
                "manual execution was interrupted before its durable outcome was published; "
                "Storage state requires investigation",
            ),
            effect_certainty=ExecutionEffectCertainty.UNKNOWN,
            uncertain_effects=("process_interruption",),
        )

    @staticmethod
    def _uncertain_publication_result(result: ExecutionResult) -> ExecutionResult:
        uncertain_effects = tuple(dict.fromkeys((*result.uncertain_effects, "result_persistence")))
        errors = tuple(
            dict.fromkeys(
                (
                    *result.errors,
                    "durable result publication failed after OrganizerExecutor; Storage state "
                    "requires investigation",
                )
            )
        )
        return replace(
            result,
            status=ExecutionStatus.PARTIAL,
            errors=errors,
            effect_certainty=ExecutionEffectCertainty.UNKNOWN,
            uncertain_effects=uncertain_effects,
        )

    def _reconcile_unfinished(
        self,
        execution: ManualExecution,
        plan_by_item: Mapping[str, OrganizePlan],
        *,
        uncertain_results: Mapping[str, ExecutionResult] | None = None,
        storages: Mapping[str, object] | None = None,
        audit_action: str,
        audit_details: dict[str, object],
    ) -> ManualExecution:
        reconciler = getattr(self._repository, "reconcile_manual_execution", None)
        if not callable(reconciler):
            raise ManualExecutionError(
                "manual execution reconciliation persistence is unavailable",
                code="execution_unavailable",
                status=503,
                next_action=(
                    "inspect the durable Task and release the execution through an administrator"
                ),
            )
        task = self._repository.get_task(execution.task_id)
        if task is None:
            raise ManualExecutionError(
                "interrupted manual execution Task could not be reloaded",
                code="execution_unavailable",
                status=503,
            )
        storage_values = storages or {}
        overrides = uncertain_results or {}
        final_items: list[ManualExecutionItem] = []
        changed_task_items = []
        results = []
        effects = []
        for item in execution.items:
            if item.status in {
                ManualExecutionItemStatus.SUCCESS,
                ManualExecutionItemStatus.SKIPPED,
                ManualExecutionItemStatus.FAILED,
                ManualExecutionItemStatus.PARTIAL,
                ManualExecutionItemStatus.CANCELLED,
            }:
                final_items.append(item)
                continue
            plan = plan_by_item.get(item.item_id)
            if plan is None:
                raise ManualExecutionError(
                    "interrupted manual execution plan could not be reloaded",
                    code="plan_unavailable",
                    status=503,
                )
            result = overrides.get(item.item_id)
            if result is None:
                result = self._interrupted_result(
                    plan,
                    before_executor=item.status is ManualExecutionItemStatus.ADMITTED,
                    storages=storage_values,
                )
            result_record = self._result_record(execution, item, plan, result)
            item_effects = self._effects(item, plan, result)
            terminal_item = replace(
                item,
                status=self._item_status(result.status),
                stage=(
                    "admission_interrupted"
                    if item.status is ManualExecutionItemStatus.ADMITTED
                    and result.effect_certainty is ExecutionEffectCertainty.NONE
                    else self._item_stage(result)
                ),
                result_id=result_record.result_id,
                effect_certainty=result.effect_certainty.value,
                completed_operations=result.completed_operations,
                uncertain_effects=result.uncertain_effects,
                error=self._result_error(result),
                next_action=self._next_action(result),
                effects=item_effects,
                updated_at=self._clock(),
            )
            task_item = self._repository.get_item(item.task_item_id)
            if task_item is None:
                raise ManualExecutionError(
                    "interrupted manual execution TaskItem could not be reloaded",
                    code="execution_unavailable",
                    status=503,
                )
            terminal_task_item = replace(
                task_item,
                status=self._task_item_status(terminal_item.status),
                stage=terminal_item.stage,
                updated_at=terminal_item.updated_at,
                plan_id=plan.plan_id,
                destination_storage_id=plan.target_storage_id,
                destination_path=plan.target,
                execution_status=result.status.value,
                error=terminal_item.error,
            )
            final_items.append(terminal_item)
            changed_task_items.append(terminal_task_item)
            results.append(result_record)
            effects.extend(item_effects)
        # The durable repository method also protects a late recovery call against a terminal
        # execution.  Do not manufacture a second result when no item is unfinished.
        if not changed_task_items:
            return self.get(execution.execution_id)
        current_items = tuple(final_items)
        aggregate = self._aggregate_execution(current_items)
        has_uncertain = any(
            item.effect_certainty in {"unknown", "attempted_unverified"} for item in current_items
        )
        recovery_error = (
            "manual execution was interrupted before durable outcomes were published; "
            "inspect uncertain effects and do not replay automatically"
            if has_uncertain
            else "manual execution was interrupted before OrganizerExecutor started; "
            "Storage was not mutated"
        )
        updated_at = self._clock()
        final_execution = replace(
            execution,
            items=current_items,
            **aggregate,
            error=recovery_error,
            updated_at=updated_at,
        )
        latest_task_item = changed_task_items[-1]
        final_task = self._task_after_item(
            task, replace(latest_task_item, updated_at=updated_at), current_items, final_execution
        )
        audit = ManualExecutionAuthorizationAudit(
            str(uuid4()),
            execution.authorization_id,
            audit_action,
            updated_at,
            execution.actor,
            execution.execution_id,
            audit_details,
        )
        reconciler(
            final_execution,
            current_items,
            tuple(changed_task_items),
            final_task,
            tuple(results),
            tuple(effects),
            audit,
        )
        return self.get(execution.execution_id)

    def _execute_plan(self, plan, storages, *, protected_paths=(), mutation_authority=None):
        cleanup_paths = tuple(
            path for storage_id, path in protected_paths if storage_id == plan.source_storage_id
        )
        try:
            return self._executor.execute(
                plan,
                storages,
                execute=True,
                source_storage_path=plan.source_location.path
                if plan.source_location
                else plan.source,
                destination_storage_path=plan.destination_location.path
                if plan.destination_location
                else plan.target,
                resolved_destination=plan.target,
                mutation_authority=mutation_authority,
                cleanup_protected_paths=cleanup_paths,
            )
        except Exception:
            # An executor exception after admission is not safe to classify as
            # retryable: the invocation may have crossed the mutation boundary.
            return ExecutionResult(
                ExecutionStatus.PARTIAL,
                plan.operation,
                plan.source,
                plan.target,
                plan_id=plan.plan_id,
                resolved_destination=plan.target,
                errors=(
                    "OrganizerExecutor invocation failed; Storage state requires investigation",
                ),
                effect_certainty=ExecutionEffectCertainty.UNKNOWN,
                uncertain_effects=("executor_invocation",),
            )

    @staticmethod
    def _item_status(status):
        return {
            ExecutionStatus.SUCCESS: ManualExecutionItemStatus.SUCCESS,
            ExecutionStatus.SKIPPED: ManualExecutionItemStatus.SKIPPED,
            ExecutionStatus.FAILED: ManualExecutionItemStatus.FAILED,
            ExecutionStatus.PARTIAL: ManualExecutionItemStatus.PARTIAL,
        }.get(status, ManualExecutionItemStatus.FAILED)

    @staticmethod
    def _task_item_status(status):
        return {
            ManualExecutionItemStatus.SUCCESS: TaskItemStatus.SUCCESS,
            ManualExecutionItemStatus.SKIPPED: TaskItemStatus.SKIPPED,
            ManualExecutionItemStatus.FAILED: TaskItemStatus.FAILED,
            ManualExecutionItemStatus.PARTIAL: TaskItemStatus.PARTIAL,
        }.get(status, TaskItemStatus.FAILED)

    @staticmethod
    def _item_stage(result):
        if result.effect_certainty in {
            ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
            ExecutionEffectCertainty.UNKNOWN,
        }:
            return "uncertain_effects"
        if result.primary_completed and result.status is ExecutionStatus.PARTIAL:
            return "primary_completed_with_warnings"
        if result.status is ExecutionStatus.SUCCESS:
            return "completed"
        if result.status is ExecutionStatus.SKIPPED:
            return "skipped"
        return "failed"

    @staticmethod
    def _result_error(result):
        if not result.errors:
            return None
        return _safe_error("; ".join(result.errors))

    @staticmethod
    def _next_action(result):
        if result.primary_completed and result.attachment_results:
            return (
                "primary verified complete; inspect per-attachment guidance; "
                "never replay the primary"
            )
        if result.status is ExecutionStatus.SUCCESS:
            return "inspect the verified Result; no recovery replay is required"
        if result.status is ExecutionStatus.SKIPPED:
            return "item was skipped without mutation; request a fresh Preview only if needed"
        if result.effect_certainty is ExecutionEffectCertainty.NONE:
            return "inspect the pre-mutation failure, repair it, then request a fresh Preview"
        return (
            "investigate current Storage state and the Processing Checkpoint; "
            "automatic replay is refused"
        )

    def _result_record(self, execution, item, plan, result):
        identity = plan.media_identity
        policies = item.plan.get("policies", {})
        source = getattr(item, "source", None)
        source_occurrence_id = getattr(source, "occurrence_id", None)
        source_fingerprint = getattr(source, "fingerprint", None)
        source_fingerprint_state = (
            "verified"
            if getattr(source, "occurrence_state", "legacy") == "verified"
            and source_fingerprint is not None
            else "unverified"
        )
        return PersistentResultRecord(
            str(uuid4()),
            execution.task_id,
            item.task_item_id,
            plan.source_storage_id,
            plan.source_location.path if plan.source_location else plan.source,
            plan.target_storage_id,
            plan.destination_location.path if plan.destination_location else plan.target,
            plan.recognition_type_id,
            identity.provider if identity else None,
            identity.provider_id if identity else None,
            policies.get("metadataPolicyId") if isinstance(policies, dict) else None,
            plan.naming_policy_id,
            plan.classification_policy_id,
            plan.organize_policy_id,
            result.operation.value,
            result.status.value,
            self._clock(),
            identity.title if identity else None,
            self._result_error(result),
            result.completed_operations,
            len(plan.attachment_plans),
            0,
            "manual_execution",
            result.cleanup_status.value,
            len(result.cleanup_steps),
            result.effect_certainty.value,
            result.uncertain_effects,
            # The durable Result keeps the exact admitted live-Storage
            # occurrence, so a later review can only ever compare against the
            # occurrence this Result actually executed.
            source_occurrence_id=source_occurrence_id,
            source_fingerprint=source_fingerprint,
            source_fingerprint_state=source_fingerprint_state,
            primary_completed=result.primary_completed,
            attachment_results=result.attachment_results,
            source_observed_at=getattr(source, "observed_at", None),
        )

    def _effects(self, item, plan, result):
        values: list[ManualExecutionEffect] = []
        certainty = result.effect_certainty.value
        verified = result.effect_certainty is ExecutionEffectCertainty.VERIFIED_COMPLETE
        attachment_by_source = {value.source.path: value for value in plan.attachment_plans}
        outcome_by_source = {value["source_path"]: value for value in result.attachment_results}
        for operation in result.completed_operations:
            source_path = plan.source_location.path if plan.source_location else plan.source
            destination_path = (
                plan.destination_location.path if plan.destination_location else plan.target
            )
            details: dict[str, object] = {}
            action = operation
            operation_verified = verified or (
                result.primary_completed and operation == plan.operation.value
            )
            if operation.startswith("ATTACHMENT:"):
                parts = operation.split(":", 2)
                attachment = attachment_by_source.get(parts[2]) if len(parts) == 3 else None
                if attachment is None and len(parts) == 3:
                    attachment = attachment_by_source.get(parts[2].rsplit(":", 1)[0])
                if attachment is not None:
                    source_path = attachment.source.path
                    destination_path = attachment.destination.path
                    details["attachmentType"] = attachment.attachment_type.value
                    outcome = outcome_by_source.get(attachment.source.path)
                    if outcome is not None:
                        operation_verified = outcome["effect_certainty"] == "verified_complete"
                        details["attachmentStatus"] = outcome["status"]
                        details["attachmentReason"] = outcome["reason"]
            elif operation == "CREATE_DIRECTORY" and result.created_directories:
                destination_path = result.created_directories[
                    min(len(values), len(result.created_directories) - 1)
                ]
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    len(values),
                    action[:128],
                    plan.source_storage_id,
                    source_path,
                    plan.target_storage_id,
                    destination_path,
                    operation_verified,
                    "verified_complete" if operation_verified else certainty,
                    details,
                    self._clock(),
                )
            )
        for step in result.cleanup_steps:
            if len(values) >= _MAX_EFFECTS:
                break
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    len(values),
                    step.action,
                    plan.source_storage_id,
                    step.path,
                    plan.source_storage_id,
                    step.path,
                    bool(step.success and verified),
                    certainty,
                    {"reason": step.reason} if step.reason else {},
                    self._clock(),
                )
            )
        for step in result.rollback_steps:
            if len(values) >= _MAX_EFFECTS:
                break
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    len(values),
                    step.action,
                    step.storage_id,
                    step.source,
                    step.storage_id,
                    step.destination,
                    bool(step.success and verified),
                    certainty,
                    {"rollback": True, "error": step.error} if step.error else {"rollback": True},
                    self._clock(),
                )
            )
        if not values and result.effect_certainty in {
            ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
            ExecutionEffectCertainty.UNKNOWN,
        }:
            values.append(
                ManualExecutionEffect(
                    str(uuid4()),
                    item.execution_item_id,
                    0,
                    "UNCERTAIN_EXECUTOR_INVOCATION",
                    plan.source_storage_id,
                    plan.source,
                    plan.target_storage_id,
                    plan.target,
                    False,
                    certainty,
                    {"automaticReplay": False},
                    self._clock(),
                )
            )
        return tuple(values[:_MAX_EFFECTS])

    @staticmethod
    def _aggregate_execution(items):
        terminal = all(
            value.status
            in {
                ManualExecutionItemStatus.SUCCESS,
                ManualExecutionItemStatus.SKIPPED,
                ManualExecutionItemStatus.FAILED,
                ManualExecutionItemStatus.PARTIAL,
                ManualExecutionItemStatus.CANCELLED,
            }
            for value in items
        )
        failures = sum(
            value.status in {ManualExecutionItemStatus.FAILED, ManualExecutionItemStatus.PARTIAL}
            for value in items
        )
        uncertain = any(
            value.effect_certainty in {"unknown", "attempted_unverified"} for value in items
        )
        if not terminal:
            status = ManualExecutionStatus.RUNNING
            action = "inspect each independent execution item after it completes"
            completed = None
        elif failures == 0:
            status = ManualExecutionStatus.COMPLETED
            action = "inspect verified Results; no recovery replay is required"
            completed = True
        elif uncertain:
            status = ManualExecutionStatus.PARTIAL_SUCCESS
            action = "investigate uncertain effects through each Processing Checkpoint"
            completed = True
        elif any(value.status is ManualExecutionItemStatus.PARTIAL for value in items):
            status = ManualExecutionStatus.PARTIAL_SUCCESS
            action = "inspect independent partial outcomes; do not replay verified primary files"
            completed = True
        elif failures == len(items):
            status = ManualExecutionStatus.FAILED
            action = "inspect pre-mutation failures and request fresh Previews"
            completed = True
        else:
            status = ManualExecutionStatus.PARTIAL_SUCCESS
            action = "inspect independent failed items and their Processing Checkpoints"
            completed = True
        return {
            "status": status,
            "next_action": action,
            "completed_at": datetime.now(UTC) if completed else None,
        }

    def _durable_task_items(self, task_id: str, *, overrides=()):
        """Every concrete source this Task already owns, with this pass overlaid.

        The repository read is the durable population of the whole Task (one row
        per concrete source).  ``overrides`` replaces the rows this pass is about
        to publish, so the aggregate committed in the same transaction already
        accounts for them without a second write.
        """

        values = {item.item_id: item for item in self._repository.list_items(task_id)}
        for item in overrides:
            values[item.item_id] = item
        return tuple(values.values())

    def _task_after_item(self, task, task_item, items, execution, *, durable_items=None):
        """Publish one Task aggregate after this execution's item outcome.

        A Task admitted by the scheduling kernel may own more than one
        explicitly confirmed execution, so its totals and its status are derived
        from the *whole* durable source population (``durable_items``) — a later
        confirmation of another subset can neither shrink the total to that
        subset nor overwrite an earlier sibling's recorded outcome.  The legacy
        synchronous path keeps deriving the aggregate from this execution's own
        items, exactly as it did before.
        """

        if durable_items is not None:
            population = tuple(durable_items)
            status = task_work_status(population)
            total_items, completed_items, failed_items = task_item_counts(population)
            return replace(
                task,
                status=status,
                updated_at=task_item.updated_at,
                completed_at=(
                    task_item.updated_at
                    if status
                    in {
                        PersistentTaskStatus.COMPLETED,
                        PersistentTaskStatus.COMPLETED,
                        PersistentTaskStatus.FAILED,
                        PersistentTaskStatus.CANCELLED,
                    }
                    else None
                ),
                total_items=total_items,
                completed_items=completed_items,
                failed_items=failed_items,
                error=execution.error,
            )
        terminal = all(
            value.status
            in {
                ManualExecutionItemStatus.SUCCESS,
                ManualExecutionItemStatus.SKIPPED,
                ManualExecutionItemStatus.FAILED,
                ManualExecutionItemStatus.PARTIAL,
                ManualExecutionItemStatus.CANCELLED,
            }
            for value in items
        )
        # Slice 48 RO-3: the Task's ``completed_items`` is *ended processing
        # attempts*, not a success count.  A failed, partial, skipped or
        # individually cancelled file finished its own attempt, so it belongs
        # to the processing progress while its own outcome stays on the item.
        ended_statuses = {
            ManualExecutionItemStatus.SUCCESS,
            ManualExecutionItemStatus.SKIPPED,
            ManualExecutionItemStatus.FAILED,
            ManualExecutionItemStatus.PARTIAL,
            ManualExecutionItemStatus.CANCELLED,
        }
        completed_items = sum(value.status in ended_statuses for value in items)
        failed_items = sum(
            value.status in {ManualExecutionItemStatus.FAILED, ManualExecutionItemStatus.PARTIAL}
            for value in items
        )
        # Slice 48 RO-1: the flow outcome is never the files' sum.  Once every
        # item of this execution recorded its own outcome the flow completed —
        # including all-failed/partial/cancelled populations — while each
        # file's own result stays on its record.
        status = PersistentTaskStatus.RUNNING if not terminal else PersistentTaskStatus.COMPLETED
        return replace(
            task,
            status=status,
            updated_at=task_item.updated_at,
            completed_at=task_item.updated_at if terminal else None,
            total_items=len(items),
            completed_items=completed_items,
            failed_items=failed_items,
            error=execution.error,
        )

    def reconcile(
        self,
        execution_id: str,
        *,
        actor: str,
        permission: str = "execute_manual_organize",
        confirmation: bool,
    ) -> ManualExecution:
        """Close an interrupted exact execution without invoking OrganizerExecutor.

        ``ADMITTED`` means no item has published a running boundary.  ``RUNNING`` means the
        executor may have crossed the Storage mutation boundary.  Both states therefore require
        an explicit, authenticated reconciliation action; this method never retries or rebuilds
        the reviewed plan.
        """

        actor = self._actor(actor)
        permission = self._permission(permission)
        self._require_confirmation(confirmation)
        execution = self.get(execution_id)
        authority = self.get_authorization(execution.authorization_id)
        if authority.actor != actor or execution.actor != actor:
            raise ManualExecutionError(
                "execution actor does not match the durable execution subject",
                code="authorization_actor_mismatch",
                status=403,
            )
        if permission != authority.permission:
            raise ManualExecutionError(
                "current permission does not match the durable execution subject",
                code="authorization_permission_mismatch",
                status=403,
            )
        if execution.status in {
            ManualExecutionStatus.COMPLETED,
            ManualExecutionStatus.PARTIAL_SUCCESS,
            ManualExecutionStatus.FAILED,
            ManualExecutionStatus.CANCELLED,
        }:
            return execution
        if execution.status not in {
            ManualExecutionStatus.ADMITTED,
            ManualExecutionStatus.RUNNING,
        }:
            raise ManualExecutionError(
                "manual execution is not in an interruptible state",
                code="execution_state_invalid",
                next_action="inspect the durable execution and Task checkpoint",
            )
        plan_by_item = {item.item_id: self._recovery_plan(item) for item in execution.items}
        return self._reconcile_unfinished(
            execution,
            plan_by_item,
            storages=self._recovery_storages(execution, plan_by_item),
            audit_action="manual_execution_reconciled",
            audit_details={"boundary": "explicit_restart_reconciliation"},
        )

    reconcile_execution = reconcile
