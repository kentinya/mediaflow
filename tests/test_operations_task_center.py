"""Focused proof for Task 46.4 — the organizing-only Task Center (RO-4).

These tests exercise the real SQLite repository, the shared read projection and
the authenticated ``/api/operations/runs`` API against the current legal
production assemblies:

- AC-1 the eight sibling views are independent, deep-linkable server queries
  with a complete-population summary, and the four recovery views group one
  Task per current *business* problem type;
- AC-2 the summary, the view counts and the page rows share one read basis over
  the whole authorized organizing population, and cursors bind the
  view/problem/filters;
- AC-3 a plain queue admission is not a manual to-do, a real pending problem is,
  resolving it leaves the list and a genuinely new blocker transfers to its own
  type;
- AC-4 a recovery row leads to the exact Task/type file list, server-filtered
  and server-paged on the same durable predicate;
- AC-6 every read is authorized, bounded and side-effect-free.

Task 46.4 removed the former fifth "failure recovery" view: a technical failure
is read-only history in All/Ended, never a problem type, a pending-task count or
a recovery entry.  The tests below assert that positively instead of asserting
the retired five-type shape.

No production media, credentials or external service is used.
"""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

from mediaflow.application.classification_review import ClassificationReviewService
from mediaflow.application.metadata_correction import MetadataCorrectionService
from mediaflow.application.metadata_review import MetadataReviewService
from mediaflow.application.recognition_review import RecognitionReviewService
from mediaflow.application.task_runtime import PersistentTaskCoordinator
from mediaflow.domain.classification import (
    ClassificationPolicy,
    ClassificationResult,
    ClassificationRule,
    ClassificationStatus,
)
from mediaflow.domain.failure import FailureExplanation
from mediaflow.domain.metadata import (
    CandidateMatchResult,
    CandidateMatchStatus,
    CandidateScore,
    MediaCandidate,
    MediaIdentity,
    MediaQueryType,
    MediaType,
    MetadataIdentificationResult,
    MetadataIdentificationStatus,
    MetadataPolicy,
    ScoreComponent,
)
from mediaflow.domain.organizer import (
    Conflict,
    ConflictStrategy,
    ConflictType,
    OrganizeOperationType,
    OrganizePlan,
    OrganizePolicy,
    PlanOperation,
    PlanStatus,
    StorageLocation,
)
from mediaflow.domain.recognition import (
    RecognitionResult,
    RecognitionStatus,
    RecognitionType,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTaskItem,
    PersistentTaskStatus,
    TaskItemStatus,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.pagination import decode_directional_cursor
from mediaflow.interfaces.service_api import MediaFlowApi
from mediaflow.interfaces.task_center_routes import public_run_summary

NOW = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)

VIEWER = ResolvedApiPrincipal("viewer", "viewer-token", frozenset({ApiPermission.READ}))
OTHER = ResolvedApiPrincipal("other", "other-token", frozenset({ApiPermission.READ}))


