from __future__ import annotations

from collections.abc import Iterable
from dataclasses import replace
from datetime import UTC, datetime
from uuid import NAMESPACE_URL, uuid4, uuid5

from mediaflow.application.media_organizer import (
    MediaOrganizerBatchResult,
    MediaOrganizerItemResult,
    incomplete_scope_failure,
)
from mediaflow.application.mutation_paths import unproved_mutation_paths
from mediaflow.application.task_flow_settlement import (
    TaskFlowSettlementInputs,
    settle_task_flow,
)
from mediaflow.domain.failure import FailureExplanation
from mediaflow.domain.media_evidence import PipelineEvidence
from mediaflow.domain.organizer import (
    ExecutionEffectCertainty,
    ExecutionStatus,
    OrganizePlan,
    OrganizePolicy,
)
from mediaflow.domain.task_persistence import (
    AUTOMATION_UNSELECTED_STAGE,
    SETTLED_ITEM_STATUSES,
    FileOperationLockRepository,
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskRepository,
    PersistentTaskStatus,
    RunDisplayContext,
    TaskItemStatus,
    require_retryable_task_command,
)
from mediaflow.domain.task_scheduling import TaskClaimFenceLost, TaskSourceOwnedError


class TaskLockError(RuntimeError):
    pass


class PersistentTaskCoordinator:
    """Persists orchestration state without owning any media strategy decision."""

    def __init__(
        self,
        repository: PersistentTaskRepository,
        locks: FileOperationLockRepository,
    ) -> None:
        self.repository = repository
        self.locks = locks

    def create(
        self,
        command: str,
        *,
        execute_authorized: bool,
        scope_path: str | None = None,
        item_limit: int | None = None,
        configuration_snapshot_id: str | None = None,
        configuration_snapshot_digest: str | None = None,
        require_configuration_snapshot: bool = False,
        status: PersistentTaskStatus | None = None,
        display: RunDisplayContext | None = None,
    ) -> PersistentTask:
        if item_limit is not None and item_limit < 1:
            raise ValueError("task item limit must be positive")
        if (configuration_snapshot_id is None) != (configuration_snapshot_digest is None):
            raise ValueError("Task configuration snapshot ID and digest must be provided together")
        if require_configuration_snapshot and (
            not configuration_snapshot_id or not configuration_snapshot_digest
        ):
            raise ValueError("managed Task creation requires a configuration snapshot pin")
        now = datetime.now(UTC)
        task = PersistentTask(
            str(uuid4()),
            command,
            status or PersistentTaskStatus.RUNNING,
            execute_authorized,
            now,
            now,
            started_at=now if status is PersistentTaskStatus.RUNNING or status is None else None,
            scope_path=scope_path,
            item_limit=item_limit,
            configuration_snapshot_id=configuration_snapshot_id,
            configuration_snapshot_digest=configuration_snapshot_digest,
        )
        self.repository.create_task(task, display=display)
        return task

    def reopen(self, task_id: str, *, execute: bool) -> PersistentTask:
        task = self.require(task_id)
        if execute and not task.execute_authorized:
            raise ValueError(
                "original task was not execute-authorized; retry cannot enable execute"
            )
        now = datetime.now(UTC)
        reopened = replace(
            task,
            status=PersistentTaskStatus.RUNNING,
            updated_at=now,
            completed_at=None,
            error=None,
        )
        self.locks.reclaim_task_locks(task_id)
        self.repository.update_task(reopened)
        return reopened

    def require(self, task_id: str) -> PersistentTask:
        task = self.repository.get_task(task_id)
        if task is None:
            raise LookupError(f"task {task_id!r} was not found")
        return task

    def begin_item(
        self,
        task_id: str,
        storage_id: str,
        resource_library_id: str,
        source_path: str,
        source_display: str,
        *,
        source_occurrence_id: str | None = None,
        source_fingerprint: str | None = None,
        source_fingerprint_state: str = "unverified",
        source_observed_at: datetime | None = None,
        source_storage_path: str | None = None,
        source_version: object | None = None,
        enforce_source_ownership: bool = False,
        exclude_failed_history: bool = False,
    ) -> PersistentTaskItem:
        if exclude_failed_history:
            # Fail closed: the automatic entrance's per-source history decision
            # is only available inside the kernel scheduling transaction.  A
            # generic coordinator can never pretend the source was history-free.
            raise RuntimeError("the automatic history gate requires the kernel scheduling boundary")
        task = self.require(task_id)
        if task.status is not PersistentTaskStatus.RUNNING:
            raise RuntimeError(f"task {task_id!r} is not running")
        claimant = (
            getattr(self.repository, "claim_task_item_with_ownership", None)
            if enforce_source_ownership and source_storage_path is not None
            else None
        )
        if enforce_source_ownership and not callable(claimant):
            # A repository that cannot make the ownership decision and this
            # item's own admission one decision is never silently treated as if
            # it had: ask the read-only boundary instead of assuming the source
            # is free.  The atomic boundary is the production one.
            finder = getattr(self.repository, "find_owned_source_work", None)
            if callable(finder):
                owner = finder(
                    storage_id=storage_id,
                    source_path=source_path,
                    storage_path=source_storage_path,
                    resource_library_id=resource_library_id,
                    source_version=source_version,
                    # This Task's own rows and the ancestors it legally continues
                    # are the source of this attempt, never a competing owner, so
                    # a resumed/continued attempt can never refuse itself.
                    exclude_task_id=task_id,
                )
                if owner is not None:
                    raise TaskSourceOwnedError(owner)
        item_id = str(uuid5(NAMESPACE_URL, f"{task_id}:{storage_id}:{source_path}"))
        previous = self.repository.get_item(item_id)
        now = datetime.now(UTC)
        lock_owner_token = f"{task_id}:{uuid4().hex}"
        if not self.locks.acquire(
            storage_id, source_path, task_id, now, owner_token=lock_owner_token
        ):
            conflict = PersistentTaskItem(
                item_id,
                task_id,
                storage_id,
                resource_library_id,
                source_path,
                source_display,
                TaskItemStatus.FAILED,
                "lock",
                (previous.attempts if previous else 0) + 1,
                previous.created_at if previous else now,
                datetime.now(UTC),
                error="source is locked by another active task",
            )
            self.repository.upsert_item(conflict)
            raise TaskLockError(conflict.error)
        started = PersistentTaskItem(
            item_id,
            task_id,
            storage_id,
            resource_library_id,
            source_path,
            source_display,
            TaskItemStatus.PROCESSING,
            "pipeline",
            (previous.attempts if previous else 0) + 1,
            previous.created_at if previous else now,
            now,
            source_occurrence_id=source_occurrence_id,
            source_fingerprint=source_fingerprint,
            source_fingerprint_state=source_fingerprint_state,
            source_observed_at=source_observed_at,
            source_storage_path=source_storage_path,
        )
        if callable(claimant):
            # The deciding boundary: the ownership answer and this item's own
            # admission are one transaction, so a competing work admitted in the
            # gap is never lost to this attempt.
            owner = claimant(
                started,
                source_version=source_version,
            )
            if owner is not None:
                self.locks.release(storage_id, source_path, task_id, owner_token=lock_owner_token)
                raise TaskSourceOwnedError(owner)
            persisted_item = self.repository.get_item(item_id)
            if persisted_item is not None:
                started = persisted_item
            return replace(started, lock_owner_token=lock_owner_token)
        self.repository.upsert_item(started)
        persisted_item = self.repository.get_item(item_id)
        if persisted_item is not None:
            started = persisted_item
        # The generation travels with the execution frame for the whole item
        # lifetime: every terminal/publication path releases exactly it.
        return replace(started, lock_owner_token=lock_owner_token)

    def release_item_lock(self, item: PersistentTaskItem) -> None:
        """Release exactly the acquisition generation this frame owns.

        ``item.lock_owner_token`` is set only by ``begin_item`` on the frame
        that actually acquired the row.  An item reloaded from the repository
        (or written by an older/adapter implementation) carries no generation:
        releasing it as a task-level delete would let a stale owner remove a
        replacement owner's row, so such a frame releases nothing and the lock
        is retired only by the authorized Task-level transition that owns the
        Task at that moment (takeover, cancel, reclaim).
        """

        token = getattr(item, "lock_owner_token", None)
        if not isinstance(token, str) or not token:
            return
        self.locks.release(
            item.storage_id,
            item.source_path,
            item.task_id,
            owner_token=token,
        )

    def cancel(self, task_id: str) -> PersistentTask:
        task = self.require(task_id)
        now = datetime.now(UTC)
        for item in self.repository.list_items(task_id):
            if item.status in {
                TaskItemStatus.PENDING,
                TaskItemStatus.PROCESSING,
            }:
                self.repository.upsert_item(
                    replace(
                        item,
                        status=TaskItemStatus.CANCELLED,
                        stage="cancelled",
                        updated_at=now,
                        error="task cancelled",
                    )
                )
        cancelled = replace(
            task,
            status=PersistentTaskStatus.CANCELLED,
            updated_at=now,
            completed_at=now,
            error="task cancelled",
        )
        self.repository.update_task(cancelled)
        self.locks.reclaim_task_locks(task_id)
        return cancelled

    def cancellation_observed(self, task_id: str) -> bool:
        """Whether one durable cooperative cancellation was accepted for this Task.

        A running handler polls this at its supported item boundary: the
        accepted transition is durable, so the handler stops admitting new work
        instead of relying on an in-memory signal, and the in-flight item keeps
        its confinement lock until its own outcome is recorded.
        """

        task = self.repository.get_task(task_id)
        return task is not None and task.status is PersistentTaskStatus.CANCELLED

    def record_discovered(
        self,
        task_id: str,
        storage_id: str,
        resource_library_id: str,
        source_path: str,
        source_display: str,
    ) -> PersistentTaskItem:
        now = datetime.now(UTC)
        item = PersistentTaskItem(
            str(uuid5(NAMESPACE_URL, f"{task_id}:{storage_id}:{source_path}")),
            task_id,
            storage_id,
            resource_library_id,
            source_path,
            source_display,
            TaskItemStatus.SKIPPED,
            "scanned",
            0,
            now,
            now,
        )
        self.repository.upsert_item(item)
        persisted_item = self.repository.get_item(item.item_id)
        if persisted_item is not None:
            item = persisted_item
        return item

    @staticmethod
    def completed_item(
        item: PersistentTaskItem,
        result: MediaOrganizerItemResult,
        *,
        analysis_only: bool = False,
        now: datetime,
    ) -> PersistentTaskItem:
        """The terminal TaskItem one pipeline outcome publishes.

        This is the one place the status/plan/destination/error projection of a
        completed item is computed, so the ordinary coordinator and the
        claim-fenced kernel coordinator publish the identical durable shape.
        """

        execution = result.execution
        if execution is None:
            if result.error:
                status = TaskItemStatus.FAILED
            elif analysis_only:
                # An analysis-only Preview outcome: the full read-only planning
                # chain completed and persisted its findings, but no executor
                # operation ran.  DRY_RUN is the accurate existing completion
                # state (no new TaskItemStatus is authorized).
                status = TaskItemStatus.DRY_RUN
            else:
                status = TaskItemStatus.SKIPPED
        else:
            status = {
                ExecutionStatus.SUCCESS: TaskItemStatus.SUCCESS,
                ExecutionStatus.DRY_RUN: TaskItemStatus.DRY_RUN,
                ExecutionStatus.PARTIAL: TaskItemStatus.PARTIAL,
                ExecutionStatus.FAILED: TaskItemStatus.FAILED,
                ExecutionStatus.SKIPPED: TaskItemStatus.SKIPPED,
            }[execution.status]
            if result.error and status not in {TaskItemStatus.PARTIAL, TaskItemStatus.FAILED}:
                status = TaskItemStatus.FAILED
        plan = result.plan
        stage = "failed" if status.retryable else "completed"
        if not result.counts_toward_limit:
            stage = AUTOMATION_UNSELECTED_STAGE
        return replace(
            item,
            status=status,
            stage=stage,
            updated_at=now,
            plan_id=plan.plan_id if plan else None,
            destination_storage_id=(
                plan.destination_location.storage_id if plan and plan.destination_location else None
            ),
            destination_path=(
                plan.destination_location.path if plan and plan.destination_location else None
            ),
            execution_status=execution.status.value if execution else None,
            error=(
                result.failure.encode()
                if result.failure is not None
                else result.error
                or ("; ".join(execution.errors) if execution and execution.errors else None)
            ),
        )

    def complete_item(
        self,
        item: PersistentTaskItem,
        result: MediaOrganizerItemResult,
        *,
        analysis_only: bool = False,
    ) -> None:
        now = datetime.now(UTC)
        completed = self.completed_item(item, result, analysis_only=analysis_only, now=now)
        try:
            atomic = getattr(self.repository, "complete_item_with_evidence", None)
            if callable(atomic):
                atomic(completed, self._result(completed, result, now), result.evidence)
            else:
                self.repository.append_result(self._result(completed, result, now))
                self.repository.upsert_item(completed)
                if result.evidence is not None:
                    self.record_evidence(result.evidence)
        finally:
            self.release_item_lock(item)

    def record_evidence(self, evidence: PipelineEvidence) -> None:
        """Persist one bounded evidence record at a TaskItem boundary."""

        append = getattr(self.repository, "append_evidence", None)
        if callable(append):
            append(evidence)

    def wait_for_confirmation(
        self,
        item: PersistentTaskItem,
        plan: OrganizePlan,
        policy: OrganizePolicy,
        *,
        evidence: PipelineEvidence | None = None,
    ) -> None:
        from mediaflow.application.conflict_resolution import ConfirmationService

        now = datetime.now(UTC)
        waiting = replace(
            item,
            status=TaskItemStatus.WAITING_CONFIRM,
            stage="waiting_confirm",
            updated_at=now,
            plan_id=plan.plan_id,
            destination_storage_id=plan.target_storage_id,
            destination_path=(
                plan.destination_location.path if plan.destination_location else plan.target
            ),
            error=None,
        )
        ConfirmationService(self.repository).create(
            task_id=item.task_id,
            item_id=item.item_id,
            plan=plan,
            policy=policy,
            item=waiting,
            evidence=evidence,
        )
        self.release_item_lock(item)

    def wait_for_metadata(
        self,
        item,
        identification,
        metadata_policy_id: str,
        *,
        evidence: PipelineEvidence | None = None,
    ) -> None:
        from mediaflow.application.metadata_review import MetadataReviewService

        MetadataReviewService(self.repository).create(
            item, identification, metadata_policy_id, evidence=evidence
        )
        self.release_item_lock(item)

    def wait_for_recognition(
        self,
        item,
        recognition,
        recognition_types,
        *,
        evidence: PipelineEvidence | None = None,
    ) -> None:
        from mediaflow.application.recognition_review import RecognitionReviewService

        RecognitionReviewService(self.repository, recognition_types).create(
            item, recognition, evidence=evidence
        )
        self.release_item_lock(item)

    def wait_for_metadata_correction(
        self,
        item,
        identification,
        policy,
        parsed,
        *,
        evidence: PipelineEvidence | None = None,
    ) -> None:
        from mediaflow.application.metadata_correction import MetadataCorrectionService

        MetadataCorrectionService(self.repository, (policy,)).create(
            item, identification, policy, parsed, evidence=evidence
        )
        self.release_item_lock(item)

    def wait_for_classification(
        self,
        item,
        result,
        policy,
        identity,
        *,
        media_library_id: str,
        evidence: PipelineEvidence | None = None,
    ) -> None:
        from mediaflow.application.classification_review import ClassificationReviewService

        ClassificationReviewService(self.repository).create(
            item, result, policy, identity, media_library_id=media_library_id, evidence=evidence
        )
        self.release_item_lock(item)

    def finish(
        self,
        task_id: str,
        batch: MediaOrganizerBatchResult,
    ) -> PersistentTask:
        task = self.require(task_id)
        if task.status is PersistentTaskStatus.CANCELLED:
            # A durable cooperative cancellation is never overwritten by a later
            # completion: the operator's accepted request stays the Task outcome
            # and the items/results keep their own recorded state.
            return task
        items = self.repository.list_items(task_id)
        failed = sum(
            item.status in {TaskItemStatus.FAILED, TaskItemStatus.PARTIAL} for item in items
        )
        waiting_statuses = {
            TaskItemStatus.WAITING_CONFIRM,
            TaskItemStatus.WAITING_RECOGNITION,
            TaskItemStatus.WAITING_METADATA,
            TaskItemStatus.WAITING_METADATA_CORRECTION,
            TaskItemStatus.WAITING_CLASSIFICATION,
        }
        waiting = sum(item.status in waiting_statuses for item in items)
        machine = sum(
            item.status not in SETTLED_ITEM_STATUSES and item.status not in waiting_statuses
            for item in items
        )
        # Slice 48 RO-3: ``completed_items`` counts ended processing attempts —
        # never only the successful files.  Failures, partial results, skips,
        # ignores and individual cancellations are ended work of this Task.
        ended = sum(item.status in SETTLED_ITEM_STATUSES for item in items)
        # A discovery error means at least one directory of the admitted scope
        # could not be enumerated.  The flow therefore cannot claim the scope
        # was processed: a bounded Task-level failure, never a healthy empty
        # completion and never a file-local failure derived from scan errors.
        scope_failure = (
            incomplete_scope_failure(errors=batch.scan_errors) if batch.scan_errors else None
        )
        # The flow decision is the one shared settlement rule: the batch call
        # returned, so this round ended; file outcomes never become the flow
        # outcome.  Only an unproved scope, genuinely remaining machine/human
        # work or a Task-own orchestration error keeps it unfinished/failed.
        decision = settle_task_flow(
            TaskFlowSettlementInputs(
                ended_this_round=True,
                machine_work_remaining=bool(machine),
                human_decision_pending=bool(waiting),
                live_local_call=False,
                scope_proven_complete=scope_failure is None,
                orchestration_error=scope_failure,
                acknowledged_cancellation=False,
            )
        )
        now = datetime.now(UTC)
        final = replace(
            task,
            status=decision.status,
            updated_at=now,
            completed_at=now if decision.terminal else None,
            total_items=len(items),
            completed_items=ended,
            failed_items=failed,
            error=scope_failure.encode() if scope_failure is not None else None,
        )
        self.repository.update_task(final)
        return final

    def retryable_items(self, task_id: str, *, failed_only: bool) -> tuple[PersistentTaskItem, ...]:
        """The TaskItems a legal continuation of this Task may still work on.

        Slice 47 RO-6 retired the independent ``tasks retry-failed`` CLI
        entrance; what remains is the shared admission/continuation view the
        four-type decision, ignore and recovery boundaries use.  A file whose
        own recorded outcome is a completed success/dry-run/skip is never a
        candidate; an item already failed/partial is that file's history, and
        new work for it starts from a deliberate new organizing request.
        """

        original = self.require(task_id)
        require_retryable_task_command(original.command)
        statuses = (
            {TaskItemStatus.FAILED, TaskItemStatus.PARTIAL}
            if failed_only
            else {
                TaskItemStatus.PENDING,
                TaskItemStatus.PROCESSING,
                TaskItemStatus.FAILED,
                TaskItemStatus.PARTIAL,
                TaskItemStatus.CANCELLED,
            }
        )
        successful_results = {
            result.item_id
            for result in self.repository.list_results(task_id)
            if result.status
            in {
                TaskItemStatus.SUCCESS.value,
                TaskItemStatus.DRY_RUN.value,
                TaskItemStatus.SKIPPED.value,
            }
        }
        return tuple(
            item
            for item in self.repository.list_items(task_id)
            if item.status in statuses and item.item_id not in successful_results
        )

    @staticmethod
    def _result(
        item: PersistentTaskItem,
        result: MediaOrganizerItemResult,
        timestamp: datetime,
    ) -> PersistentResultRecord:
        strategy = result.strategy
        identity = strategy.metadata.identity if strategy and strategy.metadata else None
        plan = result.plan
        execution = result.execution
        effect_certainty, uncertain_effects = _effect_evidence(execution)
        return PersistentResultRecord(
            f"{item.item_id}:{item.attempts}",
            item.task_id,
            item.item_id,
            item.storage_id,
            item.source_path,
            item.destination_storage_id,
            item.destination_path,
            strategy.recognition.recognition_type_id if strategy else None,
            identity.provider if identity else None,
            identity.provider_id if identity else None,
            strategy.policy.metadata_policy_id if strategy and strategy.policy else None,
            strategy.policy.naming_policy_id if strategy and strategy.policy else None,
            strategy.policy.classification_policy_id if strategy and strategy.policy else None,
            strategy.policy.organize_policy_id if strategy and strategy.policy else None,
            execution.operation.value if execution else (plan.operation.value if plan else None),
            item.status.value,
            timestamp,
            identity.title if identity else None,
            item.error,
            execution.completed_operations if execution else (),
            len(plan.attachment_plans) if plan else 0,
            len(result.retry_events),
            (
                result.failure.category
                if result.failure is not None
                else result.retry_events[-1].category.value
                if result.retry_events
                else None
            ),
            execution.cleanup_status.value if execution else None,
            len(execution.cleanup_steps) if execution else 0,
            effect_certainty,
            uncertain_effects,
            item.source_occurrence_id,
            item.source_fingerprint,
            item.source_fingerprint_state,
            primary_completed=execution.primary_completed if execution else False,
            attachment_results=execution.attachment_results if execution else (),
            source_observed_at=item.source_observed_at,
        )


