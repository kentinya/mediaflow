"""Four-type review, confirmation and decision evidence persistence."""

from __future__ import annotations

import json
import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from dataclasses import replace
from datetime import UTC, datetime
from typing import TYPE_CHECKING
from uuid import NAMESPACE_URL, uuid5

from mediaflow.domain.classification_review import (
    ClassificationReview,
    ClassificationReviewChoice,
    ClassificationReviewDecisionAudit,
    ClassificationReviewStatus,
)
from mediaflow.domain.media_evidence import (
    PipelineEvidence,
)
from mediaflow.domain.metadata_correction import (
    MetadataCorrectionDecisionAudit,
    MetadataCorrectionReview,
    MetadataCorrectionStatus,
)
from mediaflow.domain.metadata_review import (
    MetadataReview,
    MetadataReviewCandidate,
    MetadataReviewDecisionAudit,
    MetadataReviewScoreComponent,
    MetadataReviewStatus,
)
from mediaflow.domain.recognition_review import (
    RecognitionReview,
    RecognitionReviewChoice,
    RecognitionReviewDecisionAudit,
    RecognitionReviewStatus,
)
from mediaflow.domain.source_reviews import FileReviewLink
from mediaflow.domain.task_persistence import (
    SETTLED_ITEM_STATUSES,
    ConfirmationStatus,
    ConflictConfirmation,
    ConflictDecisionAudit,
    PersistentTaskItem,
    TaskItemStatus,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_ITEM_INSERT,
    _TASK_ITEM_UPSERT,
)

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories

# The durable problem row and human-waiting state of each native organizing
# problem, used by the Files-admitted Task's own per-item projection.  A
# repeated analysis of the same verified occurrence reuses the one unresolved
# row instead of creating a second one (the review tables key on ``item_id``).
_PROBLEM_WAITING_STATES = {
    "recognition": (TaskItemStatus.WAITING_RECOGNITION, "waiting_recognition"),
    "metadata": (TaskItemStatus.WAITING_METADATA, "waiting_metadata"),
    "metadata_correction": (
        TaskItemStatus.WAITING_METADATA_CORRECTION,
        "waiting_metadata_correction",
    ),
    "classification": (TaskItemStatus.WAITING_CLASSIFICATION, "waiting_classification"),
    "conflict": (TaskItemStatus.WAITING_CONFIRM, "waiting_confirm"),
}


_PROBLEM_REVIEW_TABLES = {
    "recognition": ("recognition_reviews", RecognitionReviewStatus.PENDING.value),
    "metadata": ("metadata_reviews", MetadataReviewStatus.PENDING.value),
    "metadata_correction": ("metadata_corrections", MetadataCorrectionStatus.PENDING.value),
    "classification": (
        "classification_reviews",
        ClassificationReviewStatus.PENDING.value,
    ),
    "conflict": ("conflict_confirmations", ConfirmationStatus.PENDING.value),
}