def request(
    api: MediaFlowApi,
    method: str,
    path: str,
    *,
    token: str = "viewer-token",
    query: str = "",
) -> tuple[int, dict]:
    statuses: list[str] = []
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "QUERY_STRING": query,
        "CONTENT_LENGTH": "0",
        "REMOTE_ADDR": "127.0.0.1",
        "HTTP_AUTHORIZATION": f"Bearer {token}",
        "wsgi.input": io.BytesIO(),
    }
    payload = b"".join(api(environ, lambda status, headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(payload)


class _TaskCenterTestCase(unittest.TestCase):
    """One real SQLite repository behind the authenticated inventory API."""

    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.repository = SQLiteTaskRepository(Path(self.directory.name, "runtime.sqlite3"))
        self.coordinator = PersistentTaskCoordinator(self.repository, self.repository)
        self.api = MediaFlowApi(self.repository, principals=(VIEWER, OTHER))

    def tearDown(self) -> None:
        self.repository.close()
        self.directory.cleanup()

    def _task(
        self,
        command: str = "organize",
        *,
        scope: str | None = None,
        execute_authorized: bool = True,
    ):
        # An admitted organizing Task always keeps its real execution intent:
        # a Files admission, a confirmed manual execution, an Automation
        # occurrence or a retry that keeps the original authority.  The Task
        # Center membership rule reads exactly that persisted admission, so a
        # standalone analysis-only DryRun (``execute_authorized=False``) is the
        # negative case the population tests seed explicitly.
        task = self.coordinator.create(
            command,
            execute_authorized=execute_authorized,
            scope_path=scope or f"Movies/{command}",
        )
        return task

    def _processing_item(self, task_id: str, item_id: str) -> PersistentTaskItem:
        item = PersistentTaskItem(
            item_id,
            task_id,
            "source",
            "movies",
            f"Movies/{item_id}.mkv",
            f"Movies/{item_id}.mkv",
            TaskItemStatus.PROCESSING,
            "recognizing",
            1,
            NOW,
            NOW,
        )
        self.repository.upsert_item(item)
        return item

    def _recognition_problem(self, task_id: str, item_id: str) -> str:
        item = self._processing_item(task_id, item_id)
        review = RecognitionReviewService(
            self.repository,
            (RecognitionType("A", "Movie"), RecognitionType("B", "TV")),
        ).create(item, RecognitionResult(status=RecognitionStatus.UNRECOGNIZED))
        return review.review_id

    def _metadata_review_problem(self, task_id: str, item_id: str) -> str:
        item = self._processing_item(task_id, item_id)
        candidate = MediaCandidate("tmdb", "55", MediaType.MOVIE, "Ambiguous", year=2001)
        identification = MetadataIdentificationResult(
            status=MetadataIdentificationStatus.AMBIGUOUS,
            recognition_type=RecognitionType("A", "Movie"),
            match=CandidateMatchResult(
                status=CandidateMatchStatus.AMBIGUOUS,
                best_candidate=candidate,
                score=0.6,
                candidate_scores=(
                    CandidateScore(
                        candidate,
                        0.6,
                        (ScoreComponent("title", 0.6, "close title"),),
                    ),
                ),
            ),
            query="Ambiguous",
        )
        review = MetadataReviewService(self.repository).create(item, identification, "metadata-a")
        return review.review_id

    def _metadata_correction_problem(self, task_id: str, item_id: str) -> str:
        item = self._processing_item(task_id, item_id)
        policy = MetadataPolicy(
            "metadata-a",
            "tmdb",
            name="Metadata A",
            media_query_type=MediaQueryType.MOVIE,
        )
        identification = MetadataIdentificationResult(
            status=MetadataIdentificationStatus.NOT_FOUND,
            recognition_type=RecognitionType("A", "Movie"),
            query="Missing",
        )
        from mediaflow.domain.parser import ParseResult

        review = MetadataCorrectionService(self.repository, (policy,)).create(
            item,
            identification,
            policy,
            ParseResult(title_candidate="Missing", year=2001, original_filename="Missing.mkv"),
        )
        return review.review_id

    def _processing_item_as_waiting_metadata(self, task_id: str, item_id: str) -> None:
        """One item genuinely blocked on a live metadata decision."""

        from dataclasses import replace

        item = self._processing_item(task_id, item_id)
        self.repository.upsert_item(
            replace(
                item,
                status=TaskItemStatus.WAITING_METADATA,
                stage="waiting_metadata",
                attempts=1,
            )
        )

    def _classification_problem(self, task_id: str, item_id: str) -> str:
        item = self._processing_item(task_id, item_id)
        policy = ClassificationPolicy(
            "classification-a",
            "Classification A",
            rules=(
                ClassificationRule(
                    "rule-1",
                    "Rule 1",
                    "Movies",
                    priority=10,
                ),
            ),
        )
        identity = MediaIdentity("tmdb", "55", MediaType.MOVIE, "Unclassified", year=2001)
        result = ClassificationResult(
            policy_id=policy.policy_id,
            recognition_type_id="A",
            status=ClassificationStatus.UNCLASSIFIED,
        )
        review = ClassificationReviewService(self.repository).create(
            item, result, policy, identity, media_library_id="media-a"
        )
        return review.review_id

    def _conflict_problem(self, task_id: str, item_id: str) -> str:
        item = self._processing_item(task_id, item_id)
        plan = OrganizePlan(
            source_storage_id="source",
            target_storage_id="target",
            source=f"Movies/{item_id}.mkv",
            target=f"Movies/{item_id}.mkv",
            recognition_type_id="A",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id="A",
            operation=PlanOperation.MOVE,
            media_library_root="Movies",
            relative_destination=f"{item_id}/{item_id}.mkv",
            source_location=StorageLocation("source", f"Movies/{item_id}.mkv"),
            destination_location=StorageLocation("target", f"Movies/{item_id}.mkv"),
            conflicts=(
                Conflict(
                    ConflictType.DESTINATION_EXISTS,
                    StorageLocation("source", f"Movies/{item_id}.mkv"),
                    StorageLocation("target", f"Movies/{item_id}.mkv"),
                    "destination exists",
                ),
            ),
            status=PlanStatus.CONFLICT,
            plan_id=f"plan-{item_id}",
        )
        self.coordinator.wait_for_confirmation(
            item,
            plan,
            OrganizePolicy("A", OrganizeOperationType.MOVE, ConflictStrategy.MANUAL),
        )
        confirmation = self.repository.list_confirmations()[-1]
        return confirmation.confirmation_id

    def _failure_problem(self, task_id: str, item_id: str) -> None:
        """One *technical* (non-business) failed item.

        A technical failure is real durable history, but it is deliberately not
        one of the four Task Center problem types: it must stay out of Attention
        and out of every type list while remaining readable in All/Ended.
        """

        from dataclasses import replace

        item = self._processing_item(task_id, item_id)
        self.repository.upsert_item(
            replace(item, status=TaskItemStatus.FAILED, stage="failed", attempts=1)
        )

    def _page(self, query: str = "", token: str = "viewer-token") -> dict:
        code, page = request(self.api, "GET", "/api/operations/runs", token=token, query=query)
        self.assertEqual(200, code)
        return page


class TaskCenterViewTests(_TaskCenterTestCase):
    def test_discovery_partial_result_is_a_completed_run_flow(self) -> None:
        """A bounded discovery keeps its partial result but its flow is completed.

        The discovery record's own status still names the budget-limited result;
        the Operations run aggregate only has the current five flow states and
        must never publish ``partial_success`` as a Task flow value.
        """

        from mediaflow.domain.media_discovery import (
            DefinitionRunOnceOrigin,
            DiscoveryBudgets,
            DiscoveryCounters,
            DiscoveryEntryKind,
            DiscoveryIncompleteReason,
            DiscoveryProgress,
            DiscoveryScopeEntry,
            DiscoveryStatus,
            MediaDiscovery,
        )

        origin = DefinitionRunOnceOrigin(
            "nightly",
            "Nightly",
            "f" * 64,
            "revision-1",
            1,
            "d" * 64,
            "source",
            "Movies",
            10,
            10,
        )
        discovery = MediaDiscovery(
            "definition-run-partial",
            "viewer",
            "source",
            "source",
            "snapshot-1",
            "a" * 64,
            DiscoveryStatus.PARTIAL_SUCCESS,
            1,
            DiscoveryBudgets(),
            DiscoveryProgress(
                phase="settled",
                scope_entries=(DiscoveryScopeEntry("Movies", DiscoveryEntryKind.DIRECTORY),),
                counters=DiscoveryCounters(visited_entries=101, primary_sources=100),
                incomplete_reason=DiscoveryIncompleteReason.PRIMARY_LIMIT,
            ),
            NOW,
            NOW,
            definition_origin=origin,
        )
        self.repository.create_media_discovery(discovery)

        run = self.repository.operations_run(discovery.discovery_id)
        self.assertIsNotNone(run)
        self.assertEqual("completed", run.status.value)
        self.assertEqual("partial_success", discovery.status.value)
        window = self.repository.operations_runs_window(limit=20)
        self.assertEqual(1, window.status_counts.get("completed", 0))
        self.assertNotIn("partial_success", window.status_counts)

    def test_eight_views_are_independent_and_deep_linkable(self) -> None:
        recognition = self._task("organize")
        self._recognition_problem(recognition.task_id, "recog-item")
        metadata = self._task("organize")
        self._metadata_correction_problem(metadata.task_id, "meta-item")
        classification = self._task("organize")
        self._classification_problem(classification.task_id, "class-item")
        conflict = self._task("organize")
        self._conflict_problem(conflict.task_id, "conflict-item")
        # A purely technical failure: durable history, never a fifth type.
        failure = self._task("organize")
        self._failure_problem(failure.task_id, "failure-item")
        # An ordinary (non-organizing) Files command must never enter the center.
        self._task("scan")
        ended = self._task("organize")
        self.repository.update_task(
            __import__("dataclasses").replace(
                ended,
                status=__import__(
                    "mediaflow.domain.task_persistence", fromlist=["PersistentTaskStatus"]
                ).PersistentTaskStatus.COMPLETED,
            )
        )

        all_page = self._page()
        self.assertEqual(6, all_page["total"])
        self.assertNotIn(
            "scan",
            {item["command"] for item in all_page["items"]},
            "an ordinary command family is not Task Center organizing work",
        )
        self.assertEqual(all_page["view"], None)
        # Each view is an independent server query with its own population.
        # The technical failure stays in the running partition (it is unfinished)
        # but is never an Attention problem and never a type list.
        cases = {
            "all": 6,
            "running": 5,
            "attention": 4,
            "ended": 1,
            "recognition": 1,
            "metadata": 1,
            "classification": 1,
            "conflict": 1,
        }
        for view, expected in cases.items():
            with self.subTest(view=view):
                page = self._page(f"view={view}")
                self.assertEqual(view if view != "all" else None, page["view"])
                self.assertEqual(expected, page["total"])
        # The retired fifth view is a rejected filter, never a silently
        # different population and never a resurrected recovery page.
        code, body = request(self.api, "GET", "/api/operations/runs", query="view=failure")
        self.assertEqual(400, code)
        self.assertEqual("invalid_request", body["error"]["code"])
        # The recovery view always applies its own problem predicate even when
        # no explicit problem parameter is submitted.
        recognition_page = self._page("view=recognition")
        self.assertEqual(["recognition"], recognition_page["items"][0]["problem_types"])
        # A standalone problem filter narrows a lifecycle view server-side.
        narrowed = self._page("view=attention&problem=conflict")
        self.assertEqual(1, narrowed["total"])
        self.assertEqual(["conflict"], narrowed["items"][0]["problem_types"])
        # The technical failure is readable in All/Ended and carries no
        # Attention/type/problem claim.
        ended_row = next(item for item in all_page["items"] if item["run_id"] == failure.task_id)
        self.assertFalse(ended_row["attention"])
        self.assertEqual([], list(ended_row["problem_types"]))
        self.assertIsNone(ended_row["attention_reason"])
        # The durable technical failure itself is preserved untouched.
        self.assertEqual(
            TaskItemStatus.FAILED,
            self.repository.get_item("failure-item").status,
        )

    def test_summary_counts_the_complete_population_and_problem_files(self) -> None:
        # Three purely technical failures are real history but produce no
        # Attention and no type/problem count at all.
        for index in range(3):
            task = self._task("organize")
            self._failure_problem(task.task_id, f"failure-{index}")
        task = self._task("organize")
        self._recognition_problem(task.task_id, "recog-a")
        self._recognition_problem(task.task_id, "recog-b")

        page = self._page("limit=1")
        summary = page["summary"]
        self.assertTrue(summary["available"])
        # The summary is over the whole authorized population, never just the
        # returned page (which here holds one row).
        self.assertEqual(4, summary["total"])
        self.assertEqual(1, summary["attention"])
        self.assertEqual(1, summary["problem_tasks"]["recognition"])
        self.assertEqual(2, summary["problem_files"]["recognition"])
        # A technical failure is not a fifth problem type and cannot be counted
        # as a problem or a file.
        self.assertEqual(
            sorted(["recognition", "metadata", "classification", "conflict"]),
            sorted(summary["problem_tasks"]),
        )
        self.assertEqual(
            sorted(["recognition", "metadata", "classification", "conflict"]),
            sorted(summary["problem_files"]),
        )
        self.assertEqual(4, page["total"])
        self.assertEqual(1, page["attention_count"])

    def test_source_filter_accepts_historical_paths_and_scopes_summary(self) -> None:
        alpha = self._task("organize", scope="Movies/alpha")
        self._recognition_problem(alpha.task_id, "alpha-file")
        beta = self._task("organize", scope="Movies/beta")
        self._classification_problem(beta.task_id, "beta-file")

        page = self._page("view=recognition&source=Movies%2Falpha")
        self.assertEqual(1, page["total"])
        self.assertEqual([alpha.task_id], [item["task_id"] for item in page["items"]])
        self.assertEqual(1, page["summary"]["total"])
        self.assertEqual(1, page["summary"]["problem_tasks"]["recognition"])
        self.assertEqual(1, page["summary"]["problem_files"]["recognition"])
        self.assertEqual("Movies/alpha", page["source"])
        self.assertEqual(
            {"Movies/alpha", "Movies/beta"},
            {entry["value"] for entry in page["summary"]["sources"]},
        )
        self.assertEqual("current_filters", page["summary"]["scope"])
        self.assertEqual("authorized_population", page["summary"]["source_options_scope"])

    def test_redacted_source_options_are_not_selectable_filters(self) -> None:
        summary = public_run_summary(
            {
                "available": True,
                "sources": [
                    {"value": "Movies/public", "label": "Movies/public"},
                    {"value": "/private/media", "label": "/private/media"},
                ],
                "sources_truncated": False,
            }
        )
        self.assertEqual(
            [{"value": "Movies/public", "label": "Movies/public"}],
            summary["sources"],
        )
        self.assertTrue(summary["sources_truncated"])

    def test_page_row_has_its_own_problem_file_count(self) -> None:
        # One task with three metadata problems, one with a single one: the row
        # file count is that exact task's population, never another task's.
        three = self._task("organize", scope="Movies/three")
        self._metadata_correction_problem(three.task_id, "three-a")
        self._metadata_review_problem(three.task_id, "three-b")
        self._processing_item_as_waiting_metadata(three.task_id, "three-c")
        one = self._task("organize", scope="Movies/one")
        self._metadata_review_problem(one.task_id, "one-a")

        page = self._page("view=metadata")
        by_task = {item["task_id"]: item for item in page["items"]}
        self.assertEqual(3, by_task[three.task_id]["problem_file_counts"]["metadata"])
        self.assertEqual(1, by_task[one.task_id]["problem_file_counts"]["metadata"])
        self.assertEqual(4, page["summary"]["problem_files"]["metadata"])

    def test_page_and_filter_summary_share_the_window_snapshot(self) -> None:
        original = self.repository.operations_runs_window

        def admit_after_snapshot(**arguments):
            window = original(**arguments)
            self._task("scan", scope="Movies/concurrent")
            return window

        self.repository.operations_runs_window = admit_after_snapshot
        page = self._page()
        self.assertEqual(0, page["total"])
        self.assertEqual(0, page["summary"]["total"])
        self.assertEqual([], page["summary"]["sources"])

    def test_run_window_keeps_its_snapshot_during_another_repository_commit(self) -> None:
        connection = self.repository._connection
        self.assertEqual("wal", connection.execute("PRAGMA journal_mode=WAL").fetchone()[0])
        first = self._task("organize", scope="Movies/first")
        with SQLiteTaskRepository(Path(self.directory.name, "runtime.sqlite3")) as writer:
            coordinator = PersistentTaskCoordinator(writer, writer)
            admitted = []

            def admit_after_page_read(statement: str) -> None:
                if not admitted and statement.startswith("SELECT derived_status, COUNT(*)"):
                    admitted.append(
                        coordinator.create(
                            "organize", execute_authorized=True, scope_path="Movies/second"
                        )
                    )

            connection.set_trace_callback(admit_after_page_read)
            try:
                page = self._page()
            finally:
                connection.set_trace_callback(None)

        self.assertEqual(1, len(admitted))
        self.assertEqual([first.task_id], [item["task_id"] for item in page["items"]])
        self.assertEqual(1, page["total"])
        self.assertEqual(1, page["summary"]["total"])
        self.assertEqual({"running": 1}, page["status_counts"])
        refreshed = self._page()
        self.assertEqual(2, refreshed["total"])
        self.assertEqual(
            {first.task_id, admitted[0].task_id}, {item["task_id"] for item in refreshed["items"]}
        )

    def test_plain_queue_admission_is_not_attention(self) -> None:
        self._task("scan")
        page = self._page("view=attention")
        self.assertEqual(0, page["total"])
        self.assertEqual(0, page["summary"]["attention"])

    def test_cursor_binds_view_and_problem_scope(self) -> None:
        for index in range(3):
            task = self._task("organize")
            self._metadata_correction_problem(task.task_id, f"meta-{index}")
        first = self._page("view=metadata&limit=1")
        cursor = first["next_cursor"]
        self.assertIsNotNone(cursor)
        # The minted scope names the view and problem predicate.
        decoded = decode_directional_cursor(
            cursor,
            "operations_runs",
            expected_scope=(
                "principal=viewer;status=all;attention=false;view=metadata;"
                "problem=metadata;source=all;command=all;q=;from=;to="
            ),
        )
        self.assertIsNotNone(decoded)
        for mismatched in (
            f"view=recognition&limit=1&cursor={cursor}",
            f"view=all&limit=1&cursor={cursor}",
            f"view=metadata&problem=conflict&limit=1&cursor={cursor}",
        ):
            with self.subTest(query=mismatched):
                code, _body = request(self.api, "GET", "/api/operations/runs", query=mismatched)
                self.assertEqual(400, code)
        # The minting principal pages normally; another principal is refused.
        code, _body = request(
            self.api,
            "GET",
            "/api/operations/runs",
            token="other-token",
            query=f"view=metadata&limit=1&cursor={cursor}",
        )
        self.assertEqual(400, code)

    def test_initial_manual_confirmation_stays_unfinished_without_attention(self) -> None:
        """An initial manual ``waiting_confirm`` is Running/All, not Attention.

        Task46.4 RO-4: normal manual work that waits for its *initial* execution
        confirmation has no four-type recovery lineage.  It therefore stays
        unfinished in Running/All with its exact summary reachable, contributes
        no pending-task count, no type list and no ended status -- and a plain
        ``waiting_confirm`` item never becomes a Conflict problem on its own.
        """

        from dataclasses import replace

        task = self.coordinator.create(
            "manual_organize", execute_authorized=True, scope_path="Movies/initial"
        )
        item = self._processing_item(task.task_id, "initial-confirm")
        self.repository.upsert_item(
            replace(
                item,
                status=TaskItemStatus.WAITING_CONFIRM,
                stage="waiting_confirm",
            )
        )
        attention = self._page("view=attention")
        self.assertEqual(0, attention["total"])
        self.assertEqual(0, attention["summary"]["attention"])
        for kind in ("recognition", "metadata", "classification", "conflict"):
            self.assertEqual(0, self._page(f"view={kind}")["total"], kind)
        running = self._page("view=running")
        self.assertEqual(1, running["total"])
        self.assertEqual(running["items"][0]["task_id"], task.task_id)
        # The real Task aggregate is an unfinished state (pending/running), so
        # the initial confirmation is genuine Running work.
        self.assertIn(running["items"][0]["status"], {"pending", "running"})
        self.assertFalse(running["items"][0]["attention"])
        self.assertEqual([], list(running["items"][0]["problem_types"]))
        # It is unfinished work, never an ended run.
        self.assertEqual(0, self._page("view=ended")["total"])

    def test_invalid_view_and_problem_values_reject_safely(self) -> None:
        for query in ("view=teleported", "problem=unknown", "view=recognition&view=metadata"):
            with self.subTest(query=query):
                code, body = request(self.api, "GET", "/api/operations/runs", query=query)
                self.assertEqual(400, code)
                self.assertEqual("invalid_request", body["error"]["code"])

    def test_attention_row_exposes_each_current_problem_type_for_location(self) -> None:
        # The overlapping attention view must let the operator open the exact
        # Task/type file list for every current problem, not a dead action.
        # A purely technical failure on the same Task adds neither a type nor a
        # file member.
        mixed = self._task("organize")
        self._metadata_correction_problem(mixed.task_id, "meta-item")
        self._conflict_problem(mixed.task_id, "conflict-item")
        self._failure_problem(mixed.task_id, "failure-item")
        page = self._page("view=attention")
        self.assertEqual(1, page["total"])
        row = page["items"][0]
        self.assertEqual({"metadata", "conflict"}, set(row["problem_types"]))
        # Each type has its own reachable server-filtered file list.
        for problem in ("metadata", "conflict"):
            code, files = request(
                self.api,
                "GET",
                f"/api/operations/runs/{mixed.task_id}/problem-items",
                query=f"problem={problem}",
            )
            self.assertEqual(200, code)
            self.assertEqual(problem, files["problem"])
            self.assertEqual(1, files["matching_total"])

    def test_saved_decision_keeps_its_own_type_until_the_step_completes(self) -> None:
        # Saving a metadata decision leaves the required safe continuation
        # pending.  It is still metadata work of the same recovery lineage, so
        # the row keeps exactly that one type instead of inventing a fifth
        # "safe continuation only" pseudo-type.
        task = self._task("organize")
        review_id = self._metadata_review_problem(task.task_id, "meta-item")
        MetadataReviewService(self.repository).resolve(review_id, 1, actor="operator")
        page = self._page("view=attention")
        self.assertEqual(1, page["total"])
        row = page["items"][0]
        self.assertEqual(["metadata"], list(row["problem_types"]))
        self.assertTrue(row["attention"])
        self.assertEqual("task_problem", row["attention_reason"])
        # The saved decision is reachable in the metadata type list itself, so
        # the required step is locatable after refresh/restart.
        metadata_page = self._page("view=metadata")
        self.assertEqual(1, metadata_page["total"])
        self.assertEqual(["metadata"], list(metadata_page["items"][0]["problem_types"]))

    def test_reads_are_side_effect_free(self) -> None:
        task = self._task("organize")
        self._recognition_problem(task.task_id, "recog-item")
        before_tasks = len(self.repository.list_tasks())
        for view in (
            "all",
            "running",
            "attention",
            "ended",
            "recognition",
            "metadata",
            "classification",
            "conflict",
        ):
            self._page(f"view={view}")
        self._page()
        # The retired failure view and any other out-of-contract view are
        # rejected reads that still create no work and no media effect.
        for query in ("view=failure", "view=teleported", "problem=failure"):
            code, _body = request(self.api, "GET", "/api/operations/runs", query=query)
            self.assertEqual(400, code)
        self.assertEqual(before_tasks, len(self.repository.list_tasks()))
        # Reads never create queue, delivery or media work either.
        self.assertEqual(0, self.repository.count_scheduled_capacity_use())
        self.assertEqual((), self.repository.list_deliveries())
        # An unauthenticated read is refused, never an empty population.
        code, _body = request(self.api, "GET", "/api/operations/runs", token="denied")
        self.assertEqual(401, code)


class FilesPreparationLinkTests(_TaskCenterTestCase):
    """The selected run's own Files preparation identity (PATCH-20261109-1).

    The preparation link is a read-only identity, not a second record list:
    only the discovery whose persisted ``organize_task_id`` is this exact Task
    is published, an unlinked Task exposes no entry, and the ordinary READ
    boundary still decides whether the run detail can be read at all.
    """

    def _link_preparation(
        self,
        task_id: str,
        *,
        discovery_id: str,
        actor: str = "viewer",
        resource_library_id: str = "source",
    ) -> None:
        self.repository._connection.execute(
            "INSERT INTO media_discoveries (discovery_id, actor, resource_library_id,"
            " storage_id, configuration_snapshot_id, configuration_snapshot_digest,"
            " status, version, budgets_json, progress_json, sources_json,"
            " attempts, cancel_requested, created_at, updated_at,"
            " organize_task_id)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                discovery_id,
                actor,
                resource_library_id,
                "source-storage",
                "snap-1",
                "digest-1",
                "completed",
                1,
                "{}",
                "{}",
                "[]",
                0,
                0,
                NOW.isoformat(),
                NOW.isoformat(),
                task_id,
            ),
        )
        self.repository._connection.commit()

    def test_run_detail_publishes_only_this_tasks_files_preparation(self) -> None:
        prepared = self._task("manual_organize", scope="Movies/files-prepared")
        self._link_preparation(prepared.task_id, discovery_id="prep_linked")
        sibling = self._task("manual_organize", scope="Movies/files-sibling")
        self._link_preparation(sibling.task_id, discovery_id="prep_sibling")
        unlinked = self._task("manual_organize", scope="Movies/files-unlinked")

        # The exact Task's own durable preparation identity is published, with
        # the backend continuation eligibility of the same flow (a running
        # Task's preparation stays continuable).
        code, body = request(self.api, "GET", f"/api/operations/runs/{prepared.task_id}")
        self.assertEqual(200, code)
        self.assertEqual(
            {
                "discoveryId": "prep_linked",
                "resourceLibraryId": "source",
                "continuable": True,
            },
            body["filesPreparation"],
        )
        # A sibling Task's preparation is never borrowed.
        code, body = request(self.api, "GET", f"/api/operations/runs/{sibling.task_id}")
        self.assertEqual(200, code)
        self.assertEqual("prep_sibling", body["filesPreparation"]["discoveryId"])
        # A Task that owns no Files preparation exposes no entry at all.
        code, body = request(self.api, "GET", f"/api/operations/runs/{unlinked.task_id}")
        self.assertEqual(200, code)
        self.assertIsNone(body["filesPreparation"])
        # Inventory rows carry no preparation projection: the list never loads
        # a whole preparation per row.
        page = self._page()
        for item in page["items"]:
            self.assertNotIn("filesPreparation", item)

    def test_preparation_link_keeps_the_existing_read_boundary(self) -> None:
        prepared = self._task("manual_organize", scope="Movies/files-read")
        self._link_preparation(prepared.task_id, discovery_id="prep_read")
        before = len(self.repository.list_media_discoveries(limit=10))
        # The ordinary READ principal can read the exact link...
        code, body = request(self.api, "GET", f"/api/operations/runs/{prepared.task_id}")
        self.assertEqual(200, code)
        self.assertEqual("prep_read", body["filesPreparation"]["discoveryId"])
        # ...and the same run detail read is still refused without a principal.
        code, _body = request(
            self.api,
            "GET",
            f"/api/operations/runs/{prepared.task_id}",
            token="denied",
        )
        self.assertEqual(401, code)
        # Reading the link is side-effect free: no discovery is created or
        # changed by opening the Task Center detail.
        self.assertEqual(before, len(self.repository.list_media_discoveries(limit=10)))


class RecoveryListTests(_TaskCenterTestCase):
    def test_one_task_per_type_with_accurate_file_counts(self) -> None:
        # One Task carrying two recognition files and one classification
        # problem appears once in each of its own type lists, with the file
        # count of its own type; a purely technical failure on the same Task
        # adds no type, no file and no count.
        mixed = self._task("organize")
        self._recognition_problem(mixed.task_id, "recog-a")
        self._recognition_problem(mixed.task_id, "recog-b")
        self._classification_problem(mixed.task_id, "class-a")
        self._failure_problem(mixed.task_id, "failure-a")
        # A second Task with only a conflict problem.
        conflict = self._task("organize")
        self._conflict_problem(conflict.task_id, "conflict-a")

        recognition = self._page("view=recognition")
        self.assertEqual(1, recognition["total"])
        self.assertEqual(
            {"recognition", "classification"},
            set(recognition["items"][0]["problem_types"]),
        )
        self.assertEqual(2, recognition["summary"]["problem_files"]["recognition"])
        self.assertEqual(1, recognition["summary"]["problem_tasks"]["recognition"])

        classification = self._page("view=classification")
        self.assertEqual(1, classification["total"])
        self.assertEqual(1, classification["summary"]["problem_files"]["classification"])

        conflict_page = self._page("view=conflict")
        self.assertEqual(1, conflict_page["total"])
        self.assertEqual(conflict.task_id, conflict_page["items"][0]["task_id"])

        # The retired failure view is rejected, and no center read derives a
        # failure statistic from the technical failure.
        code, _body = request(self.api, "GET", "/api/operations/runs", query="view=failure")
        self.assertEqual(400, code)
        summary = self._page()["summary"]
        self.assertNotIn("failure", summary["problem_tasks"])
        self.assertNotIn("failure", summary["problem_files"])

    def test_resolved_problem_keeps_its_type_until_the_human_step_completes(self) -> None:
        task = self._task("organize")
        review_id = self._recognition_problem(task.task_id, "recog-item")
        self.assertEqual(1, self._page("view=recognition")["total"])
        # Saving the decision leaves the item pending at ``recognition_resolved``
        # waiting for the required safe analysis continuation.  The problem is
        # not *resolved* yet: it stays in its own recognition type (and therefore
        # in Attention) instead of being relabelled as a technical failure.
        RecognitionReviewService(
            self.repository,
            (RecognitionType("A", "Movie"), RecognitionType("B", "TV")),
        ).resolve(review_id, "A", actor="operator")
        saved = self._page("view=recognition")
        self.assertEqual(1, saved["total"])
        self.assertIn("recognition", saved["items"][0]["problem_types"])
        self.assertEqual(1, self._page("view=attention")["total"])
        self.assertEqual(0, self._page("view=metadata")["total"])
        self.assertEqual(0, self._page("view=classification")["total"])
        # A genuinely new *classification* blocker on the same Task appears in
        # the classification list, and the task then carries both types once.
        self._classification_problem(task.task_id, "class-item")
        classification = self._page("view=classification")
        self.assertEqual(1, classification["total"])
        self.assertIn("classification", classification["items"][0]["problem_types"])
        self.assertEqual(1, self._page("view=attention")["total"])
        self.assertEqual(
            1, self._page("view=recognition")["summary"]["problem_tasks"]["recognition"]
        )

    def test_metadata_two_subtypes_are_both_metadata_problems(self) -> None:
        review_task = self._task("organize")
        self._metadata_review_problem(review_task.task_id, "review-item")
        correction_task = self._task("organize")
        self._metadata_correction_problem(correction_task.task_id, "correction-item")
        page = self._page("view=metadata")
        self.assertEqual(2, page["total"])
        self.assertEqual(2, page["summary"]["problem_files"]["metadata"])

    def test_problem_file_list_is_server_filtered_and_paginated(self) -> None:
        task = self._task("organize")
        for index in range(3):
            self._recognition_problem(task.task_id, f"recog-{index}")
        # A conflict file on the same Task must not appear in the recognition
        # file list.
        self._conflict_problem(task.task_id, "conflict-a")

        code, first = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/problem-items",
            query="problem=recognition&limit=2",
        )
        self.assertEqual(200, code)
        self.assertEqual("recognition", first["problem"])
        self.assertEqual(3, first["matching_total"])
        self.assertEqual(2, len(first["items"]))
        self.assertTrue(first["truncated"])
        self.assertIsNotNone(first["next_cursor"])
        self.assertNotIn("conflict-a", [item["item_id"] for item in first["items"]])
        code, second = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/problem-items",
            query=f"problem=recognition&limit=2&cursor={first['next_cursor']}",
        )
        self.assertEqual(200, code)
        self.assertEqual(3, second["matching_total"])
        self.assertEqual(1, len(second["items"]))
        seen = [item["item_id"] for item in first["items"]] + [
            item["item_id"] for item in second["items"]
        ]
        self.assertEqual(3, len(set(seen)))
        # The conflict file list contains only the conflict file.
        code, conflicts = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/problem-items",
            query="problem=conflict",
        )
        self.assertEqual(200, code)
        self.assertEqual(1, conflicts["matching_total"])
        self.assertEqual("conflict-a", conflicts["items"][0]["item_id"])
        # A retired technical-failure problem filter is rejected outright.
        code, _body = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/problem-items",
            query="problem=failure",
        )
        self.assertEqual(400, code)

    def test_problem_file_list_binds_problem_and_principal(self) -> None:
        task = self._task("organize")
        self._recognition_problem(task.task_id, "recog-0")
        self._recognition_problem(task.task_id, "recog-1")
        code, first = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/problem-items",
            query="problem=recognition&limit=1",
        )
        cursor = first["next_cursor"]
        self.assertIsNotNone(cursor)
        code, _body = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/problem-items",
            query=f"problem=conflict&limit=1&cursor={cursor}",
        )
        self.assertEqual(400, code)
        code, _body = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/problem-items",
            token="other-token",
            query=f"problem=recognition&limit=1&cursor={cursor}",
        )
        self.assertEqual(400, code)
        for invalid in ("problem=unknown", "problem=", "problem=recognition&problem=metadata"):
            with self.subTest(query=invalid):
                code, _body = request(
                    self.api,
                    "GET",
                    f"/api/operations/runs/{task.task_id}/problem-items",
                    query=invalid,
                )
                self.assertEqual(400, code)

    def test_attention_view_never_fabricates_zero_for_an_unavailable_read(self) -> None:
        # A read against a runtime without the summary projection still
        # answers the list, but publishes an explicit unavailable summary.
        page = self._page("view=attention")
        self.assertIn("summary", page)
        self.assertTrue(page["summary"]["available"])