def _effect_evidence(execution) -> tuple[str, tuple[str, ...]]:
    """Persist only executor-owned effect evidence, never status/error inference."""
    if execution is None:
        # A failure before planning/execution is known to have no mutation in this invocation.
        return "none", ()
    try:
        certainty = ExecutionEffectCertainty(execution.effect_certainty)
    except (AttributeError, ValueError):
        return "unknown", ()
    return certainty.value, tuple(execution.uncertain_effects)


class KernelTaskCoordinator(PersistentTaskCoordinator):
    """Publish one already-admitted automatic organizing Task under its claim.

    Slice 47 RO-1/RO-2 makes the Task scheduling kernel the one owner of the
    queue, claim and fence for every organizing entrance.  The existing
    definition-scoped pipeline was written against the generic coordinator, so
    this adapter keeps its full read/dry-run/waiting behavior but routes the
    *machine publication* boundaries the kernel guards — the item start, the
    item/Result/evidence outcome and the aggregate finish — through the live
    claim fence instead of a generic write.  Every legacy/generic writer is
    still refused by the repository for a kernel-managed Task.

    Only the methods ``MediaOrganizerService`` actually calls are overridden.
    ``wait_for_*`` intentionally reuse the base implementation: their review
    rows and the waiting TaskItem publication are evidence, not a new machine
    attempt, and the same durable review records the operator's later decision
    continues from.
    """

    def __init__(self, repository, locks, scheduling, claim, clock=None, heartbeat=None) -> None:
        super().__init__(repository, locks)
        self._scheduling = scheduling
        self._claim = claim
        self._clock = clock or (lambda: datetime.now(UTC))
        # The resident Task owner's own keepalive.  It renews both the exact
        # Task claim and the parent Worker registration, so a long Provider or
        # Storage call never lets another Worker take the same Task while this
        # one is still legitimately advancing it.
        self._heartbeat = heartbeat

    @property
    def scheduling(self):
        return self._scheduling

    @property
    def claim(self):
        return self._claim

    def _keepalive(self) -> None:
        """Renew this Task's live ownership or stop before the next effect."""

        if self._heartbeat is None:
            return
        try:
            kept = bool(self._heartbeat())
        except Exception:
            kept = False
        if not kept:
            from mediaflow.domain.automation import AutomationClaimLost

            raise AutomationClaimLost(
                f"task {self._claim.task_id!r} is no longer owned by this Worker"
            )

    def begin_item(
        self,
        task_id: str,
        storage_id: str,
        resource_library_id: str,
        source_path: str,
        source_display: str,
        *,
        source_occurrence_id: str | None = None,
        source_fingerprint: str | None = None,
        source_fingerprint_state: str = "unverified",
        source_observed_at: datetime | None = None,
        source_storage_path: str | None = None,
        source_version: object | None = None,
        enforce_source_ownership: bool = False,
        exclude_failed_history: bool = False,
        defer_processing: bool = False,
    ) -> PersistentTaskItem:
        """Start one concrete source under the live Task claim.

        The cross-Task source-ownership decision is re-checked here exactly as
        the manual path does it: a source another unfinished work owns is
        refused before this TaskItem is started, while this Task's own rows are
        never a competing owner.  The read below is only the fast refusal; the
        decisive check runs inside the scheduling service's one repository
        transaction together with the claim fence and the item write, so two
        Workers that both observe the source free can never both register it.
        """

        self._keepalive()
        if enforce_source_ownership and source_storage_path is not None:
            finder = getattr(self.repository, "find_owned_source_work", None)
            if callable(finder):
                owner = finder(
                    storage_id=storage_id,
                    source_path=source_path,
                    storage_path=source_storage_path,
                    resource_library_id=resource_library_id,
                    source_version=source_version,
                    exclude_task_id=task_id,
                )
                if owner is not None:
                    raise TaskSourceOwnedError(owner)
        return self._scheduling.begin_item(
            self._claim,
            storage_id=storage_id,
            resource_library_id=resource_library_id,
            source_path=source_path,
            source_display=source_display,
            source_occurrence_id=source_occurrence_id,
            source_fingerprint=source_fingerprint,
            source_fingerprint_state=source_fingerprint_state,
            source_observed_at=source_observed_at,
            source_storage_path=source_storage_path,
            source_version=source_version,
            enforce_source_ownership=enforce_source_ownership,
            exclude_failed_history=exclude_failed_history,
            defer_processing=defer_processing,
            now=self._clock(),
        )

    def complete_item(
        self,
        item: PersistentTaskItem,
        result: MediaOrganizerItemResult,
        *,
        analysis_only: bool = False,
    ) -> None:
        """Publish the item, Result and evidence under the live claim fence.

        The Result identity is the exact TaskItem attempt, so a later attempt
        can never replace this outcome.  Publishing this attempt's own Result
        ends its Task-wide occupancy while its certainty, known steps and
        item-level non-replay evidence remain durable.
        """

        self._keepalive()
        now = self._clock()
        completed = self.completed_item(item, result, analysis_only=analysis_only, now=now)
        result_record = self._result(completed, result, now)
        try:
            self._scheduling.complete_item(
                self._claim,
                completed,
                result=result_record,
                evidence=result.evidence,
                now=now,
            )
        except TaskClaimFenceLost:
            raise
        except Exception:
            # A lost acknowledgement is not a failed write. Read back the
            # exact attempt; never resend the publication or the Storage call.
            if not any(
                stored.result_id == result_record.result_id and stored.task_id == completed.task_id
                for stored in self.repository.list_results_for_item(completed.item_id)
            ):
                raise
            self._keepalive()

    def begin_mutation(self, item: PersistentTaskItem, action: str) -> None:
        """Record the durable effect boundary immediately before Storage work.

        The marker is claim-fenced and written once per item attempt.  From
        here an interrupted dispatch can never be replayed; publishing this
        attempt's own Result ends the occupancy.
        """

        self._keepalive()
        self._scheduling.begin_mutation(
            self._claim,
            item,
            action,
            now=self._clock(),
        )

    def start_batch_item(self, item: PersistentTaskItem) -> PersistentTaskItem:
        """Start processing the attempt already admitted during discovery."""
        self._keepalive()
        now = self._clock()
        return self._scheduling.record_item(
            self._claim,
            replace(item, status=TaskItemStatus.PROCESSING, stage="pipeline", updated_at=now),
            now=now,
        )

    def stop_undispatched_batch_items(
        self,
        items: Iterable[PersistentTaskItem],
        *,
        cancelled: bool,
    ) -> None:
        """Close automatic items whose calls never started, without a formal Result."""
        self._keepalive()
        now = self._clock()
        status = TaskItemStatus.CANCELLED if cancelled else TaskItemStatus.FAILED
        failure = (
            FailureExplanation(
                category="workflow_failure",
                message="本轮整理停止，未处理该文件。",
                durable_state="文件未执行",
                side_effects="none",
                retry_safe=True,
                next_action="查看本轮任务失败原因，核对来源后再发起整理。",
            ).encode()
            if not cancelled
            else "task cancelled"
        )
        for item in items:
            self._scheduling.record_item(
                self._claim,
                replace(item, status=status, stage=status.value, updated_at=now, error=failure),
                now=now,
            )

    def protected_mutation_paths(
        self, *, exclude_item_id: str | None = None
    ) -> tuple[tuple[str, str], ...]:
        """Exact paths an earlier unproved Result of this Task may still hold."""

        return unproved_mutation_paths(
            self.repository.list_results(self._claim.task_id),
            exclude_item_id=exclude_item_id,
        )

    def record_evidence(self, evidence: PipelineEvidence) -> None:
        """Evidence is published atomically with the item outcome; never alone.

        The kernel guards the generic evidence append, and a standalone evidence
        row would not be bound to the claim-fenced attempt, so the intermediate
        preview evidence travels with the publication that owns it instead.
        """

        return

    def cancel(self, task_id: str) -> PersistentTask:
        """The accepted Task control owns cancellation; this is a read-only view."""

        return self.require(task_id)

    def cancellation_observed(self, task_id: str) -> bool:
        """Whether the operator accepted a cancel for this Task."""

        from mediaflow.domain.task_scheduling import TaskControl

        state = self._scheduling.state(task_id)
        if state is not None and state.control_request is TaskControl.CANCEL:
            return True
        task = self.repository.get_task(task_id)
        return task is not None and task.status is PersistentTaskStatus.CANCELLED

    def finish(
        self,
        task_id: str,
        batch: MediaOrganizerBatchResult,
    ) -> PersistentTask:
        """Publish the aggregate progress without settling the shared slot.

        The resident Task engine owns the terminal settlement (including the
        accepted-control boundary), so this only re-reads the durable Task whose
        item/Result writes have already committed.
        """

        return self.require(task_id)