class SQLiteTaskReviewRepository:
    """Four-type review, confirmation and decision evidence persistence."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

    def list_file_review_links(
        self, storage_id: str, path: str, *, limit: int = 100
    ) -> tuple[FileReviewLink, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise ValueError("file review link limit must be between 1 and 1000")
        query = """
            SELECT 'recognition' AS kind, review_id, status, task_id, item_id
            FROM recognition_reviews
            WHERE source_storage_id=? AND source_path=?
            UNION ALL
            SELECT 'metadata', review_id, status, task_id, item_id
            FROM metadata_reviews
            WHERE source_storage_id=? AND source_path=?
            UNION ALL
            SELECT 'metadata_correction', review_id, status, task_id, item_id
            FROM metadata_corrections
            WHERE source_storage_id=? AND source_path=?
            UNION ALL
            SELECT 'classification', review_id, status, task_id, item_id
            FROM classification_reviews
            WHERE source_storage_id=? AND source_path=?
            UNION ALL
            SELECT 'conflict', confirmation_id, status, task_id, item_id
            FROM conflict_confirmations
            WHERE source_storage_id=? AND source_path=?
            ORDER BY kind, review_id
            LIMIT ?
        """
        with self._lock:
            rows = self._connection.execute(
                query,
                (
                    storage_id,
                    path,
                    storage_id,
                    path,
                    storage_id,
                    path,
                    storage_id,
                    path,
                    storage_id,
                    path,
                    limit,
                ),
            ).fetchall()
        return tuple(
            FileReviewLink(
                row["kind"],
                row["review_id"],
                row["status"],
                row["task_id"],
                row["item_id"],
            )
            for row in rows
        )

    def create_confirmation(self, confirmation: ConflictConfirmation) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                """INSERT INTO conflict_confirmations VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                self._confirmation_values(confirmation),
            )

    def create_confirmation_with_evidence(
        self,
        confirmation: ConflictConfirmation,
        item: PersistentTaskItem,
        evidence: PipelineEvidence | None,
    ) -> None:
        """Publish a conflict blocker, waiting item, and evidence atomically."""

        with self._lock, self._connection:
            if evidence is not None:
                self._repositories.records._append_evidence_locked(evidence)
            self._connection.execute(
                """INSERT INTO conflict_confirmations VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                self._confirmation_values(confirmation),
            )
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, plan_id=?,
                destination_storage_id=?, destination_path=?, execution_status=?, error=?
                WHERE item_id=? AND task_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.plan_id,
                    item.destination_storage_id,
                    item.destination_path,
                    item.execution_status,
                    item.error,
                    item.item_id,
                    item.task_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("conflict TaskItem is not processing")

    def create_metadata_correction(self, review, item) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                """INSERT INTO metadata_corrections VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.recognition_type,
                    review.metadata_policy_id,
                    review.provider_id,
                    review.original_query,
                    review.original_year,
                    review.original_media_type,
                    review.outcome,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                    review.corrected_query,
                    review.corrected_year,
                    review.corrected_media_type,
                    review.direct_provider_id,
                    review.decided_at.isoformat() if review.decided_at else None,
                    review.actor,
                ),
            )
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("metadata correction TaskItem is not processing")

    def create_metadata_correction_with_evidence(
        self, review, item: PersistentTaskItem, evidence: PipelineEvidence | None
    ) -> None:
        """Publish metadata-correction blocker, waiting item, and evidence atomically."""

        with self._lock, self._connection:
            if evidence is not None:
                self._repositories.records._append_evidence_locked(evidence)
            self._connection.execute(
                """INSERT INTO metadata_corrections VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.recognition_type,
                    review.metadata_policy_id,
                    review.provider_id,
                    review.original_query,
                    review.original_year,
                    review.original_media_type,
                    review.outcome,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                    review.corrected_query,
                    review.corrected_year,
                    review.corrected_media_type,
                    review.direct_provider_id,
                    review.decided_at.isoformat() if review.decided_at else None,
                    review.actor,
                ),
            )
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND task_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    item.task_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("metadata correction TaskItem is not processing")

    def reopen_metadata_correction(self, review, item: PersistentTaskItem) -> None:
        with self._lock, self._connection:
            self._reopen_metadata_correction_locked(review, item, None)

    def reopen_metadata_correction_with_evidence(
        self, review, item: PersistentTaskItem, evidence: PipelineEvidence | None
    ) -> None:
        """Restore the same correction blocker, waiting item, and evidence atomically."""

        with self._lock, self._connection:
            self._reopen_metadata_correction_locked(review, item, evidence)

    def _reopen_metadata_correction_locked(self, review, item, evidence) -> None:
        if evidence is not None:
            self._repositories.records._append_evidence_locked(evidence)
        cursor = self._connection.execute(
            """UPDATE metadata_corrections SET status=?, outcome=?, updated_at=?,
            decided_at=NULL, actor=NULL
            WHERE review_id=? AND status IN (?, ?)""",
            (
                review.status.value,
                review.outcome,
                review.updated_at.isoformat(),
                review.review_id,
                MetadataCorrectionStatus.PENDING.value,
                MetadataCorrectionStatus.RESOLVED.value,
            ),
        )
        if cursor.rowcount != 1:
            raise ValueError("metadata correction is not reopenable")
        cursor = self._connection.execute(
            """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
            WHERE item_id=? AND task_id=? AND status=?""",
            (
                item.status.value,
                item.stage,
                item.updated_at.isoformat(),
                item.item_id,
                item.task_id,
                TaskItemStatus.PROCESSING.value,
            ),
        )
        if cursor.rowcount != 1:
            raise ValueError("metadata correction TaskItem is not processing")

    def publish_task_item_problem(
        self,
        *,
        task_id: str,
        problem: str,
        strategy=None,
        source=None,
        type_policy=None,
        metadata_policy=None,
        classification_policy=None,
        recognition_types=(),
        plan=None,
    ) -> str | None:
        """Publish one native organizing problem on the admitted Task.

        The Files-admitted organizing Task is the durable subject the operator
        sees in Running/Attention, so the exact problem its own bounded analysis
        found becomes that Task's own review row and TaskItem state.  Only the
        four native organizing problems reach here; a technical cause
        (Provider/Storage/configuration) is never turned into a business
        decision.

        The review is created from the live analysis objects the shared pipeline
        produced, so no default RecognitionType, identity, target or conflict
        choice is fabricated.  The review/choice/audit rows and the waiting
        TaskItem state are one transaction, so a reader never observes a waiting
        item whose review is missing (or a review whose item is still pending).
        """

        if problem not in {
            "recognition",
            "metadata",
            "metadata_correction",
            "classification",
            "conflict",
        }:
            raise ValueError("unsupported organizing problem type")
        if source is None:
            raise ValueError("the analyzed source identity is required")
        storage_path = source.path
        task = self._repositories.records.get_task(task_id)
        if task is None:
            raise ValueError("the admitted organizing Task was not found")
        # The TaskItem identity includes the verified *occurrence*, exactly like
        # the shared coordinator's `transition` identity: a same-path replacement
        # is a different concrete source and must never inherit the previous
        # version's review, while a repeated analysis of the same occurrence keeps
        # converging on the one item.
        occurrence = getattr(source, "occurrence_id", None) or getattr(source, "fingerprint", None)
        item_id = str(
            uuid5(
                NAMESPACE_URL,
                f"{task_id}:{source.storage_id}:{storage_path}:{occurrence or ''}",
            )
        )
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                existing = self._connection.execute(
                    "SELECT * FROM task_items WHERE item_id=?", (item_id,)
                ).fetchone()
                now = datetime.now(UTC)
                if existing is None:
                    # A kernel-admitted TaskItem is identified by its Task and
                    # concrete source path (``begin_item``), while this projector
                    # also serves the Files path whose item identity includes the
                    # verified occurrence.  Reuse the existing row when it is
                    # provably bound to the exact analyzed source/version; a
                    # replaced or unverifiable version is never re-pointed at
                    # this row (the insert below then fails closed).
                    candidate = self._connection.execute(
                        "SELECT * FROM task_items WHERE task_id=? AND storage_id=? "
                        "AND source_path=?",
                        (task_id, source.storage_id, storage_path),
                    ).fetchone()
                    if candidate is not None and self._item_matches_analyzed_source(
                        candidate, source
                    ):
                        existing = candidate
                        item_id = candidate["item_id"]
                if existing is None:
                    item = PersistentTaskItem(
                        item_id,
                        task_id,
                        source.storage_id,
                        source.resource_library_id,
                        storage_path,
                        f"{source.storage_id}:{storage_path}",
                        TaskItemStatus.PENDING,
                        "analyzed",
                        0,
                        now,
                        now,
                        source_occurrence_id=getattr(source, "occurrence_id", None),
                        source_fingerprint=getattr(source, "fingerprint", None),
                        source_fingerprint_state=(
                            "verified"
                            if getattr(source, "fingerprint", None)
                            and getattr(source, "occurrence_state", "unverified") == "verified"
                            else "unverified"
                        ),
                        source_observed_at=getattr(source, "observed_at", None),
                    )
                    self._connection.execute(
                        _TASK_ITEM_INSERT, self._repositories.records._item_values(item)
                    )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        # The native review services own their own atomic item+review write and
        # require the item to be in the analysis state, so this run publishes that
        # exact state first.  The item was admitted by this same analysis under
        # this Task, so the transition is the shared pipeline's own boundary and
        # never reopens a settled item.
        item = self._repositories.records.get_item(item_id)
        if item is None:
            return None
        if item.status in SETTLED_ITEM_STATUSES:
            return item_id
        waiting_status, waiting_stage = _PROBLEM_WAITING_STATES[problem]
        # A repeated analysis of the same verified occurrence converges on the
        # one TaskItem identity and must reuse the one legitimate unresolved
        # problem row already published for it.  The operator's own pending
        # decision choice and human-waiting state stay exactly as they are; a
        # second durable review row (or an analysis transition that no create
        # could complete) is never produced.  A problem that genuinely changed
        # is a different problem/occurrence and never reaches this branch.
        if self._pending_problem_row(problem, item_id) is not None:
            if item.status is not waiting_status:
                self._project_waiting_item(item, waiting_status, waiting_stage)
            return item_id
        # The review services own their own atomic item+review write and require
        # the item to be in the analysis state, so this run publishes that exact
        # state first.  The item was admitted by this same analysis under this
        # Task, so the transition is the shared pipeline's own boundary and never
        # reopens a settled item.  If the create then fails, the item is restored
        # to a truthful failed state instead of a durable, unusable processing row.
        if item.status is not TaskItemStatus.PROCESSING:
            item = replace(
                item,
                status=TaskItemStatus.PROCESSING,
                stage="analysis",
                updated_at=datetime.now(UTC),
            )
            # This is the analysis projection that the native review service
            # immediately advances to its waiting state.  It belongs to the
            # re-admitted Task and must not be routed through the legacy
            # unfenced writer, which now refuses a kernel-managed Task.
            with self._lock, self._connection:
                self._connection.execute(
                    _TASK_ITEM_UPSERT, self._repositories.records._item_values(item)
                )
        try:
            if problem == "recognition":
                from mediaflow.application.recognition_review import RecognitionReviewService

                RecognitionReviewService(self, tuple(recognition_types)).create(
                    item, strategy.recognition
                )
            elif problem == "metadata":
                from mediaflow.application.metadata_review import MetadataReviewService

                MetadataReviewService(self).create(
                    item, strategy.metadata, type_policy.metadata_policy_id
                )
            elif problem == "metadata_correction":
                from mediaflow.application.metadata_correction import MetadataCorrectionService

                if metadata_policy is None:
                    raise ValueError("the pinned MetadataPolicy is unavailable")
                MetadataCorrectionService(self, (metadata_policy,)).create(
                    item, strategy.metadata, metadata_policy, strategy.parsed
                )
            elif problem == "classification":
                from mediaflow.application.classification_review import (
                    ClassificationReviewService,
                )

                if classification_policy is None:
                    raise ValueError("the pinned ClassificationPolicy is unavailable")
                ClassificationReviewService(self).create(
                    item,
                    strategy.classification,
                    classification_policy,
                    strategy.metadata.identity,
                    media_library_id=type_policy.media_library_id,
                )
            elif problem == "conflict":
                from mediaflow.application.conflict_resolution import ConfirmationService

                waiting = replace(
                    item,
                    status=TaskItemStatus.WAITING_CONFIRM,
                    stage="waiting_confirm",
                    updated_at=datetime.now(UTC),
                    plan_id=plan.plan_id,
                    destination_storage_id=plan.target_storage_id,
                    destination_path=(
                        plan.destination_location.path if plan.destination_location else plan.target
                    ),
                    error=None,
                )
                ConfirmationService(self).create(
                    task_id=task_id,
                    item_id=item_id,
                    plan=plan,
                    policy=type_policy.organize_policy,
                    item=waiting,
                )
        except BaseException as error:
            # Never leave an item durably stuck in an analysis transition that no
            # review can complete.  The item becomes a truthful failed finding and
            # the caller reports a bounded failure instead of a confirmable summary.
            self._project_waiting_item(
                item,
                TaskItemStatus.FAILED,
                "organizing_problem_unavailable",
                error="the organizing problem could not be published for this analysis",
            )
            raise error
        return item_id

    @staticmethod
    def _item_matches_analyzed_source(row: sqlite3.Row, source) -> bool:
        """Whether one existing TaskItem row is the exact analyzed source version.

        The comparison is deliberately conservative: a recorded occurrence or
        fingerprint must be identical to the analyzed one.  A row without that
        evidence can only be reused when the analysis has no such evidence
        either, so a same-path replacement never inherits the previous version's
        review, and a known version is never silently replaced.
        """

        stored_occurrence = (
            row["source_occurrence_id"] if "source_occurrence_id" in row.keys() else None
        )
        stored_fingerprint = (
            row["source_fingerprint"] if "source_fingerprint" in row.keys() else None
        )
        occurrence = getattr(source, "occurrence_id", None)
        fingerprint = getattr(source, "fingerprint", None)
        if stored_occurrence and occurrence and stored_occurrence != occurrence:
            return False
        if stored_fingerprint and fingerprint and stored_fingerprint != fingerprint:
            return False
        if stored_occurrence and not occurrence:
            return False
        if stored_fingerprint and not fingerprint:
            return False
        return True

    def _pending_problem_row(self, problem: str, item_id: str) -> object | None:
        """The one unresolved problem row already published for this TaskItem.

        Reads the exact same durable review/confirmation table the live
        projection writes, so a repeated analysis of the same verified
        occurrence can never create a second row (or trip the item_id unique
        constraint) and never needs the legacy Job/continuation path.
        """

        table, pending = _PROBLEM_REVIEW_TABLES[problem]
        with self._lock:
            row = self._connection.execute(
                f"SELECT 1 FROM {table} WHERE item_id=? AND status=? LIMIT 1",
                (item_id, pending),
            ).fetchone()
        return row

    def _project_waiting_item(
        self,
        item: PersistentTaskItem,
        status: TaskItemStatus,
        stage: str,
        *,
        error: str | None = None,
    ) -> None:
        """Publish one coherent waiting/failed state for an item under its Task."""

        projected = replace(
            item,
            status=status,
            stage=stage,
            updated_at=datetime.now(UTC),
            error=error,
        )
        with self._lock, self._connection:
            self._connection.execute(
                _TASK_ITEM_UPSERT, self._repositories.records._item_values(projected)
            )

    def create_recognition_review(self, review, choices, item) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                """INSERT INTO recognition_reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                    review.selected_recognition_type,
                    review.decided_at.isoformat() if review.decided_at else None,
                    review.actor,
                ),
            )
            self._connection.executemany(
                "INSERT INTO recognition_review_choices VALUES (?, ?, ?, ?)",
                tuple(
                    (value.review_id, value.recognition_type_id, value.name, value.description)
                    for value in choices
                ),
            )
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("recognition review TaskItem is not processing")

    def create_recognition_review_with_evidence(
        self, review, choices, item: PersistentTaskItem, evidence: PipelineEvidence | None
    ) -> None:
        """Publish recognition blocker, waiting item, and evidence atomically."""

        with self._lock, self._connection:
            if evidence is not None:
                self._repositories.records._append_evidence_locked(evidence)
            self._connection.execute(
                """INSERT INTO recognition_reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                    review.selected_recognition_type,
                    review.decided_at.isoformat() if review.decided_at else None,
                    review.actor,
                ),
            )
            self._connection.executemany(
                "INSERT INTO recognition_review_choices VALUES (?, ?, ?, ?)",
                tuple(
                    (value.review_id, value.recognition_type_id, value.name, value.description)
                    for value in choices
                ),
            )
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND task_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    item.task_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("recognition review TaskItem is not processing")

    def get_recognition_review(self, review_id):
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM recognition_reviews WHERE review_id=?", (review_id,)
            ).fetchone()
        return self._recognition_review(row) if row else None

    def get_recognition_review_for_item(self, item_id):
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM recognition_reviews WHERE item_id=?", (item_id,)
            ).fetchone()
        return self._recognition_review(row) if row else None

    def list_recognition_reviews(self, *, limit=100):
        if not 1 <= limit <= 1000:
            raise ValueError("recognition review limit must be between 1 and 1000")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM recognition_reviews
                ORDER BY created_at DESC, review_id DESC LIMIT ?""",
                (limit,),
            ).fetchall()
        return tuple(self._recognition_review(row) for row in rows)

    def list_recognition_review_choices(self, review_id):
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM recognition_review_choices WHERE review_id=?
                ORDER BY recognition_type_id""",
                (review_id,),
            ).fetchall()
        return tuple(
            RecognitionReviewChoice(
                row["review_id"], row["recognition_type_id"], row["name"], row["description"]
            )
            for row in rows
        )

    def resolve_recognition_review(self, review, audit, item) -> None:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE recognition_reviews SET status=?, updated_at=?,
                selected_recognition_type=?, decided_at=?, actor=?
                WHERE review_id=? AND status=?""",
                (
                    review.status.value,
                    review.updated_at.isoformat(),
                    review.selected_recognition_type,
                    review.decided_at.isoformat(),
                    review.actor,
                    review.review_id,
                    RecognitionReviewStatus.PENDING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("recognition review is not pending")
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.WAITING_RECOGNITION.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("recognition review TaskItem is not waiting for recognition")
            self._connection.execute(
                "INSERT INTO recognition_review_decision_audit VALUES (?, ?, ?, ?, ?, ?)",
                (
                    audit.audit_id,
                    audit.review_id,
                    audit.recognition_type_id,
                    audit.decided_at.isoformat(),
                    audit.actor,
                    audit.note,
                ),
            )

    def list_recognition_review_audit(self, review_id):
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM recognition_review_decision_audit WHERE review_id=?
                ORDER BY decided_at, audit_id""",
                (review_id,),
            ).fetchall()
        return tuple(
            RecognitionReviewDecisionAudit(
                row["audit_id"],
                row["review_id"],
                row["recognition_type_id"],
                datetime.fromisoformat(row["decided_at"]),
                row["actor"],
                row["note"],
            )
            for row in rows
        )

    def create_metadata_review(
        self,
        review: MetadataReview,
        candidates: tuple[MetadataReviewCandidate, ...],
        item: PersistentTaskItem,
    ) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                """INSERT INTO metadata_reviews
                (review_id, task_id, item_id, source_storage_id, source_path, recognition_type,
                metadata_policy_id, query, outcome, status, created_at, updated_at) VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.recognition_type,
                    review.metadata_policy_id,
                    review.query,
                    review.outcome,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                ),
            )
            self._insert_metadata_review_candidates_locked(candidates)
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("metadata review TaskItem is not processing")

    def create_metadata_review_with_evidence(
        self,
        review: MetadataReview,
        candidates: tuple[MetadataReviewCandidate, ...],
        item: PersistentTaskItem,
        evidence: PipelineEvidence | None,
    ) -> None:
        """Publish metadata blocker, candidates, waiting item, and evidence atomically."""

        with self._lock, self._connection:
            if evidence is not None:
                self._repositories.records._append_evidence_locked(evidence)
            self._connection.execute(
                """INSERT INTO metadata_reviews
                (review_id, task_id, item_id, source_storage_id, source_path, recognition_type,
                metadata_policy_id, query, outcome, status, created_at, updated_at) VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.recognition_type,
                    review.metadata_policy_id,
                    review.query,
                    review.outcome,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                ),
            )
            self._insert_metadata_review_candidates_locked(candidates)
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND task_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    item.task_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("metadata review TaskItem is not processing")

    def _insert_metadata_review_candidates_locked(self, candidates) -> None:
        self._connection.executemany(
            """INSERT INTO metadata_review_candidates VALUES
            (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                (
                    value.review_id,
                    value.rank,
                    value.provider,
                    value.provider_id,
                    value.media_type,
                    value.title,
                    value.original_title,
                    value.canonical_year,
                    value.regional_year,
                    value.total_score,
                    value.matched_provider_title,
                    value.matched_title_source,
                    json.dumps(
                        [
                            {
                                "name": component.name,
                                "score": component.score,
                                "reason": component.reason,
                            }
                            for component in value.score_components
                        ],
                        ensure_ascii=False,
                        separators=(",", ":"),
                    ),
                )
                for value in candidates
            ),
        )

    def reopen_metadata_review(
        self,
        review: MetadataReview,
        candidates: tuple[MetadataReviewCandidate, ...],
        item: PersistentTaskItem,
    ) -> None:
        with self._lock, self._connection:
            self._reopen_metadata_review_locked(review, candidates, item, None)

    def reopen_metadata_review_with_evidence(
        self,
        review: MetadataReview,
        candidates: tuple[MetadataReviewCandidate, ...],
        item: PersistentTaskItem,
        evidence: PipelineEvidence | None,
    ) -> None:
        """Replace this item's candidates and waiting state atomically.

        The previous resolution audit is deliberately retained; only the live
        candidate snapshot and pending selection state are replaced.  The
        reused review identity keeps one current record per TaskItem.
        """

        with self._lock, self._connection:
            self._reopen_metadata_review_locked(review, candidates, item, evidence)

    def _reopen_metadata_review_locked(self, review, candidates, item, evidence) -> None:
        if evidence is not None:
            self._repositories.records._append_evidence_locked(evidence)
        cursor = self._connection.execute(
            """UPDATE metadata_reviews SET query=?, outcome=?, status=?, updated_at=?,
            selected_rank=NULL, selected_provider=NULL, selected_provider_id=NULL,
            selected_media_type=NULL, decided_at=NULL, actor=NULL
            WHERE review_id=? AND item_id=?""",
            (
                review.query,
                review.outcome,
                review.status.value,
                review.updated_at.isoformat(),
                review.review_id,
                review.item_id,
            ),
        )
        if cursor.rowcount != 1:
            raise ValueError("metadata review is not reopenable")
        self._connection.execute(
            "DELETE FROM metadata_review_candidates WHERE review_id=?",
            (review.review_id,),
        )
        self._insert_metadata_review_candidates_locked(candidates)
        cursor = self._connection.execute(
            """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
            WHERE item_id=? AND task_id=? AND status=?""",
            (
                item.status.value,
                item.stage,
                item.updated_at.isoformat(),
                item.item_id,
                item.task_id,
                TaskItemStatus.PROCESSING.value,
            ),
        )
        if cursor.rowcount != 1:
            raise ValueError("metadata review TaskItem is not processing")

    def get_metadata_review(self, review_id: str) -> MetadataReview | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM metadata_reviews WHERE review_id=?", (review_id,)
            ).fetchone()
        return self._metadata_review(row) if row else None

    def get_metadata_review_for_item(self, item_id: str) -> MetadataReview | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM metadata_reviews WHERE item_id=?", (item_id,)
            ).fetchone()
        return self._metadata_review(row) if row else None

    def list_metadata_reviews(self, *, limit: int = 100) -> tuple[MetadataReview, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 1000:
            raise ValueError("metadata review limit must be between 1 and 1000")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM metadata_reviews ORDER BY created_at DESC, review_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return tuple(self._metadata_review(row) for row in rows)

    def list_metadata_review_candidates(
        self, review_id: str
    ) -> tuple[MetadataReviewCandidate, ...]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM metadata_review_candidates WHERE review_id=? ORDER BY rank",
                (review_id,),
            ).fetchall()
        return tuple(self._metadata_review_candidate(row) for row in rows)

    def resolve_metadata_review(
        self,
        review: MetadataReview,
        audit: MetadataReviewDecisionAudit,
        item: PersistentTaskItem,
    ) -> None:
        if review.status is not MetadataReviewStatus.RESOLVED:
            raise ValueError("resolved metadata review status is required")
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE metadata_reviews SET status=?, updated_at=?, selected_rank=?,
                selected_provider=?, selected_provider_id=?, selected_media_type=?, decided_at=?,
                actor=? WHERE review_id=? AND status=?""",
                (
                    review.status.value,
                    review.updated_at.isoformat(),
                    review.selected_rank,
                    review.selected_provider,
                    review.selected_provider_id,
                    review.selected_media_type,
                    review.decided_at.isoformat() if review.decided_at else None,
                    review.actor,
                    review.review_id,
                    MetadataReviewStatus.PENDING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("metadata review is not pending")
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.WAITING_METADATA.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("metadata review TaskItem is not waiting for metadata")
            self._connection.execute(
                "INSERT INTO metadata_review_decision_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    audit.audit_id,
                    audit.review_id,
                    audit.selected_rank,
                    audit.provider,
                    audit.provider_id,
                    audit.media_type,
                    audit.decided_at.isoformat(),
                    audit.actor,
                    audit.note,
                ),
            )

    def list_metadata_review_audit(self, review_id: str) -> tuple[MetadataReviewDecisionAudit, ...]:
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM metadata_review_decision_audit WHERE review_id=?
                ORDER BY decided_at, audit_id""",
                (review_id,),
            ).fetchall()
        return tuple(
            MetadataReviewDecisionAudit(
                row["audit_id"],
                row["review_id"],
                row["selected_rank"],
                row["provider"],
                row["provider_id"],
                row["media_type"],
                datetime.fromisoformat(row["decided_at"]),
                row["actor"],
                row["note"],
            )
            for row in rows
        )

    def create_classification_review(
        self,
        review: ClassificationReview,
        choices: tuple[ClassificationReviewChoice, ...],
        item: PersistentTaskItem,
    ) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                """INSERT INTO classification_reviews
                (review_id, task_id, item_id, source_storage_id, source_path, recognition_type,
                classification_policy_id, provider, provider_id, media_type, title,
                canonical_year, status, created_at, updated_at) VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.recognition_type,
                    review.classification_policy_id,
                    review.provider,
                    review.provider_id,
                    review.media_type,
                    review.title,
                    review.canonical_year,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                ),
            )
            self._connection.executemany(
                "INSERT INTO classification_review_choices VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    (
                        value.review_id,
                        value.rank,
                        value.rule_id,
                        value.rule_name,
                        value.media_library_id,
                        value.relative_path,
                        value.priority,
                        value.description,
                    )
                    for value in choices
                ),
            )
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("classification review TaskItem is not processing")

    def create_classification_review_with_evidence(
        self,
        review: ClassificationReview,
        choices: tuple[ClassificationReviewChoice, ...],
        item: PersistentTaskItem,
        evidence: PipelineEvidence | None,
    ) -> None:
        """Publish classification blocker, choices, waiting item, and evidence atomically."""

        with self._lock, self._connection:
            if evidence is not None:
                self._repositories.records._append_evidence_locked(evidence)
            self._connection.execute(
                """INSERT INTO classification_reviews
                (review_id, task_id, item_id, source_storage_id, source_path, recognition_type,
                classification_policy_id, provider, provider_id, media_type, title,
                canonical_year, status, created_at, updated_at) VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    review.review_id,
                    review.task_id,
                    review.item_id,
                    review.source_storage_id,
                    review.source_path,
                    review.recognition_type,
                    review.classification_policy_id,
                    review.provider,
                    review.provider_id,
                    review.media_type,
                    review.title,
                    review.canonical_year,
                    review.status.value,
                    review.created_at.isoformat(),
                    review.updated_at.isoformat(),
                ),
            )
            self._connection.executemany(
                "INSERT INTO classification_review_choices VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    (
                        value.review_id,
                        value.rank,
                        value.rule_id,
                        value.rule_name,
                        value.media_library_id,
                        value.relative_path,
                        value.priority,
                        value.description,
                    )
                    for value in choices
                ),
            )
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND task_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    item.task_id,
                    TaskItemStatus.PROCESSING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("classification review TaskItem is not processing")

    def get_classification_review(self, review_id: str) -> ClassificationReview | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM classification_reviews WHERE review_id=?", (review_id,)
            ).fetchone()
        return self._classification_review(row) if row else None

    def get_classification_review_for_item(self, item_id: str) -> ClassificationReview | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM classification_reviews WHERE item_id=?", (item_id,)
            ).fetchone()
        return self._classification_review(row) if row else None

    def list_classification_reviews(self, *, limit: int = 100) -> tuple[ClassificationReview, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 1000:
            raise ValueError("classification review limit must be between 1 and 1000")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM classification_reviews
                ORDER BY created_at DESC, review_id DESC LIMIT ?""",
                (limit,),
            ).fetchall()
        return tuple(self._classification_review(row) for row in rows)

    def list_classification_review_choices(
        self, review_id: str
    ) -> tuple[ClassificationReviewChoice, ...]:
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM classification_review_choices WHERE review_id=?
                ORDER BY rank""",
                (review_id,),
            ).fetchall()
        return tuple(self._classification_review_choice(row) for row in rows)

    def resolve_classification_review(
        self,
        review: ClassificationReview,
        audit: ClassificationReviewDecisionAudit,
        item: PersistentTaskItem,
    ) -> None:
        if review.status is not ClassificationReviewStatus.RESOLVED:
            raise ValueError("resolved classification review status is required")
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE classification_reviews SET status=?, updated_at=?, selected_rank=?,
                selected_rule_id=?, selected_media_library_id=?, selected_relative_path=?,
                decided_at=?, actor=? WHERE review_id=? AND status=?""",
                (
                    review.status.value,
                    review.updated_at.isoformat(),
                    review.selected_rank,
                    review.selected_rule_id,
                    review.selected_media_library_id,
                    review.selected_relative_path,
                    review.decided_at.isoformat() if review.decided_at else None,
                    review.actor,
                    review.review_id,
                    ClassificationReviewStatus.PENDING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("classification review is not pending")
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.WAITING_CLASSIFICATION.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("classification review TaskItem is not waiting")
            self._connection.execute(
                """INSERT INTO classification_review_decision_audit VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    audit.audit_id,
                    audit.review_id,
                    audit.selected_rank,
                    audit.rule_id,
                    audit.media_library_id,
                    audit.relative_path,
                    audit.decided_at.isoformat(),
                    audit.actor,
                    audit.note,
                ),
            )

    def list_classification_review_audit(
        self, review_id: str
    ) -> tuple[ClassificationReviewDecisionAudit, ...]:
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM classification_review_decision_audit WHERE review_id=?
                ORDER BY decided_at, audit_id""",
                (review_id,),
            ).fetchall()
        return tuple(
            ClassificationReviewDecisionAudit(
                row["audit_id"],
                row["review_id"],
                row["selected_rank"],
                row["rule_id"],
                row["media_library_id"],
                row["relative_path"],
                datetime.fromisoformat(row["decided_at"]),
                row["actor"],
                row["note"],
            )
            for row in rows
        )

    def get_metadata_correction(self, review_id):
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM metadata_corrections WHERE review_id=?", (review_id,)
            ).fetchone()
        return self._metadata_correction(row) if row else None

    def get_metadata_correction_for_item(self, item_id):
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM metadata_corrections WHERE item_id=?", (item_id,)
            ).fetchone()
        return self._metadata_correction(row) if row else None

    def list_metadata_corrections(self, *, limit=100):
        if not 1 <= limit <= 1000:
            raise ValueError("metadata correction limit must be between 1 and 1000")
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM metadata_corrections
                ORDER BY created_at DESC, review_id DESC LIMIT ?""",
                (limit,),
            ).fetchall()
        return tuple(self._metadata_correction(row) for row in rows)

    def resolve_metadata_correction(self, review, audit, item) -> None:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE metadata_corrections SET status=?, updated_at=?, corrected_query=?,
                corrected_year=?, corrected_media_type=?, direct_provider_id=?,
                decided_at=?, actor=?
                WHERE review_id=? AND status=?""",
                (
                    review.status.value,
                    review.updated_at.isoformat(),
                    review.corrected_query,
                    review.corrected_year,
                    review.corrected_media_type,
                    review.direct_provider_id,
                    review.decided_at.isoformat(),
                    review.actor,
                    review.review_id,
                    MetadataCorrectionStatus.PENDING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("metadata correction is not pending")
            cursor = self._connection.execute(
                """UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL
                WHERE item_id=? AND status=?""",
                (
                    item.status.value,
                    item.stage,
                    item.updated_at.isoformat(),
                    item.item_id,
                    TaskItemStatus.WAITING_METADATA_CORRECTION.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("TaskItem is not waiting for metadata correction")
            self._connection.execute(
                """INSERT INTO metadata_correction_decision_audit
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    audit.audit_id,
                    audit.review_id,
                    audit.corrected_query,
                    audit.corrected_year,
                    audit.corrected_media_type,
                    audit.direct_provider_id,
                    audit.decided_at.isoformat(),
                    audit.actor,
                    audit.note,
                ),
            )

    def list_metadata_correction_audit(self, review_id):
        with self._lock:
            rows = self._connection.execute(
                """SELECT * FROM metadata_correction_decision_audit WHERE review_id=?
                ORDER BY decided_at, audit_id""",
                (review_id,),
            ).fetchall()
        return tuple(
            MetadataCorrectionDecisionAudit(
                row["audit_id"],
                row["review_id"],
                row["corrected_query"],
                row["corrected_year"],
                row["corrected_media_type"],
                row["direct_provider_id"],
                datetime.fromisoformat(row["decided_at"]),
                row["actor"],
                row["note"],
            )
            for row in rows
        )

    def get_confirmation(self, confirmation_id: str) -> ConflictConfirmation | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM conflict_confirmations WHERE confirmation_id=?",
                (confirmation_id,),
            ).fetchone()
        return self._confirmation(row) if row else None

    def list_confirmations(
        self, *, status: ConfirmationStatus | None = None, limit: int | None = None
    ) -> tuple[ConflictConfirmation, ...]:
        if limit is not None and (
            isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 1000
        ):
            raise ValueError("confirmation limit must be between 1 and 1000")
        query = "SELECT * FROM conflict_confirmations"
        parameters: tuple[object, ...] = ()
        if status is not None:
            query += " WHERE status=?"
            parameters = (status.value,)
        query += " ORDER BY created_at, confirmation_id"
        if limit is not None:
            query += " LIMIT ?"
            parameters += (limit,)
        with self._lock:
            rows = self._connection.execute(query, parameters).fetchall()
        return tuple(self._confirmation(row) for row in rows)

    def resolve_confirmation(
        self,
        confirmation: ConflictConfirmation,
        audit: ConflictDecisionAudit,
        item: PersistentTaskItem | None = None,
    ) -> None:
        if confirmation.status is not ConfirmationStatus.RESOLVED:
            raise ValueError("resolved confirmation status is required")
        task_settled = False
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """UPDATE conflict_confirmations SET status=?, updated_at=?,
                selected_strategy=?, proposed_destination_path=?, overwrite_authorized=?,
                actor=?, note=? WHERE confirmation_id=? AND status=?""",
                (
                    confirmation.status.value,
                    confirmation.updated_at.isoformat(),
                    confirmation.selected_strategy,
                    confirmation.proposed_destination_path,
                    int(confirmation.overwrite_authorized),
                    confirmation.actor,
                    confirmation.note,
                    confirmation.confirmation_id,
                    ConfirmationStatus.PENDING.value,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("confirmation is not pending")
            if item is not None:
                cursor = self._connection.execute(
                    """UPDATE task_items SET status=?, stage=?, updated_at=?
                    WHERE item_id=? AND status=?""",
                    (
                        item.status.value,
                        item.stage,
                        item.updated_at.isoformat(),
                        item.item_id,
                        TaskItemStatus.WAITING_CONFIRM.value,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ValueError("confirmation TaskItem is not waiting for confirmation")
                if item.status is TaskItemStatus.SKIPPED:
                    task_settled = self._repositories.recovery._settle_last_decided_item_locked(
                        item.task_id, item.updated_at
                    )
            self._connection.execute(
                "INSERT INTO conflict_decision_audit VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    audit.audit_id,
                    audit.confirmation_id,
                    audit.strategy,
                    audit.decided_at.isoformat(),
                    int(audit.overwrite_authorized),
                    audit.actor,
                    audit.note,
                ),
            )
        if task_settled:
            self._repositories.queue._publish_settled_task(confirmation.task_id)

    def list_confirmation_audit(self, confirmation_id: str) -> tuple[ConflictDecisionAudit, ...]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM conflict_decision_audit WHERE confirmation_id=? ORDER BY decided_at",
                (confirmation_id,),
            ).fetchall()
        return tuple(
            ConflictDecisionAudit(
                row["audit_id"],
                row["confirmation_id"],
                row["strategy"],
                datetime.fromisoformat(row["decided_at"]),
                bool(row["overwrite_authorized"]),
                row["actor"],
                row["note"],
            )
            for row in rows
        )

    @staticmethod
    def _confirmation_values(value: ConflictConfirmation) -> tuple[object, ...]:
        return (
            value.confirmation_id,
            value.task_id,
            value.item_id,
            value.plan_id,
            value.conflict_type,
            value.source_storage_id,
            value.source_path,
            value.destination_storage_id,
            value.destination_path,
            value.configured_strategy,
            value.status.value,
            value.created_at.isoformat(),
            value.updated_at.isoformat(),
            value.selected_strategy,
            value.proposed_destination_path,
            int(value.overwrite_authorized),
            value.actor,
            value.note,
        )

    @staticmethod
    def _confirmation(row: sqlite3.Row) -> ConflictConfirmation:
        return ConflictConfirmation(
            row["confirmation_id"],
            row["task_id"],
            row["item_id"],
            row["plan_id"],
            row["conflict_type"],
            row["source_storage_id"],
            row["source_path"],
            row["destination_storage_id"],
            row["destination_path"],
            row["configured_strategy"],
            ConfirmationStatus(row["status"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            row["selected_strategy"],
            row["proposed_destination_path"],
            bool(row["overwrite_authorized"]),
            row["actor"],
            row["note"],
        )

    @staticmethod
    def _recognition_review(row: sqlite3.Row) -> RecognitionReview:
        return RecognitionReview(
            row["review_id"],
            row["task_id"],
            row["item_id"],
            row["source_storage_id"],
            row["source_path"],
            RecognitionReviewStatus(row["status"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            row["selected_recognition_type"],
            datetime.fromisoformat(row["decided_at"]) if row["decided_at"] else None,
            row["actor"],
        )

    @staticmethod
    def _metadata_correction(row: sqlite3.Row) -> MetadataCorrectionReview:
        return MetadataCorrectionReview(
            row["review_id"],
            row["task_id"],
            row["item_id"],
            row["source_storage_id"],
            row["source_path"],
            row["recognition_type"],
            row["metadata_policy_id"],
            row["provider_id"],
            row["original_query"],
            row["original_year"],
            row["original_media_type"],
            row["outcome"],
            MetadataCorrectionStatus(row["status"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            row["corrected_query"],
            row["corrected_year"],
            row["corrected_media_type"],
            row["direct_provider_id"],
            datetime.fromisoformat(row["decided_at"]) if row["decided_at"] else None,
            row["actor"],
        )

    @staticmethod
    def _metadata_review(row: sqlite3.Row) -> MetadataReview:
        return MetadataReview(
            row["review_id"],
            row["task_id"],
            row["item_id"],
            row["source_storage_id"],
            row["source_path"],
            row["recognition_type"],
            row["metadata_policy_id"],
            row["query"],
            row["outcome"],
            MetadataReviewStatus(row["status"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            row["selected_rank"],
            row["selected_provider"],
            row["selected_provider_id"],
            row["selected_media_type"],
            datetime.fromisoformat(row["decided_at"]) if row["decided_at"] else None,
            row["actor"],
        )

    @staticmethod
    def _metadata_review_candidate(row: sqlite3.Row) -> MetadataReviewCandidate:
        components = json.loads(row["score_components"])
        return MetadataReviewCandidate(
            row["review_id"],
            row["rank"],
            row["provider"],
            row["provider_id"],
            row["media_type"],
            row["title"],
            row["original_title"],
            row["canonical_year"],
            row["regional_year"],
            row["total_score"],
            row["matched_provider_title"],
            row["matched_title_source"],
            tuple(
                MetadataReviewScoreComponent(
                    str(component["name"]),
                    float(component["score"]),
                    str(component["reason"]),
                )
                for component in components
            ),
        )

    @staticmethod
    def _classification_review(row: sqlite3.Row) -> ClassificationReview:
        return ClassificationReview(
            row["review_id"],
            row["task_id"],
            row["item_id"],
            row["source_storage_id"],
            row["source_path"],
            row["recognition_type"],
            row["classification_policy_id"],
            row["provider"],
            row["provider_id"],
            row["media_type"],
            row["title"],
            row["canonical_year"],
            ClassificationReviewStatus(row["status"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            row["selected_rank"],
            row["selected_rule_id"],
            row["selected_media_library_id"],
            row["selected_relative_path"],
            datetime.fromisoformat(row["decided_at"]) if row["decided_at"] else None,
            row["actor"],
        )

    @staticmethod
    def _classification_review_choice(row: sqlite3.Row) -> ClassificationReviewChoice:
        return ClassificationReviewChoice(
            row["review_id"],
            row["rank"],
            row["rule_id"],
            row["rule_name"],
            row["media_library_id"],
            row["relative_path"],
            row["priority"],
            row["description"],
        )