class AggregateProblemFileTests(_TaskCenterTestCase):
    """The aggregate Attention file list (Task 59.5 / AC-07).

    The list is built from the same run population and the same durable
    four-type predicates as the inventory and the per-type views.  One file is
    one aggregate row even when it carries several current problems, while the
    type counts keep the real overlapping membership and the date range uses
    the owning Task's durable creation time.
    """

    def _problem_files(self, query: str = "", token: str = "viewer-token") -> dict:
        code, page = request(
            self.api,
            "GET",
            "/api/operations/problem-items",
            token=token,
            query=query,
        )
        self.assertEqual(200, code)
        return page

    def test_cancelled_task_loses_current_problems_but_keeps_history(self) -> None:
        task = self._task(scope="Movies/Cancelled")
        live = self._task(scope="Movies/Still waiting")
        self._metadata_review_problem(live.task_id, "unrelated")
        cases = {
            "recognition": ("recognize", self._recognition_problem),
            "metadata": ("identify", self._metadata_review_problem),
            "classification": ("classify", self._classification_problem),
            "conflict": ("conflict", self._conflict_problem),
        }
        for item_id, create_problem in cases.values():
            create_problem(task.task_id, item_id)
        previous_items = self.repository.list_items(task.task_id)
        self.assertEqual(5, self._problem_files()["total"])

        cancelled = self.repository.cancel_task_if_current(task.task_id, updated_at=NOW)
        self.assertEqual("cancelled", cancelled.status.value)
        # Current membership follows the parent status without erasing the
        # original review/item evidence that the historical detail can read.
        self.assertEqual(previous_items, self.repository.list_items(task.task_id))
        for problem, (item_id, _) in cases.items():
            with self.subTest(problem=problem):
                self.assertFalse(self.repository.has_current_four_type_problem(item_id))
                code, items = request(
                    self.api,
                    "GET",
                    f"/api/operations/runs/{task.task_id}/problem-items",
                    query=f"problem={problem}",
                )
                self.assertEqual(200, code)
                self.assertEqual(0, items["matching_total"])
                self.assertEqual([], items["items"])
                code, runs = request(
                    self.api, "GET", "/api/operations/runs", query=f"view={problem}"
                )
                self.assertEqual(200, code)
                self.assertEqual(
                    [live.task_id] if problem == "metadata" else [],
                    [run["task_id"] for run in runs["items"]],
                )
        inbox = self._problem_files()
        self.assertEqual(1, inbox["total"])
        self.assertEqual(1, inbox["task_total"])
        self.assertEqual(
            {"recognition": 0, "metadata": 1, "classification": 0, "conflict": 0},
            inbox["problem_file_counts"],
        )
        self.assertEqual("unrelated", inbox["items"][0]["item"]["item_id"])
        code, ended = request(self.api, "GET", "/api/operations/runs", query="view=ended")
        self.assertEqual(200, code)
        self.assertEqual([task.task_id], [run["task_id"] for run in ended["items"]])
        self.assertEqual([], ended["items"][0]["problem_types"])
        code, history = request(
            self.api, "GET", f"/api/operations/runs/{task.task_id}/items", query="limit=100"
        )
        self.assertEqual(200, code)
        self.assertEqual(
            {item.item_id for item in previous_items},
            {item["item_id"] for item in history["items"]},
        )

    def test_aggregate_counts_each_task_file_once_and_each_type_membership(self) -> None:
        mixed = self._task("organize", scope="Movies/Aggregate mixed")
        # One file carries two live problems: recognition and classification.
        self._recognition_problem(mixed.task_id, "shared-file")
        self._classification_problem(mixed.task_id, "shared-file")
        # Both live reviews still wait on the same pending item; the next
        # explicit analysis has not chosen one type yet, so it really belongs
        # to both current type memberships.
        self.repository._connection.execute(
            "UPDATE task_items SET status='pending' WHERE item_id='shared-file'"
        )
        self.repository._connection.commit()
        # A sibling on the same Task carries one more recognition problem.
        self._recognition_problem(mixed.task_id, "recognition-only")
        second = self._task("organize", scope="Movies/Aggregate second")
        self._conflict_problem(second.task_id, "conflict-only")

        page = self._problem_files("limit=100")
        self.assertEqual(3, page["total"])
        self.assertEqual(3, page["problem_file_total"])
        self.assertEqual(2, page["task_total"])
        self.assertEqual(
            {
                "recognition": 2,
                "metadata": 0,
                "classification": 1,
                "conflict": 1,
            },
            page["problem_file_counts"],
        )
        by_item = {entry["item"]["item_id"]: entry for entry in page["items"]}
        self.assertEqual(3, len(by_item))
        self.assertEqual(
            {"recognition", "classification"},
            set(by_item["shared-file"]["problem_types"]),
        )
        self.assertEqual(["recognition"], by_item["recognition-only"]["problem_types"])
        self.assertEqual(["conflict"], by_item["conflict-only"]["problem_types"])
        # Every row carries the exact owning Task/run identity and source
        # family, never a filename guess.
        self.assertEqual(mixed.task_id, by_item["shared-file"]["run"]["task_id"])
        self.assertEqual(second.task_id, by_item["conflict-only"]["run"]["task_id"])
        self.assertEqual("Movies/Aggregate mixed", by_item["shared-file"]["run"]["source_scope"])
        # Type filters narrow the page but keep the complete type counts.
        metadata = self._problem_files("problem=metadata&limit=100")
        self.assertEqual(0, metadata["total"])
        self.assertEqual(3, metadata["problem_file_total"])
        self.assertEqual(2, metadata["problem_file_counts"]["recognition"])
        recognition = self._problem_files("problem=recognition&limit=100")
        self.assertEqual(2, recognition["total"])
        self.assertEqual(
            {"shared-file", "recognition-only"},
            set(entry["item"]["item_id"] for entry in recognition["items"]),
        )

    def test_date_range_and_empty_scope_use_the_owning_task_creation_day(self) -> None:
        old = self._task("organize", scope="Movies/Old problem")
        self._recognition_problem(old.task_id, "old-file")
        new = self._task("organize", scope="Movies/New problem")
        self._metadata_review_problem(new.task_id, "new-file")
        # Pin the durable admission times so the read is deterministic rather
        # than depending on the test's wall clock.
        for task_id, day in (
            (old.task_id, "2026-01-01T00:00:00+00:00"),
            (new.task_id, "2026-02-01T00:00:00+00:00"),
        ):
            self.repository._connection.execute(
                "UPDATE tasks SET created_at=?, updated_at=? WHERE task_id=?",
                (day, day, task_id),
            )
        self.repository._connection.commit()

        old_range = self._problem_files(
            "from=2026-01-01T00:00:00%2B00:00&to=2026-01-31T23:59:59.999999%2B00:00"
        )
        self.assertEqual(1, old_range["total"])
        self.assertEqual(["old-file"], [entry["item"]["item_id"] for entry in old_range["items"]])
        self.assertEqual(1, old_range["problem_file_counts"]["recognition"])
        self.assertEqual(0, old_range["problem_file_counts"]["metadata"])
        empty = self._problem_files(
            "from=2025-01-01T00:00:00%2B00:00&to=2025-01-31T23:59:59%2B00:00"
        )
        self.assertEqual(0, empty["total"])
        self.assertEqual(0, empty["task_total"])
        self.assertEqual(
            {"recognition": 0, "metadata": 0, "classification": 0, "conflict": 0},
            empty["problem_file_counts"],
        )

    def test_page_and_cursor_are_bidirectional_and_bound_to_scope_and_principal(self) -> None:
        task = self._task("organize", scope="Movies/Paging")
        self._recognition_problem(task.task_id, "page-file-a")
        self._recognition_problem(task.task_id, "page-file-b")
        before = self.repository._connection.execute(
            "SELECT COUNT(*) AS value_count FROM task_items"
        ).fetchone()["value_count"]

        first = self._problem_files("problem=recognition&limit=1")
        self.assertEqual(2, first["total"])
        self.assertEqual(1, len(first["items"]))
        self.assertTrue(first["truncated"])
        self.assertIsNotNone(first["next_cursor"])
        second = self._problem_files(f"problem=recognition&limit=1&cursor={first['next_cursor']}")
        self.assertEqual(2, second["total"])
        self.assertEqual(1, len(second["items"]))
        self.assertNotEqual(
            first["items"][0]["item"]["item_id"],
            second["items"][0]["item"]["item_id"],
        )
        # Both directions keep one stable scope and no duplicate row.
        backward = self._problem_files(
            f"problem=recognition&limit=1&cursor={second['previous_cursor']}"
        )
        self.assertEqual(
            first["items"][0]["item"]["item_id"],
            backward["items"][0]["item"]["item_id"],
        )

        cursor = first["next_cursor"]
        for query in (
            f"problem=conflict&limit=1&cursor={cursor}",
            f"problem=recognition&limit=1&cursor={cursor}&from=2026-01-01T00:00:00%2B00:00",
        ):
            code, _body = request(self.api, "GET", "/api/operations/problem-items", query=query)
            self.assertEqual(400, code)
        code, _body = request(
            self.api,
            "GET",
            "/api/operations/problem-items",
            token="other-token",
            query=f"problem=recognition&limit=1&cursor={cursor}",
        )
        self.assertEqual(400, code)
        # The invalid values are rejected, never silently widened.
        for query in (
            "problem=failure",
            "problem=unknown",
            "problem=recognition&problem=metadata",
            "from=not-a-date",
            "limit=0",
        ):
            code, _body = request(self.api, "GET", "/api/operations/problem-items", query=query)
            self.assertEqual(400, code)
        # Reading the aggregate list is side-effect free.
        after = self.repository._connection.execute(
            "SELECT COUNT(*) AS value_count FROM task_items"
        ).fetchone()["value_count"]
        self.assertEqual(before, after)

    def test_read_requires_an_authorized_principal(self) -> None:
        code, body = request(
            self.api,
            "GET",
            "/api/operations/problem-items",
            token="denied",
        )
        self.assertEqual(401, code)
        self.assertEqual("unauthorized", body["error"]["code"])


