"""Carry a returned organizer outcome to the owning Worker's settlement."""

from __future__ import annotations

from mediaflow.domain.failure import (
    PUBLICATION_OPERATION_CODES,
    FailureExplanation,
    ResultPublicationEvidence,
)
from mediaflow.domain.organizer import ExecutionResult, OrganizePlan
from mediaflow.domain.task_persistence import PersistentTaskItem

RESULT_PUBLICATION_STAGE = "result_persistence"


class ResultPublicationFailed(RuntimeError):
    """The Result writer raised, not the OrganizerExecutor."""

    def __init__(
        self,
        item: PersistentTaskItem,
        plan: OrganizePlan,
        result: ExecutionResult,
        error: Exception,
    ) -> None:
        self.item_id = item.item_id
        self.attempt = item.attempts
        self.plan_id = plan.plan_id
        self.destination_storage_id = plan.target_storage_id
        self.destination_path = (
            plan.destination_location.path if plan.destination_location else plan.target
        )
        self.result = result
        # The repository can wrap a SQLite exception (e.g. TaskResultConflict).
        # Only the numeric diagnostic is copied, never either exception's text.
        sqlite_code = getattr(error, "sqlite_errorcode", None)
        if sqlite_code is None:
            sqlite_code = getattr(error.__cause__, "sqlite_errorcode", None)
        code = (
            f"SQLITE_{sqlite_code}"
            if type(sqlite_code) is int and 0 < sqlite_code <= 65_535
            else "result_write_failed"
        )
        self.code = f"{RESULT_PUBLICATION_STAGE}_{code}"
        super().__init__(f"organizing Result write failed ({code})")
        certainty = result.effect_certainty.value
        operations = tuple(
            step
            for step in dict.fromkeys(result.completed_operations)
            if step in PUBLICATION_OPERATION_CODES
        )
        self.evidence = ResultPublicationEvidence(
            code,
            certainty,
            operations,
            result.primary_completed,
        )
        self.failure = FailureExplanation(
            category=RESULT_PUBLICATION_STAGE,
            message=str(self),
            durable_state="The file attempt ended without a formal Result.",
            side_effects=(
                "none"
                if certainty == "none"
                else "recorded"
                if result.primary_completed
                else "unknown"
            ),
            retry_safe=False,
            next_action="Inspect the source and destination. Do not replay this attempt.",
            result_publication=self.evidence,
        )