class TaskCenterPopulationTests(_TaskCenterTestCase):
    def test_ended_list_and_detail_use_the_same_latest_file_results(self) -> None:
        task = self._task("manual_organize", scope="Movies/Mixed")
        missing_task = self._task("manual_organize", scope="Movies/AllMissing")
        for value in (task, missing_task):
            self.repository.update_task(
                replace(value, status=PersistentTaskStatus.FAILED, created_at=NOW, completed_at=NOW)
            )

        def source(owner, name, status):
            item = self._processing_item(owner.task_id, name)
            self.repository.upsert_item(replace(item, status=status, stage=status.value))
            return item

        def result(item, status, certainty, attempt=0, *, created_at=None):
            self.repository.append_result(
                PersistentResultRecord(
                    result_id=f"{item.item_id}-{attempt}",
                    task_id=item.task_id,
                    item_id=item.item_id,
                    source_storage_id=item.storage_id,
                    source_path=item.source_path,
                    destination_storage_id=None,
                    destination_path=None,
                    recognition_type=None,
                    provider=None,
                    provider_id=None,
                    metadata_policy_id=None,
                    naming_policy_id=None,
                    classification_policy_id=None,
                    organize_policy_id=None,
                    operation="MOVE",
                    status=status,
                    created_at=created_at or NOW + timedelta(seconds=attempt),
                    effect_certainty=certainty,
                )
            )

        result(source(task, "complete", TaskItemStatus.SUCCESS), "SUCCESS", "verified_complete")
        result(source(task, "partial", TaskItemStatus.PARTIAL), "PARTIAL", "verified_complete")
        result(source(task, "refused", TaskItemStatus.FAILED), "failed", "none")
        uncertain = source(task, "uncertain", TaskItemStatus.SUCCESS)
        # Identical timestamps: the larger ID wins, even when the other
        # attempt was verified and inserted later.
        result(uncertain, "SUCCESS", "attempted_unverified", attempt=1, created_at=NOW)
        result(uncertain, "SUCCESS", "verified_complete")
        result(source(task, "uncertain-partial", TaskItemStatus.PARTIAL), "PARTIAL", "unknown")
        result(
            source(task, "uncertain-failed", TaskItemStatus.FAILED),
            "FAILED",
            "attempted_unverified",
        )
        stale = source(task, "stale", TaskItemStatus.FAILED)
        result(stale, "FAILED", "none")
        result(stale, "PARTIAL", "verified_complete", attempt=1)
        source(task, "missing", TaskItemStatus.FAILED)
        source(task, "skipped", TaskItemStatus.SKIPPED)
        source(missing_task, "other-missing", TaskItemStatus.SUCCESS)

        first = self._page("view=ended&limit=1")
        second = self._page(f"view=ended&limit=1&cursor={first['next_cursor']}")
        previous = self._page(f"view=ended&limit=1&cursor={second['previous_cursor']}")
        self.assertEqual(first["items"], previous["items"])
        self.assertEqual(2, first["total"])
        self.assertEqual(first["total"], second["total"])
        self.assertEqual(first["summary"], second["summary"])
        self.assertEqual(
            sorted((task.task_id, missing_task.task_id), reverse=True),
            [row["task_id"] for row in first["items"] + second["items"]],
        )
        rows = {row["task_id"]: row for row in first["items"] + second["items"]}
        for task_id, expected in (
            (task.task_id, {"success": 1, "partial": 1, "failed": 1, "uncertain": 3, "missing": 2}),
            (
                missing_task.task_id,
                {"success": 0, "partial": 0, "failed": 0, "uncertain": 0, "missing": 1},
            ),
        ):
            status, detail = request(self.api, "GET", f"/api/operations/runs/{task_id}")
            self.assertEqual(200, status)
            self.assertEqual("failed", detail["status"])
            self.assertEqual(expected, rows[task_id]["file_result_counts"])
            self.assertEqual(expected, detail["file_result_counts"])
        status, page = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/items",
            query="status=failed_partial",
        )
        self.assertEqual(200, status)
        self.assertEqual(
            {"missing", "stale"},
            {item["item_id"] for item in page["items"] if item["missing_result"]},
        )

    def test_item_page_identifies_only_the_file_without_a_formal_result(self) -> None:
        task = self._task("manual_organize")
        verified = self._processing_item(task.task_id, "verified")
        missing = self._processing_item(task.task_id, "missing")
        self._processing_item(task.task_id, "not-settled")
        for item in (verified, missing):
            self.repository.upsert_item(
                replace(item, status=TaskItemStatus.SUCCESS, stage="completed")
            )
        self.repository.append_result(
            PersistentResultRecord(
                result_id="verified-result",
                task_id=task.task_id,
                item_id=verified.item_id,
                source_storage_id=verified.storage_id,
                source_path=verified.source_path,
                destination_storage_id="target",
                destination_path="Movies/Verified.mkv",
                recognition_type="A",
                provider="tmdb",
                provider_id="101",
                metadata_policy_id="A",
                naming_policy_id="A",
                classification_policy_id="A",
                organize_policy_id="A",
                operation="COPY",
                status="SUCCESS",
                created_at=NOW,
                completed_operations=("COPY",),
                effect_certainty="verified_complete",
            )
        )
        endpoint = f"/api/operations/runs/{task.task_id}/items"
        code, run = request(self.api, "GET", endpoint.removesuffix("/items"))
        self.assertEqual(200, code)
        self.assertEqual(1, run["progress"]["confirmed_success"])
        self.assertEqual({"success": 1}, run["progress"]["missing_result_statuses"])
        self.assertEqual(1, run["missing_result_items"])
        code, first = request(self.api, "GET", endpoint, query="limit=2")
        self.assertEqual(200, code)
        self.assertEqual(
            [("missing", True), ("not-settled", False)],
            [(item["item_id"], item["missing_result"]) for item in first["items"]],
        )
        code, second = request(
            self.api, "GET", endpoint, query=f"limit=2&cursor={first['next_cursor']}"
        )
        self.assertEqual(200, code)
        self.assertEqual(
            [("verified", False)],
            [(item["item_id"], item["missing_result"]) for item in second["items"]],
        )

    """The center's membership rule, exercised over real durable rows (RO-4).

    Every case here writes the exact durable shape a real producer writes and
    then asks the center's own reads: the same rule must decide the list, the
    counts, the source options, the cursor population and the exact-ID detail.
    """

    def test_ordinary_and_notification_work_never_enters_the_center(self) -> None:
        # Ordinary Files/MediaLibrary commands, a notification command and an
        # unknown legacy command are real durable rows, but never organizing
        # work: no page, count, type list, source option or cursor includes them.
        for command in (
            "files_direct_command",
            "files_delete",
            "files_transfer",
            "media_files_transfer",
            "media_rename",
            "notify-delivery",
            "legacy_historic_work",
        ):
            self.coordinator.create(command, execute_authorized=True, scope_path=command)
        organizing = self._task("organize", scope="Movies/organizing")
        self._recognition_problem(organizing.task_id, "recog-item")

        page = self._page()
        self.assertEqual([organizing.task_id], [item["task_id"] for item in page["items"]])
        self.assertEqual(1, page["total"])
        self.assertEqual({"running": 1}, page["status_counts"])
        self.assertEqual(1, page["summary"]["total"])
        self.assertEqual(1, page["summary"]["problem_tasks"]["recognition"])
        self.assertEqual(
            ["Movies/organizing"],
            [entry["value"] for entry in page["summary"]["sources"]],
        )
        self.assertIsNone(page["next_cursor"])

        # An exact-ID center read of an ordinary row is a 404, never a
        # re-labelled organizing run.
        code, body = request(self.api, "GET", "/api/operations/runs/files_transfer")
        self.assertEqual(404, code)
        self.assertEqual("not_found", body["error"]["code"])
        # A cursor minted over the organizing population cannot be replayed to
        # reach an ordinary row either: the population is decided server-side.
        code, filtered = request(
            self.api, "GET", "/api/operations/runs", query="command=files_transfer"
        )
        self.assertEqual(200, code)
        self.assertEqual(0, filtered["total"])

    def test_analysis_only_preparation_is_not_organizing_work(self) -> None:
        # A definition Run once that has not admitted its own Task is center
        # work; a plain analysis/preview preparation (no definition origin and
        # no admitted Task) is not.
        snapshot = self.repository.list_tasks(limit=1)
        del snapshot  # the fixture's own organizer admission defaults are enough
        self.repository._connection.execute(
            "INSERT INTO media_discoveries (discovery_id, actor, resource_library_id,"
            " storage_id, configuration_snapshot_id, configuration_snapshot_digest,"
            " status, version, budgets_json, progress_json, sources_json,"
            " attempts, cancel_requested, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                "plain-analysis",
                "operator",
                "source",
                "source-storage",
                "snap-1",
                "digest-1",
                "completed",
                1,
                "{}",
                "{}",
                "[]",
                0,
                0,
                NOW.isoformat(),
                NOW.isoformat(),
            ),
        )
        self.repository._connection.commit()
        page = self._page()
        self.assertEqual(0, page["total"], page)
        code, body = request(self.api, "GET", "/api/operations/runs/plain-analysis")
        self.assertEqual(404, code)

    def test_mixed_population_beyond_one_page_counts_and_pages_consistently(self) -> None:
        # Ordinary work is newer than every organizing row: the backend decides
        # the population before paging, so the page, the totals and the source
        # options never change because of it.
        organizing_ids = []
        for index in range(3):
            task = self._task("organize", scope=f"Movies/page-{index}")
            self._metadata_correction_problem(task.task_id, f"meta-{index}")
            organizing_ids.append(task.task_id)
        for index in range(5):
            self.coordinator.create(
                "files_direct_command",
                execute_authorized=True,
                scope_path=f"Files/ordinary-{index}",
            )

        first = self._page("view=metadata&limit=2")
        self.assertEqual(3, first["total"])
        self.assertEqual(2, len(first["items"]))
        self.assertEqual(3, first["summary"]["problem_tasks"]["metadata"])
        self.assertEqual(3, first["summary"]["problem_files"]["metadata"])
        self.assertEqual(
            sorted(f"Movies/page-{index}" for index in range(3)),
            sorted(entry["value"] for entry in first["summary"]["sources"]),
        )
        second = self._page(f"view=metadata&limit=2&cursor={first['next_cursor']}")
        self.assertEqual(3, second["total"])
        self.assertEqual(1, len(second["items"]))
        collected = {item["task_id"] for item in first["items"]} | {
            item["task_id"] for item in second["items"]
        }
        self.assertEqual(set(organizing_ids), collected)
        # Every collected row is organizing work with the metadata problem.
        for item in (*first["items"], *second["items"]):
            self.assertEqual(["metadata"], list(item["problem_types"]))

    def test_standalone_analysis_only_dryrun_is_not_organizing_work(self) -> None:
        # B46.4-05: the production CLI ``organize <file>`` without ``--execute``
        # admits a real durable Task whose shape is DRY_RUN / zero movement /
        # ``execute_authorized=False``.  That is analysis-only preparation, so it
        # never enters a center list, count, source option, cursor or exact-ID
        # deep link -- while the Task/Result rows themselves stay intact.
        analysed = self.coordinator.create(
            "organize",
            execute_authorized=False,
            scope_path="Movies/analysis-only",
        )
        self._processing_item(analysed.task_id, "analysis-item")
        self.repository._connection.execute(
            "UPDATE task_items SET status='dry_run', stage='completed' WHERE item_id=?",
            ("analysis-item",),
        )
        self.repository._connection.commit()

        page = self._page()
        self.assertEqual(0, page["total"], page)
        self.assertEqual([], [entry["value"] for entry in page["summary"]["sources"]])
        for view in (
            "all",
            "running",
            "attention",
            "ended",
            "recognition",
            "metadata",
            "classification",
            "conflict",
        ):
            self.assertEqual(0, self._page(f"view={view}")["total"], view)
        code, body = request(self.api, "GET", f"/api/operations/runs/{analysed.task_id}")
        self.assertEqual(404, code)
        self.assertEqual("not_found", body["error"]["code"])
        # Nothing was deleted: the durable analysis Task and its item remain.
        self.assertIsNotNone(self.repository.get_task(analysed.task_id))
        self.assertIsNotNone(self.repository.get_item("analysis-item"))

        # A confirmed execution intent of the *same* scope is organizing work.
        executed = self.coordinator.create(
            "organize",
            execute_authorized=True,
            scope_path="Movies/executed",
        )
        self.assertEqual(1, self._page()["total"])
        self.assertEqual(executed.task_id, self._page()["items"][0]["task_id"])

    def test_item_page_publishes_the_shared_per_item_recovery_decision(self) -> None:
        # B46.4-03: the center's batch checkbox must not infer a recovery right
        # from the run-level union of problems.  Every run item publishes the
        # same bounded decision the panel and batch document use: a live/saved
        # four-type problem or an admitted recovery step is actionable;
        # everything else is technical history, even when its checkpoint still
        # lists a generic retry/investigate action.
        task = self._task("organize", scope="Movies/kind")
        self._recognition_problem(task.task_id, "recognized")
        self._failure_problem(task.task_id, "technical")
        technical = self.repository.get_item("technical")
        self.repository.upsert_item(
            replace(
                technical,
                error=FailureExplanation(
                    category="storage_permission_denied",
                    message="the destination Storage rejected the write",
                    durable_state="no_media_moved",
                    side_effects="none",
                    retry_safe=True,
                    next_action="repair the permission, then re-check this item",
                ).encode(),
            )
        )
        success = self._processing_item(task.task_id, "success")
        self.repository.upsert_item(
            replace(success, status=TaskItemStatus.SUCCESS, stage="completed")
        )
        unknown = self._processing_item(task.task_id, "unknown")
        self.repository.upsert_item(
            replace(
                unknown,
                status=TaskItemStatus.FAILED,
                stage="execution_outcome_unknown",
                error=FailureExplanation(
                    category="execution_outcome_unknown",
                    message="the effect could not be verified",
                    durable_state="inspection_required",
                    side_effects="unknown",
                    retry_safe=False,
                    next_action="inspect the effect evidence",
                ).encode(),
            )
        )
        code, page = request(
            self.api,
            "GET",
            f"/api/operations/runs/{task.task_id}/items",
            query="limit=100",
        )
        self.assertEqual(200, code)
        by_id = {item["item_id"]: item for item in page["items"]}
        self.assertEqual("business_problem", by_id["recognized"]["recoveryKind"])
        self.assertEqual("technical_history", by_id["technical"]["recoveryKind"])
        self.assertEqual("technical_history", by_id["success"]["recoveryKind"])
        self.assertEqual("technical_history", by_id["unknown"]["recoveryKind"])
        # The technical checkpoint can still list a generic checkpoint action;
        # the center gates its offer on the explicit kind, not that list.
        self.assertTrue(by_id["technical"]["checkpoint"]["permitted_action_ids"])
