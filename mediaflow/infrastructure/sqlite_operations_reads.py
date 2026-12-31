"""Task Center and Automation read projections over runtime SQLite."""

from __future__ import annotations

import json
import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from mediaflow.domain.library import LibraryKind
from mediaflow.domain.media_evidence import (
    PipelineEvidence,
)
from mediaflow.domain.operations_run import (
    DISCOVERY_COMMAND_LABEL,
    RECOVERY_PROBLEM_TYPES,
    RUN_RECORD_KINDS,
    OperationsProblemFile,
    OperationsProblemFileWindow,
    OperationsRunItemWindow,
    OperationsRunOverview,
    OperationsRunProgress,
    OperationsRunRecord,
    OperationsRunRecordWindow,
    OperationsRunStatus,
    OperationsRunTrigger,
    disposition_partition,
    known_command_label,
    statuses_for_disposition,
)
from mediaflow.domain.task_persistence import (
    TECHNICAL_STOP_STAGE,
    PersistentResultRecord,
    PersistentTaskItem,
    TaskItemStatus,
)
from mediaflow.infrastructure.sqlite_run_queries import (
    LATEST_RESULT_SUCCEEDED_SQL,
    ORIGINAL_AUTOMATION_ADMISSION_WHERE,
    files_plan_for_item_sql,
    native_current_decision_kind_sql,
    problem_item_predicate,
    ranked_run_results_sql,
    run_query_clauses,
    run_query_sql,
    run_result_evidence_sql,
    summary_step_owed_sql,
    task_flow_unfinished_sql,
    verified_recovery_follow_up_sql,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)


def _bounded_item_count(raw: object) -> int:
    """A persisted item count as a non-negative integer, ``0`` when unknown.

    The value is a ``COUNT(*)`` over the exact linked Task's own rows, so it
    cannot be negative; a legacy/None projection publishes ``0`` items of
    proven evidence rather than a fabricated count.
    """

    if isinstance(raw, bool) or not isinstance(raw, int):
        return 0
    return max(raw, 0)


@dataclass(frozen=True)
class AutomationRecordRow:
    run_id: str
    created_at: datetime
    definition_id: str
    definition_name: str | None
    trigger: str
    status: str
    started_at: str | None
    finished_at: str | None
    no_work: bool
    success_items: int
    total_items: int | None


@dataclass(frozen=True)
class AutomationRecordsWindow:
    page: tuple[AutomationRecordRow, ...]
    status_counts: dict[str, int]
    has_next: bool
    has_previous: bool

    @property
    def total(self) -> int:
        return sum(self.status_counts.values())


@dataclass(frozen=True)
class OperationsRunsWindow:
    """One bounded page window plus its filter-scoped totals.

    ``page`` is always ordered newest-first (descending), including a page
    reached through a previous cursor, so both directions share one ordering.
    ``total`` and ``status_counts`` are computed from the business filters
    only — the cursor narrows the page window, never the population — so the
    reported totals stay stable while an operator pages.
    ``has_next``/``has_previous`` prove an adjacent page from the same read
    basis, so the API can mint the exact neighbouring cursor.
    """

    page: tuple[OperationsRunOverview, ...]
    total: int
    status_counts: dict[str, int]
    has_next: bool
    has_previous: bool
    #: The population-scoped current-problem facet count over the same
    #: filtered population (never just the returned page).
    attention_count: int = 0
    #: Filter-scoped task/file statistics and source options from this same
    #: database read snapshot. Source options are drawn from the authorized
    #: population so operators can change the current source filter.
    summary: dict[str, object] | None = None


class SQLiteOperationsReadRepository:
    """Task Center and Automation read projections over runtime SQLite."""

    def __init__(
        self,
        connection: sqlite3.Connection,
        lock: RLock,
        *,
        item_from_row: Callable[[sqlite3.Row], PersistentTaskItem],
        result_from_row: Callable[[sqlite3.Row], PersistentResultRecord],
        evidence_from_row: Callable[[sqlite3.Row], PipelineEvidence],
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._item = item_from_row
        self._result = result_from_row
        self._evidence = evidence_from_row

    def list_operations_runs(
        self,
        *,
        limit: int | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
        status: str | None = None,
        command: str | None = None,
        search: str | None = None,
        created_after: datetime | None = None,
        created_before: datetime | None = None,
        attention: bool = False,
        view: str | None = None,
        problem_type: str | None = None,
        source: str | None = None,
        definition_id: str | None = None,
        trigger: str | None = None,
        automation_admissions: bool = False,
    ) -> tuple[OperationsRunOverview, ...]:
        """One bounded, deterministic page of the unified run population.

        Same population, filters and order as
        :meth:`operations_runs_page`: use that method when the page plus its
        filtered total and status partitions must come from one consistent
        read basis.
        """

        page, _total, _counts = self.operations_runs_page(
            limit=limit,
            after=after,
            before=before,
            status=status,
            command=command,
            search=search,
            created_after=created_after,
            created_before=created_before,
            attention=attention,
            view=view,
            problem_type=problem_type,
            source=source,
            definition_id=definition_id,
            trigger=trigger,
            automation_admissions=automation_admissions,
        )
        return page

    def operations_runs_window(
        self,
        *,
        limit: int = 50,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
        status: str | None = None,
        command: str | None = None,
        search: str | None = None,
        created_after: datetime | None = None,
        created_before: datetime | None = None,
        attention: bool = False,
        view: str | None = None,
        problem_type: str | None = None,
        source: str | None = None,
        definition_id: str | None = None,
        trigger: str | None = None,
        automation_admissions: bool = False,
    ) -> OperationsRunsWindow:
        """One page window plus filter-scoped totals from one read snapshot.

        The page, the filtered total, every status partition and the
        overlapping attention facet are read inside a single SQLite read
        transaction, so a concurrent admission, Job→Task linkage or state
        change committed by *any* connection cannot make the page and its
        counts disagree: a writer either commits before the snapshot opens or
        after it closes.  The cursor only bounds the page window — it never
        narrows the reported population — and both directions return one
        newest-first ordering with honestly derived adjacent-page flags.
        ``limit+1`` is fetched internally, so every published legal limit
        (1..100) is supported.  No Python-side loading of the whole
        population and no per-row pin resolution.
        """

        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("operations run page limit must be between 1 and 100")
        if search is not None:
            search = search.strip()
            if not search:
                search = None
            elif len(search) > 128:
                raise ValueError("operations run search text is too long")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        reverse = before is not None
        document = run_query_sql(include_result_evidence=False)
        # The business filters shape both the page window and the reported
        # totals; the cursor clause is added to the page query only.
        filter_clauses, filter_parameters = run_query_clauses(
            status=status,
            command=command,
            search=search,
            created_after=created_after,
            created_before=created_before,
            attention=attention,
            view=view,
            problem_type=problem_type,
            source=source,
            definition_id=definition_id,
            trigger=trigger,
            automation_admissions=automation_admissions,
        )
        filter_where = f"WHERE {' AND '.join(filter_clauses)}" if filter_clauses else ""
        page_clauses = list(filter_clauses)
        page_parameters = list(filter_parameters)
        # The directional page cursor binds the same sort key the page orders
        # by: a next cursor keeps rows strictly after the boundary going
        # newest-first, and a previous cursor keeps rows strictly before it.
        # The ID tiebreak keeps equal timestamps deterministic in both
        # directions.
        if after is not None:
            timestamp = after[0].isoformat()
            page_clauses.append("(sort_at < ? OR (sort_at = ? AND anchor_id < ?))")
            page_parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            page_clauses.append("(sort_at > ? OR (sort_at = ? AND anchor_id > ?))")
            page_parameters.extend((timestamp, timestamp, before[1]))
        page_where = f"WHERE {' AND '.join(page_clauses)}" if page_clauses else ""
        order = "sort_at ASC, anchor_id ASC" if reverse else "sort_at DESC, anchor_id DESC"
        page_sql = f"SELECT * FROM ({document}) {page_where} ORDER BY {order} LIMIT ?"
        # Keep expensive file outcomes and recovery proof behind the page
        # boundary, including when SQLite has to sort the whole population.
        page_sql = (
            f"WITH page AS MATERIALIZED ({page_sql}) "
            f"{run_result_evidence_sql('SELECT * FROM page')} ORDER BY {order}"
        )
        status_sql = (
            f"SELECT derived_status, COUNT(*) AS value_count FROM ({document})"
            f" {filter_where} GROUP BY derived_status"
        )
        summary_sql = f"""SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN derived_status NOT IN (
                'completed', 'failed', 'cancelled'
            ) THEN 1 ELSE 0 END) AS running,
            SUM(derived_attention) AS attention,
            SUM(CASE WHEN derived_status IN (
                'completed', 'failed', 'cancelled'
            ) THEN 1 ELSE 0 END) AS ended,
            SUM(has_recognition_problem) AS recognition_tasks,
            SUM(has_metadata_problem) AS metadata_tasks,
            SUM(has_classification_problem) AS classification_tasks,
            SUM(has_conflict_problem) AS conflict_tasks,
            SUM(problem_recognition_files) AS recognition_files,
            SUM(problem_metadata_files) AS metadata_files,
            SUM(problem_classification_files) AS classification_files,
            SUM(problem_conflict_files) AS conflict_files
            FROM ({document}) {filter_where}"""
        sources_sql = f"""SELECT effective_scope AS value, COUNT(*) AS value_count
            FROM ({document})
            WHERE effective_scope IS NOT NULL AND effective_scope <> ''
            GROUP BY effective_scope
            ORDER BY value_count DESC, value ASC
            LIMIT 51"""
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                rows = self._connection.execute(page_sql, (*page_parameters, limit + 1)).fetchall()
                counts = {
                    str(row["derived_status"]): int(row["value_count"])
                    for row in self._connection.execute(status_sql, filter_parameters).fetchall()
                }
                summary_row = self._connection.execute(summary_sql, filter_parameters).fetchone()
                source_rows = self._connection.execute(sources_sql).fetchall()
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        source_options = [
            {"value": str(row["value"]), "label": str(row["value"])} for row in source_rows[:50]
        ]
        summary = {
            "available": True,
            "scope": "current_filters",
            "source_options_scope": "authorized_population",
            "total": int(summary_row["total"] or 0),
            "running": int(summary_row["running"] or 0),
            "attention": int(summary_row["attention"] or 0),
            "ended": int(summary_row["ended"] or 0),
            "problem_tasks": {
                problem: int(summary_row[f"{problem}_tasks"] or 0)
                for problem in RECOVERY_PROBLEM_TYPES
            },
            "problem_files": {
                problem: int(summary_row[f"{problem}_files"] or 0)
                for problem in RECOVERY_PROBLEM_TYPES
            },
            "sources": source_options,
            "sources_truncated": len(source_rows) > 50,
            "sideEffects": "none",
        }
        if reverse:
            # The window fetches the ``limit`` rows nearest the boundary
            # oldest-first; one extra row proves an older page behind them.
            has_previous = len(rows) > limit
            rows = list(reversed(rows[:limit]))
            has_next = bool(rows)
        else:
            has_next = len(rows) > limit
            rows = rows[:limit]
            has_previous = after is not None
        values = tuple(self._operations_run_overview(row) for row in rows)
        return OperationsRunsWindow(
            page=values,
            total=summary["total"],
            status_counts=counts,
            has_next=has_next,
            has_previous=has_previous,
            attention_count=summary["attention"],
            summary=summary,
        )

    def operations_runs_page(
        self,
        *,
        limit: int = 50,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
        status: str | None = None,
        command: str | None = None,
        search: str | None = None,
        created_after: datetime | None = None,
        created_before: datetime | None = None,
        attention: bool = False,
        view: str | None = None,
        problem_type: str | None = None,
        source: str | None = None,
        definition_id: str | None = None,
        trigger: str | None = None,
        automation_admissions: bool = False,
    ) -> tuple[tuple[OperationsRunOverview, ...], int, dict[str, int]]:
        """Page, filtered total and status counts from one consistent basis.

        Thin view over :meth:`operations_runs_window` for callers that only
        need the row window plus its filter-scoped totals.
        """

        window = self.operations_runs_window(
            limit=limit,
            after=after,
            before=before,
            status=status,
            command=command,
            search=search,
            created_after=created_after,
            created_before=created_before,
            attention=attention,
            view=view,
            problem_type=problem_type,
            source=source,
            definition_id=definition_id,
            trigger=trigger,
            automation_admissions=automation_admissions,
        )
        return window.page, window.total, window.status_counts

    def operations_run(self, run_id: object) -> OperationsRunOverview | None:
        """One run by its exact anchor ID from the same linked projection.

        The overview is served from a bounded exact-ID read of the shared
        population document, never from a "newest N rows" window, so a real
        historical run stays openable and deep-linkable no matter how many
        newer runs exist.  Returns ``None`` when no such run exists — the
        caller decides whether that is an honest 404.
        """

        if not isinstance(run_id, str) or not run_id.strip() or len(run_id) > 128:
            return None
        document = run_query_sql()
        with self._lock:
            row = self._connection.execute(
                f"SELECT * FROM ({document}) WHERE anchor_id = ? LIMIT 1", (run_id,)
            ).fetchone()
        return self._operations_run_overview(row) if row is not None else None

    def operations_run_summary(self) -> dict[str, object]:
        """The complete-authorized-population summary of the nine views (RO-1).

        Every number is derived from the same deduplicated run population and
        the same durable problem evidence the list queries read, inside one
        SQLite read snapshot, so the summary cards, the view counts and the
        page rows can never disagree.  Task and file totals are separate: a
        Task may appear in several overlapping recovery lists, and each list
        counts only the files of its own problem type, so the recovery counts
        are deliberately not required to sum to the total Task count.
        """

        document = run_query_sql()
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                row = self._connection.execute(
                    f"""SELECT
                        COUNT(*) AS total,
                        SUM(CASE WHEN derived_status NOT IN (
                            'completed', 'failed', 'cancelled'
                        ) THEN 1 ELSE 0 END) AS running,
                        SUM(derived_attention) AS attention,
                        SUM(CASE WHEN derived_status IN (
                            'completed', 'failed', 'cancelled'
                        ) THEN 1 ELSE 0 END) AS ended,
                        SUM(has_recognition_problem) AS recognition,
                        SUM(has_metadata_problem) AS metadata,
                        SUM(has_classification_problem) AS classification,
                        SUM(has_conflict_problem) AS conflict
                    FROM ({document})"""
                ).fetchone()
                source_rows = self._connection.execute(
                    f"""SELECT effective_scope AS value, COUNT(*) AS value_count
                    FROM ({document})
                    WHERE effective_scope IS NOT NULL AND effective_scope <> ''
                    GROUP BY effective_scope
                    ORDER BY value_count DESC, value ASC
                    LIMIT 51"""
                ).fetchall()
                files = self._run_summary_files_locked(document)
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        # The source options are distinct durable historical scopes from the
        # complete authorized population, bounded to 50 with an honest
        # truncation flag.  They are never derived from the current page or a
        # read-time Active lookup.
        sources = [
            {"value": str(row["value"]), "label": str(row["value"])} for row in source_rows[:50]
        ]
        return {
            "available": True,
            "total": int(row["total"] or 0),
            "running": int(row["running"] or 0),
            "attention": int(row["attention"] or 0),
            "ended": int(row["ended"] or 0),
            "problem_tasks": {
                problem: int(row[problem] or 0) for problem in RECOVERY_PROBLEM_TYPES
            },
            "problem_files": files,
            "sources": sources,
            "sources_truncated": len(source_rows) > 50,
            "sideEffects": "none",
        }

    def automation_run_metrics(
        self,
        *,
        current_start: datetime,
        current_end: datetime,
        previous_start: datetime,
        previous_end: datetime,
    ) -> dict[str, object]:
        """One snapshot of the Automation Task-flow metrics (Slice48 RO-4).

        The cards cover the **whole authorized admitted-run population**, never
        the browser's current page or one definition's history, and both the
        calendar cohort counts and the previous-period comparison come from the
        same SQLite read transaction, so a concurrent admission cannot make the
        cards disagree with each other.

        The two submitted windows are the caller's *system-timezone* local
        calendar periods, resolved to absolute UTC instants before this call:
        the repository only compares the durable ``sort_at`` admission
        timestamp, never a Cron/browser timezone.  Every window is a half-open
        interval ``[start, end)`` so a run admitted exactly at a boundary is
        counted exactly once.

        Each original admitted run counts once: the population is the same
        deduplicated Task/run document the inventory reads, restricted to
        *original Automation admissions* (a Scheduler-emitted occurrence or a
        deliberate definition Run once).  An ordinary Files/CLI run, a
        standalone manual organize Task, a preparation-only discovery, a
        rejected/blocked attempt and a Task Center recovery follow-up are all
        excluded, so the cards report Automation work only.

        Slice48 RO-4 makes the rate a fact about the Task *flow*, not about its
        files.  Success is the current durable five-state Task status
        ``completed``; evaluation is ``completed + failed``.  ``cancelled`` and
        pending/running work stay outside the rate numerator and denominator
        while remaining visible in the all-ended and active counts.  File
        success, partial/failed/skipped/ignored files, unknown effects, missing
        formal Results, a healthy empty scope and a complete history exclusion
        can never change the flow contribution.  A retired aggregate value is
        unavailable evidence: it is never active work and never a fabricated
        terminal outcome or a separate partial bucket.

        ``currentNoWork`` is a separate fact, never a success condition: it
        counts a completed flow with no admitted primary source or whose whole
        source population was excluded by recorded history.  Zero successful
        files, all-failed/all-skipped work, unknown effects and absent Results
        do not prove no work.
        """

        for value in (current_start, current_end, previous_start, previous_end):
            if value.tzinfo is None:
                raise ValueError("automation metric window needs a timezone")
        if current_end < current_start or previous_end < previous_start:
            raise ValueError("automation metric window is inverted")
        document = run_query_sql()
        admission_predicate = ORIGINAL_AUTOMATION_ADMISSION_WHERE
        # The rate reads the exact current durable Task status over the
        # authorized original admissions.  ``task_status.status`` is joined by
        # the shared run document; the recovered-success read projection is
        # deliberately not consulted here.  Unknown/unreadable evidence is its
        # own bucket instead of falling into the active cohort.
        flow_status = """CASE
            WHEN linked_task_status IN (
                'pending', 'running', 'completed', 'failed', 'cancelled'
            ) THEN linked_task_status
            ELSE 'unavailable'
        END"""
        metric_population = f"""SELECT *,
                {flow_status} AS automation_flow_status
            FROM ({document}) {admission_predicate}"""
        no_work = """automation_flow_status = 'completed'
            AND (
                COALESCE(total_items, 0) = 0
                OR EXISTS (
                    SELECT 1 FROM task_items no_work_population
                    WHERE no_work_population.task_id = COALESCE(
                        linked_task_id, transfer_task_id, anchor_id
                    )
                )
            )
            AND NOT EXISTS (
                SELECT 1 FROM task_items no_work_items
                WHERE no_work_items.task_id = COALESCE(
                    linked_task_id, transfer_task_id, anchor_id
                )
                AND COALESCE(no_work_items.stage, '') <> 'history_excluded'
            )"""
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                row = self._connection.execute(
                    f"""SELECT
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            THEN 1 ELSE 0 END), 0) AS current_admitted,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            THEN 1 ELSE 0 END), 0) AS previous_admitted,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND automation_flow_status IN (
                                'completed', 'failed', 'cancelled'
                            ) THEN 1 ELSE 0 END), 0) AS current_terminal,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND automation_flow_status = 'completed'
                            THEN 1 ELSE 0 END), 0) AS current_completed,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND {no_work}
                            THEN 1 ELSE 0 END), 0) AS current_no_work,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND automation_flow_status IN ('pending', 'running')
                            THEN 1 ELSE 0 END), 0) AS current_active,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND automation_flow_status = 'unavailable'
                            THEN 1 ELSE 0 END), 0) AS current_unavailable,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND automation_flow_status = 'failed'
                            THEN 1 ELSE 0 END), 0) AS current_failed,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND automation_flow_status = 'cancelled'
                            THEN 1 ELSE 0 END), 0) AS current_cancelled,
                        COALESCE(SUM(CASE WHEN sort_at >= ? AND sort_at < ?
                            AND uncertain_success_items > 0
                            THEN 1 ELSE 0 END), 0) AS current_uncertain
                    FROM ({metric_population})""",
                    (
                        current_start.isoformat(),
                        current_end.isoformat(),
                        previous_start.isoformat(),
                        previous_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                        current_start.isoformat(),
                        current_end.isoformat(),
                    ),
                ).fetchone()
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        completed = int(row["current_completed"] or 0)
        failed = int(row["current_failed"] or 0)
        return {
            "currentAdmitted": int(row["current_admitted"] or 0),
            "previousAdmitted": int(row["previous_admitted"] or 0),
            "currentTerminal": int(row["current_terminal"] or 0),
            "currentCompleted": completed,
            "currentEvaluated": completed + failed,
            "currentNoWork": int(row["current_no_work"] or 0),
            "currentFailed": failed,
            "currentCancelled": int(row["current_cancelled"] or 0),
            "currentUncertain": int(row["current_uncertain"] or 0),
            "currentActive": int(row["current_active"] or 0),
            "currentUnavailable": int(row["current_unavailable"] or 0),
            "sideEffects": "none",
        }

    def automation_records_window(
        self,
        *,
        limit: int,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
        status: str | None = None,
        outcome: str | None = None,
        created_after: datetime | None = None,
        created_before: datetime | None = None,
        definition_id: str | None = None,
        trigger: str | None = None,
    ) -> AutomationRecordsWindow:
        """Read original Automation Tasks and the five-column evidence in one snapshot."""

        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("operations run page limit must be between 1 and 100")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        document = run_query_sql(include_result_evidence=False)
        clauses, parameters = run_query_clauses(
            status=status,
            command=None,
            search=None,
            created_after=created_after,
            created_before=created_before,
            definition_id=definition_id,
            trigger=trigger,
            automation_admissions=True,
        )
        if outcome is not None:
            # Every record in this population has its own durable Task anchor.
            # The outcome and status selectors read that same flow state.
            clauses.append("derived_status = ?")
            parameters.append(outcome)
        status_sql = f"""
            SELECT derived_status, COUNT(*) AS value_count
            FROM ({document}) WHERE {" AND ".join(clauses)}
            GROUP BY derived_status
        """
        page_parameters = list(parameters)
        reverse = before is not None
        boundary = before if reverse else after
        order = "sort_at ASC, anchor_id ASC" if reverse else "sort_at DESC, anchor_id DESC"
        if boundary is not None:
            operator = ">" if reverse else "<"
            timestamp, run_id = boundary
            clauses.append(f"(sort_at {operator} ? OR (sort_at = ? AND anchor_id {operator} ?))")
            page_parameters.extend((timestamp.isoformat(), timestamp.isoformat(), run_id))
        page_sql = f"""
            SELECT anchor_id, sort_at, origin_definition_id, origin_definition_name,
                   derived_trigger, derived_status, execution_started_at,
                   execution_finished_at, total_items
            FROM ({document}) WHERE {" AND ".join(clauses)}
            ORDER BY {order} LIMIT ?
        """
        # Only the returned page needs file proof. Select the latest result
        # first, then count proven primary success; never fall back to history.
        evidence_sql = f"""
            SELECT i.task_id, COUNT(*) AS item_count,
                   SUM({LATEST_RESULT_SUCCEEDED_SQL}) AS success_count
            FROM task_items i
            LEFT JOIN task_results r ON r.result_id = (
                SELECT latest.result_id FROM task_results latest
                WHERE latest.task_id = i.task_id AND latest.item_id = i.item_id
                ORDER BY latest.created_at DESC, latest.result_id DESC LIMIT 1
            )
            WHERE i.task_id IN ({{placeholders}})
            GROUP BY i.task_id
        """
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                rows = self._connection.execute(page_sql, (*page_parameters, limit + 1)).fetchall()
                has_extra = len(rows) > limit
                rows = rows[:limit]
                ids = tuple(row["anchor_id"] for row in rows)
                evidence = {}
                frozen = {}
                if ids:
                    placeholders = ", ".join("?" for _ in ids)
                    evidence = {
                        row["task_id"]: row
                        for row in self._connection.execute(
                            evidence_sql.format(placeholders=placeholders), ids
                        )
                    }
                    frozen = {
                        row["task_id"]: row
                        for row in self._connection.execute(
                            "SELECT task_id, item_count, started_at, finished_at "
                            f"FROM task_initial_executions WHERE task_id IN ({placeholders})",
                            ids,
                        )
                    }
                counts = {
                    str(row["derived_status"]): int(row["value_count"])
                    for row in self._connection.execute(status_sql, parameters)
                }
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")

        def record(row: sqlite3.Row) -> AutomationRecordRow:
            run_id = row["anchor_id"]
            first = frozen.get(run_id)
            items = evidence.get(run_id)
            status = row["derived_status"]
            first_item_count = (
                first["item_count"]
                if first is not None
                else (items["item_count"] if items is not None else 0)
            )
            started_at = first["started_at"] if first is not None else None
            finished_at = first["finished_at"] if first is not None else None
            return AutomationRecordRow(
                run_id=run_id,
                created_at=datetime.fromisoformat(row["sort_at"]),
                definition_id=row["origin_definition_id"],
                definition_name=row["origin_definition_name"] or None,
                trigger=row["derived_trigger"],
                status=status,
                started_at=started_at
                or (
                    datetime.fromisoformat(row["execution_started_at"]).isoformat()
                    if row["execution_started_at"]
                    else None
                ),
                finished_at=finished_at
                or (
                    datetime.fromisoformat(row["execution_finished_at"]).isoformat()
                    if row["execution_finished_at"]
                    else None
                ),
                no_work=status == "completed" and first_item_count == 0,
                success_items=items["success_count"] if items is not None else 0,
                total_items=row["total_items"],
            )

        return AutomationRecordsWindow(
            page=tuple(record(row) for row in (reversed(rows) if reverse else rows)),
            status_counts=counts,
            has_next=bool(rows) if reverse else has_extra,
            has_previous=has_extra if reverse else after is not None,
        )

    def _run_summary_files_locked(self, document: str) -> dict[str, int]:
        """Distinct affected primary files per recovery problem type.

        Every count joins through the same persisted Task identity and the
        same durable problem predicate as its list view.  A file that carries
        several problems is counted once in each of its type lists; attachment
        steps are not counted here because they are not ``task_items`` rows
        (the run detail keeps them separately).
        """

        row = self._connection.execute(
            f"""SELECT
                SUM(problem_recognition_files) AS recognition,
                SUM(problem_metadata_files) AS metadata,
                SUM(problem_classification_files) AS classification,
                SUM(problem_conflict_files) AS conflict
                FROM ({document})"""
        ).fetchone()
        return {problem: int(row[problem] or 0) for problem in RECOVERY_PROBLEM_TYPES}

    #: Upper sanity bound for a persisted admission counter: a legacy or
    #: externally written ``tasks.total_items`` beyond this is treated as
    #: untrusted evidence instead of a published denominator.
    _RUN_ADMITTED_ITEMS_MAXIMUM = 1_000_000

    # -- Selected-run detail reads (Slice 42 RO-3) --------------------------
    def resolve_operations_run_link(self, identifier: object) -> str | None:
        """Resolve one durable identifier to the run anchor that owns it.

        Accepts a run anchor Task ID and returns the exact anchor ID of that
        run.  The population is the shared Task read document — never a
        filename, label or creation-time proximity — so a supported detail link
        resolves to the same stable run identity.  ``None`` means no run owns it.
        """

        if not isinstance(identifier, str) or not identifier.strip() or len(identifier) > 128:
            return None
        document = run_query_sql()
        with self._lock:
            row = self._connection.execute(
                f"SELECT anchor_id FROM ({document}) WHERE anchor_id = ? LIMIT 1",
                (identifier,),
            ).fetchone()
        return str(row["anchor_id"]) if row is not None else None

    def is_task_center_run(self, run_id: object) -> bool:
        """Whether one durable identifier resolves to Task Center organizing work.

        The check runs against the exact same shared population the Task Center
        lists, so a center deep link can only ever open a row the center really
        contains: an ordinary Files/MediaLibrary command, a notification or an
        unrelated/legacy record is refused here instead of being published
        through a center detail surface.
        """

        if not isinstance(run_id, str) or not run_id.strip() or len(run_id) > 128:
            return False
        document = run_query_sql()
        with self._lock:
            row = self._connection.execute(
                f"SELECT 1 FROM ({document}) WHERE anchor_id = ? LIMIT 1", (run_id,)
            ).fetchone()
        return row is not None

    def operations_run_with_progress(
        self, run_id: object
    ) -> tuple[OperationsRunOverview, OperationsRunProgress] | None:
        """One run overview plus its durable progress from ONE read snapshot.

        The run row and every progress fact a detail panel presents beside it
        are read inside a single SQLite read transaction, so a concurrent
        transition committed by any other connection can never make the
        aggregate state and the disposition counts disagree.  Returns
        ``None`` when no such run exists.
        """

        if not isinstance(run_id, str) or not run_id.strip() or len(run_id) > 128:
            return None
        document = run_query_sql()
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                row = self._connection.execute(
                    f"SELECT * FROM ({document}) WHERE anchor_id = ? LIMIT 1", (run_id,)
                ).fetchone()
                overview = self._operations_run_overview(row) if row is not None else None
                progress = self._run_progress_locked(overview) if overview is not None else None
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        if overview is None or progress is None:
            return None
        return overview, progress

    def _run_status_counts_locked(self, task_id: str) -> dict[str, int]:
        rows = self._connection.execute(
            "SELECT status, COUNT(*) AS value_count FROM task_items "
            "WHERE task_id = ? GROUP BY status",
            (task_id,),
        ).fetchall()
        return {str(row["status"]): int(row["value_count"]) for row in rows}

    def _run_uncertain_success_locked(self, task_id: str) -> int:
        """Items whose status says success but whose latest Result is uncertain."""

        row = self._connection.execute(
            """
            WITH latest AS (
                SELECT item_id, effect_certainty,
                       ROW_NUMBER() OVER (
                           PARTITION BY item_id
                           ORDER BY created_at DESC, result_id DESC
                       ) AS row_number
                FROM task_results WHERE task_id = ?
            )
            SELECT COUNT(*) AS value_count
            FROM task_items i
            JOIN latest l ON l.item_id = i.item_id AND l.row_number = 1
            WHERE i.task_id = ?
              AND i.status IN ('success', 'dry_run')
              AND l.effect_certainty = 'attempted_unverified'
            """,
            (task_id, task_id),
        ).fetchone()
        return int(row["value_count"] or 0)

    def _run_progress_locked(self, overview: OperationsRunOverview) -> OperationsRunProgress:
        """Derive the durable progress accounting of one run (AC-T2).

        Every value comes from persisted rows of this one read snapshot:
        mutually exclusive disposition counts over the primary item
        population, the latest-Result effect facet, the uncertain-success
        annotation, attachment steps and scan-level errors kept separate from
        primary items, and the honest indeterminate state for a discovery
        total that is genuinely unknown.
        """

        task_id = overview.task_id
        if task_id is None:
            return OperationsRunProgress(
                available=False,
                unavailable_reason=(
                    "this run has no linked Task yet; item progress, records and results "
                    "become available once the admission acquires its Task"
                ),
            )
        task_row = self._connection.execute(
            "SELECT execute_authorized FROM tasks WHERE task_id = ?", (task_id,)
        ).fetchone()
        execute_authorized = bool(task_row["execute_authorized"]) if task_row is not None else False
        status_counts = self._run_status_counts_locked(task_id)
        dispositions, total = disposition_partition(status_counts)
        uncertain_success = self._run_uncertain_success_locked(task_id)
        attachment_row = self._connection.execute(
            "SELECT COALESCE(SUM(attachment_count), 0) AS value_count, COUNT(*) AS row_count "
            "FROM task_results WHERE task_id = ?",
            (task_id,),
        ).fetchone()
        attachment_steps = int(attachment_row["value_count"] or 0)
        results_total = int(attachment_row["row_count"] or 0)
        effect_rows = self._connection.execute(
            """
            WITH latest AS (
                SELECT effect_certainty,
                       ROW_NUMBER() OVER (
                           PARTITION BY item_id
                           ORDER BY created_at DESC, result_id DESC
                       ) AS row_number
                FROM task_results WHERE task_id = ?
            )
            SELECT effect_certainty AS certainty, COUNT(*) AS value_count
            FROM latest WHERE row_number = 1 GROUP BY effect_certainty
            """,
            (task_id,),
        ).fetchall()
        effect_counts = {
            str(row["certainty"] or "unknown"): int(row["value_count"]) for row in effect_rows
        }
        terminal = overview.status in {
            OperationsRunStatus.COMPLETED,
            OperationsRunStatus.FAILED,
            OperationsRunStatus.CANCELLED,
        }
        scan_errors: int | None = None
        scan_discovery_complete: bool | None = None
        scan_progress: dict[str, int] = {}
        known_total = overview.file_progress[1] if overview.file_progress else None
        if known_total is not None:
            # Admitted files without a materialized row are still pending.
            dispositions["pending"] += known_total - total
        if uncertain_success > dispositions.get("success", 0):
            uncertain_success = dispositions.get("success", 0)
        missing_result_statuses = {}
        if overview.missing_result_items:
            missing_result_statuses = {
                row["status"]: int(row["value_count"])
                for row in self._connection.execute(
                    f"""SELECT i.status, COUNT(*) AS value_count
                    FROM task_items i
                    WHERE i.task_id = ? AND i.status IN ('success', 'partial', 'failed')
                      AND (i.stage = '{TECHNICAL_STOP_STAGE}' OR i.item_id NOT IN (
                          SELECT item_id FROM task_results WHERE task_id = ?
                      ))
                    GROUP BY i.status""",
                    (task_id, task_id),
                )
            }
        # Both a blocked conflict and a ready plan use waiting_confirm. A
        # still-open conflict after an earlier decision is not a ready recovery
        # and must not hide the ordinary confirmation of another file.
        files_recovery_confirmation_pending = (
            not terminal
            and status_counts.get(TaskItemStatus.WAITING_CONFIRM.value, 0) > 0
            and self._connection.execute(
                f"""SELECT 1
                FROM task_items i
                WHERE i.task_id = ?
                  AND i.status = 'waiting_confirm'
                  AND (
                      {files_plan_for_item_sql("i")}
                      OR EXISTS (
                          SELECT 1 FROM manual_recovery_preparations preparation
                          WHERE preparation.source_task_id = i.task_id
                            AND preparation.source_item_id = i.item_id
                            AND preparation.status = 'prepared'
                            AND preparation.current = 1
                      )
                  )
                  AND NOT EXISTS (
                      SELECT 1 FROM conflict_confirmations conflict
                      WHERE conflict.item_id = i.item_id AND conflict.status = 'pending'
                  )
                  AND {native_current_decision_kind_sql("i")} IS NOT NULL
                LIMIT 1""",
                (task_id,),
            ).fetchone()
            is not None
        )
        return OperationsRunProgress(
            available=True,
            known_total=known_total,
            indeterminate=known_total is None,
            dispositions=dispositions,
            uncertain_success=uncertain_success,
            attachment_steps=attachment_steps,
            effect_counts=effect_counts,
            results_total=results_total,
            results_complete=True,
            scan_errors=scan_errors,
            scan_discovery_complete=scan_discovery_complete,
            scan_progress=scan_progress,
            primary_unit="task_items",
            execute_authorized=execute_authorized,
            files_recovery_confirmation_pending=files_recovery_confirmation_pending,
            missing_result_statuses=missing_result_statuses,
        )

    def operations_run_items_window(
        self,
        task_id: str,
        *,
        limit: int = 20,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
        disposition: str | None = None,
    ) -> OperationsRunItemWindow:
        """One item page plus population totals from one read snapshot (AC-T3).

        The page, the filtered total, the whole-population disposition
        partition and the uncertain-success annotation are read inside one
        SQLite read transaction, so concurrent item transitions can never
        make a filtered count disagree with the page it describes, and the
        reported totals stay page-independent while an operator pages.  The
        cursor only bounds the page window — it never narrows the reported
        population — and both directions keep one deterministic ordering.
        """

        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("run item page limit must be between 1 and 100")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        expanded = statuses_for_disposition(disposition) if disposition is not None else None
        reverse = before is not None
        filter_clauses: list[str] = []
        filter_parameters: list[object] = []
        if expanded is not None:
            filter_clauses.append(f"status IN ({', '.join('?' for _ in expanded)})")
            filter_parameters.extend(expanded)
        page_clauses = list(filter_clauses)
        page_parameters = list(filter_parameters)
        if after is not None:
            timestamp = after[0].isoformat()
            page_clauses.append("(created_at > ? OR (created_at = ? AND item_id > ?))")
            page_parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            page_clauses.append("(created_at < ? OR (created_at = ? AND item_id < ?))")
            page_parameters.extend((timestamp, timestamp, before[1]))
        page_where = f" AND {' AND '.join(page_clauses)}" if page_clauses else ""
        direction = "DESC" if reverse else "ASC"
        order = f"created_at {direction}, item_id {direction}"
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                status_counts = self._run_status_counts_locked(task_id)
                dispositions, total = disposition_partition(status_counts)
                uncertain_success = self._run_uncertain_success_locked(task_id)
                matching_total = (
                    sum(status_counts.get(status, 0) for status in expanded)
                    if expanded is not None
                    else total
                )
                rows = self._connection.execute(
                    f"""WITH latest AS ({ranked_run_results_sql("?")})
                    SELECT page.*,
                        (page.status IN ('success', 'partial', 'failed')
                         AND current_result.result_id IS NULL) AS missing_result
                    FROM (
                        SELECT * FROM task_items WHERE task_id = ?{page_where}
                        ORDER BY {order} LIMIT ?
                    ) AS page
                    LEFT JOIN latest current_result ON current_result.item_id = page.item_id
                        AND current_result.attempt_order = 1 AND current_result.status = page.status
                        AND page.stage <> '{TECHNICAL_STOP_STAGE}'
                    ORDER BY page.created_at {direction}, page.item_id {direction}""",
                    (task_id, task_id, *page_parameters, limit + 1),
                ).fetchall()
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        if reverse:
            has_previous = len(rows) > limit
            rows = list(reversed(rows[:limit]))
            has_next = bool(rows)
        else:
            has_next = len(rows) > limit
            rows = rows[:limit]
            has_previous = after is not None
        return OperationsRunItemWindow(
            page=tuple(self._item(row) for row in rows),
            total=total,
            matching_total=matching_total,
            dispositions=dispositions,
            uncertain_success=uncertain_success,
            has_next=has_next,
            has_previous=has_previous,
            missing_result_item_ids=frozenset(
                row["item_id"] for row in rows if row["missing_result"]
            ),
        )

    def operations_run_problem_items_window(
        self,
        task_id: str,
        problem_type: str,
        *,
        limit: int = 20,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> OperationsRunItemWindow:
        """One problem-type-filtered item page from one read snapshot (RO-3).

        The recovery file list must show exactly the files of its own problem
        type, server-filtered, so the browser never has to page the whole Task
        and filter locally.  The predicate is the same durable review/item
        evidence the run overview derives its problem types from: a resolved
        review no longer contributes, a new blocker of another type does.  A
        file carrying two problems appears once in each of its type lists,
        which is exactly the overlapping cross-Task view the specification
        requires.
        """

        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("run problem item page limit must be between 1 and 100")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        if problem_type not in RECOVERY_PROBLEM_TYPES:
            raise ValueError("run problem item type is invalid")
        predicate, parameters = problem_item_predicate(problem_type)
        reverse = before is not None
        # The population count is over the problem predicate only; the cursor
        # narrows the page window, never the reported population.
        page_clauses = [predicate]
        page_parameters = list(parameters)
        if after is not None:
            timestamp = after[0].isoformat()
            page_clauses.append("(i.created_at > ? OR (i.created_at = ? AND i.item_id > ?))")
            page_parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            page_clauses.append("(i.created_at < ? OR (i.created_at = ? AND i.item_id < ?))")
            page_parameters.extend((timestamp, timestamp, before[1]))
        where = " AND ".join(page_clauses)
        order = "i.created_at DESC, i.item_id DESC" if reverse else "i.created_at, i.item_id"
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                matching_total = int(
                    self._connection.execute(
                        f"SELECT COUNT(*) AS value_count FROM task_items i "
                        f"WHERE i.task_id = ? AND {predicate}",
                        (task_id, *parameters),
                    ).fetchone()["value_count"]
                )
                status_counts = self._run_status_counts_locked(task_id)
                dispositions, total = disposition_partition(status_counts)
                uncertain_success = self._run_uncertain_success_locked(task_id)
                rows = self._connection.execute(
                    f"SELECT i.* FROM task_items i WHERE i.task_id = ? AND {where} "
                    f"ORDER BY {order} LIMIT ?",
                    (task_id, *page_parameters, limit + 1),
                ).fetchall()
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        if reverse:
            has_previous = len(rows) > limit
            rows = list(reversed(rows[:limit]))
            has_next = bool(rows)
        else:
            has_next = len(rows) > limit
            rows = rows[:limit]
            has_previous = after is not None
        return OperationsRunItemWindow(
            page=tuple(self._item(row) for row in rows),
            total=total,
            matching_total=matching_total,
            dispositions=dispositions,
            uncertain_success=uncertain_success,
            has_next=has_next,
            has_previous=has_previous,
        )

    def operations_problem_files_window(
        self,
        *,
        limit: int = 20,
        problem_type: str | None = None,
        created_after: datetime | None = None,
        created_before: datetime | None = None,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> OperationsProblemFileWindow:
        """One aggregate problem-file page from one complete read snapshot.

        The page joins the same deduplicated Task Center population the
        inventory lists with the same durable per-item problem predicates the
        four type views use.  A file that carries several current problems is
        one aggregate file (the page total and cursor count it once) while
        each type count still includes it, so the aggregate and the type
        filters describe the same real membership rather than two unrelated
        sums.  The creation range applies to the owning Task's durable
        admission time, exactly like the inventory date filter.
        """

        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("problem file page limit must be between 1 and 100")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        if problem_type is not None and problem_type not in RECOVERY_PROBLEM_TYPES:
            raise ValueError("problem file type is invalid")
        predicates = {
            problem: problem_item_predicate(problem)[0] for problem in RECOVERY_PROBLEM_TYPES
        }
        union = " OR ".join(f"({predicates[problem]})" for problem in RECOVERY_PROBLEM_TYPES)
        flags = ", ".join(
            f"CASE WHEN {predicates[problem]} THEN 1 ELSE 0 END AS item_problem_{problem}"
            for problem in RECOVERY_PROBLEM_TYPES
        )
        base_clauses = [f"({union})"]
        base_parameters: list[object] = []
        if created_after is not None:
            base_clauses.append("r.sort_at >= ?")
            base_parameters.append(created_after.isoformat())
        if created_before is not None:
            base_clauses.append("r.sort_at <= ?")
            base_parameters.append(created_before.isoformat())
        base_where = " AND ".join(base_clauses)
        document = f"""
            WITH runs AS ({run_query_sql()}),
            problem_items AS (
                SELECT r.*, i.item_id AS problem_item_id, {flags}
                FROM runs r
                JOIN task_items i ON i.task_id = COALESCE(
                    r.linked_task_id, r.transfer_task_id, r.anchor_id
                )
                WHERE {base_where}
            )
            SELECT * FROM problem_items
        """
        filter_clauses: list[str] = []
        filter_parameters: list[object] = []
        if problem_type is not None:
            filter_clauses.append(f"item_problem_{problem_type} = 1")
        page_clauses = list(filter_clauses)
        page_parameters = list(filter_parameters)
        cursor_key = "anchor_id || ':' || problem_item_id"
        if after is not None:
            timestamp = after[0].isoformat()
            page_clauses.append(f"(sort_at < ? OR (sort_at = ? AND {cursor_key} < ?))")
            page_parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            page_clauses.append(f"(sort_at > ? OR (sort_at = ? AND {cursor_key} > ?))")
            page_parameters.extend((timestamp, timestamp, before[1]))
        page_where = f" WHERE {' AND '.join(page_clauses)}" if page_clauses else ""
        filter_where = f" WHERE {' AND '.join(filter_clauses)}" if filter_clauses else ""
        reverse = before is not None
        order = f"sort_at ASC, {cursor_key} ASC" if reverse else f"sort_at DESC, {cursor_key} DESC"
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                rows = self._connection.execute(
                    f"SELECT * FROM ({document}){page_where} ORDER BY {order} LIMIT ?",
                    (*base_parameters, *page_parameters, limit + 1),
                ).fetchall()
                matching_total = int(
                    self._connection.execute(
                        f"SELECT COUNT(*) AS value_count FROM ({document}){filter_where}",
                        (*base_parameters, *filter_parameters),
                    ).fetchone()["value_count"]
                )
                counts_row = self._connection.execute(
                    f"""SELECT
                        COUNT(*) AS problem_files,
                        COUNT(DISTINCT anchor_id) AS problem_tasks,
                        {
                        ", ".join(
                            f"SUM(item_problem_{problem}) AS {problem}_files"
                            for problem in RECOVERY_PROBLEM_TYPES
                        )
                    }
                        FROM ({document})""",
                    base_parameters,
                ).fetchone()
                item_ids = [str(row["problem_item_id"]) for row in rows[:limit]]
                item_by_id = {}
                if item_ids:
                    placeholders = ", ".join("?" for _ in item_ids)
                    item_by_id = {
                        str(item_row["item_id"]): self._item(item_row)
                        for item_row in self._connection.execute(
                            f"SELECT * FROM task_items WHERE item_id IN ({placeholders})",
                            item_ids,
                        ).fetchall()
                    }
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        if reverse:
            has_previous = len(rows) > limit
            rows = list(reversed(rows[:limit]))
            has_next = bool(rows)
        else:
            has_next = len(rows) > limit
            rows = rows[:limit]
            has_previous = after is not None
        records: list[OperationsProblemFile] = []
        for row in rows:
            item = item_by_id.get(str(row["problem_item_id"]))
            if item is None:
                continue
            problem_types = tuple(
                problem
                for problem in RECOVERY_PROBLEM_TYPES
                if bool(row[f"item_problem_{problem}"])
            )
            records.append(
                OperationsProblemFile(
                    overview=self._operations_run_overview(row),
                    item=item,
                    problem_types=problem_types,
                )
            )
        return OperationsProblemFileWindow(
            page=tuple(records),
            total=matching_total,
            problem_file_total=int(counts_row["problem_files"] or 0),
            task_total=int(counts_row["problem_tasks"] or 0),
            problem_file_counts={
                problem: int(counts_row[f"{problem}_files"] or 0)
                for problem in RECOVERY_PROBLEM_TYPES
            },
            has_next=has_next,
            has_previous=has_previous,
        )

    def has_current_four_type_problem(self, item_id: str) -> bool:
        """Whether this exact TaskItem currently carries a four-type problem.

        It reuses the same per-item predicates the Task Center lists, file
        counts and Attention union use, so a detail panel can never offer a
        different recovery set than the lists themselves publish.
        """

        if not isinstance(item_id, str) or not item_id.strip():
            return False
        clause = " OR ".join(
            f"({problem_item_predicate(problem)[0]})" for problem in RECOVERY_PROBLEM_TYPES
        )
        with self._lock:
            row = self._connection.execute(
                f"SELECT 1 FROM task_items i WHERE i.item_id = ? AND ({clause}) LIMIT 1",
                (item_id,),
            ).fetchone()
        return row is not None

    def has_persisted_recovery_lineage(self, item_id: str) -> bool:
        """Whether this exact persisted four-type recovery step is still owed.

        Task Center RO-4 keeps the four-type recovery journey reachable only
        while a durable fact asks for it: the item's own four-type decision
        request, its current plan summary, an active one-shot execution
        authority, or an already verified follow-up.  The step must follow a
        real four-type decision on this same item; a purely technical failure
        stays factual read-only history.

        Every branch reads a persisted identity of this exact item under its
        own Task, never a label, a metric name or a time proximity.
        """

        if not isinstance(item_id, str) or not item_id.strip():
            return False
        own_decision = (
            "EXISTS (SELECT 1 FROM recovery_requests lineage_request "
            "WHERE lineage_request.item_id = lineage_item.item_id "
            "AND lineage_request.review_kind IS NOT NULL "
            "AND lineage_request.review_kind <> '')"
        )
        with self._lock:
            row = self._connection.execute(
                f"""SELECT 1 FROM task_items lineage_item
                WHERE lineage_item.item_id = ?
                  AND {own_decision}
                  AND (
                    EXISTS (SELECT 1 FROM recovery_requests lineage_request
                            WHERE lineage_request.item_id = lineage_item.item_id
                              AND lineage_request.status = 'pending')
                    OR ({summary_step_owed_sql("lineage_item")})
                    OR ({task_flow_unfinished_sql("lineage_item")} AND EXISTS (
                        SELECT 1 FROM manual_recovery_preparations lineage_prep
                        WHERE lineage_prep.status = 'prepared' AND lineage_prep.current = 1
                          AND lineage_prep.source_item_id = lineage_item.item_id
                          AND lineage_prep.source_task_id = lineage_item.task_id
                    ))
                    OR EXISTS (
                        SELECT 1 FROM manual_execution_items lineage_execution_item
                        JOIN manual_executions lineage_execution
                          ON lineage_execution.execution_id =
                             lineage_execution_item.execution_id
                        JOIN media_discoveries lineage_discovery
                          ON lineage_discovery.organize_task_id = lineage_item.task_id
                        WHERE lineage_execution_item.task_id = lineage_item.task_id
                          AND lineage_execution_item.task_item_id = lineage_item.item_id
                          AND lineage_discovery.preview_id IS NOT NULL
                          AND lineage_execution.preview_id <>
                              lineage_discovery.preview_id
                    )
                    OR {verified_recovery_follow_up_sql("lineage_item")}
                  )
                LIMIT 1""",
                (item_id,),
            ).fetchone()
        return row is not None

    def has_resolved_four_type_decision(self, item_id: str) -> bool:
        """Whether this waiting item already carries its four-type decision.

        A saved decision moves a source back into analysis and leaves the
        original review/confirmation ``resolved``.  When that same Task's fresh
        analysis once again parks the source at ``waiting_confirm``, the durable
        decision is the evidence that its current plan summary is the operator's
        recovery boundary, not an unreviewed initial confirmation.
        """

        if not isinstance(item_id, str) or not item_id.strip():
            return False
        with self._lock:
            row = self._connection.execute(
                f"""SELECT 1 FROM task_items decided_item
                WHERE decided_item.item_id = ? AND decided_item.status = ?
                  AND {task_flow_unfinished_sql("decided_item")}
                  AND (
                    EXISTS (SELECT 1 FROM recognition_reviews decision
                            WHERE decision.item_id = decided_item.item_id
                              AND decision.status = 'resolved')
                    OR EXISTS (SELECT 1 FROM metadata_reviews decision
                               WHERE decision.item_id = decided_item.item_id
                                 AND decision.status = 'resolved')
                    OR EXISTS (SELECT 1 FROM metadata_corrections decision
                               WHERE decision.item_id = decided_item.item_id
                                 AND decision.status = 'resolved')
                    OR EXISTS (SELECT 1 FROM classification_reviews decision
                               WHERE decision.item_id = decided_item.item_id
                                 AND decision.status = 'resolved')
                    OR EXISTS (SELECT 1 FROM conflict_confirmations decision
                               WHERE decision.item_id = decided_item.item_id
                                 AND decision.status = 'resolved')
                  )
                LIMIT 1""",
                (item_id, TaskItemStatus.WAITING_CONFIRM.value),
            ).fetchone()
        return row is not None

    def has_verified_recovery_follow_up(self, item_id: str) -> bool:
        with self._lock:
            return (
                self._connection.execute(
                    "SELECT 1 FROM task_items resolved_item WHERE resolved_item.item_id = ? AND "
                    + verified_recovery_follow_up_sql("resolved_item"),
                    (item_id,),
                ).fetchone()
                is not None
            )

    def operations_run_records_window(
        self,
        task_id: str | None,
        *,
        kind: str | None = None,
        limit: int = 20,
        after: tuple[datetime, str] | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> OperationsRunRecordWindow:
        """One operation-record page plus kind totals from one read snapshot.

        The stream unions durable item results, captured pipeline evidence,
        exactly-linked operational logs (``task_id`` column) and
        control/recovery audit rows (``task_id`` links) — never a text
        inference — ordered by ``(occurred_at, record_id)`` with the kind
        prefixed into the record ID so mixed-kind paging stays deterministic.
        The page, the kind partition and the filtered total come from one
        SQLite read transaction.
        """

        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("run record page limit must be between 1 and 100")
        if after is not None and before is not None:
            raise ValueError("after and before are mutually exclusive")
        if kind is not None and kind not in RUN_RECORD_KINDS:
            raise ValueError("run record kind filter is invalid")
        if task_id is None:
            return OperationsRunRecordWindow(
                page=(),
                matching_total=0,
                kind_counts={key: 0 for key in RUN_RECORD_KINDS},
                has_next=False,
                has_previous=False,
            )
        union, union_parameters = self._run_records_union(task_id)
        filter_clauses: list[str] = []
        filter_parameters: list[object] = []
        if kind is not None:
            filter_clauses.append("kind = ?")
            filter_parameters.append(kind)
        page_clauses = list(filter_clauses)
        page_parameters = list(filter_parameters)
        if after is not None:
            timestamp = after[0].isoformat()
            page_clauses.append("(occurred_at < ? OR (occurred_at = ? AND record_id < ?))")
            page_parameters.extend((timestamp, timestamp, after[1]))
        elif before is not None:
            timestamp = before[0].isoformat()
            page_clauses.append("(occurred_at > ? OR (occurred_at = ? AND record_id > ?))")
            page_parameters.extend((timestamp, timestamp, before[1]))
        page_where = f" WHERE {' AND '.join(page_clauses)}" if page_clauses else ""
        filter_where = f" WHERE {' AND '.join(filter_clauses)}" if filter_clauses else ""
        reverse = before is not None
        order = "occurred_at ASC, record_id ASC" if reverse else "occurred_at DESC, record_id DESC"
        with self._lock:
            self._connection.execute("BEGIN")
            try:
                kind_counts = {
                    str(row["kind"]): int(row["value_count"])
                    for row in self._connection.execute(
                        f"SELECT kind, COUNT(*) AS value_count FROM ({union}) GROUP BY kind",
                        union_parameters,
                    ).fetchall()
                }
                matching_total = int(
                    self._connection.execute(
                        f"SELECT COUNT(*) AS value_count FROM ({union}){filter_where}",
                        (*union_parameters, *filter_parameters),
                    ).fetchone()["value_count"]
                )
                rows = self._connection.execute(
                    f"SELECT * FROM ({union}){page_where} ORDER BY {order} LIMIT ?",
                    (*union_parameters, *page_parameters, limit + 1),
                ).fetchall()
                payloads = self._run_record_payloads_locked(rows)
            except BaseException:
                self._connection.execute("ROLLBACK")
                raise
            else:
                self._connection.execute("COMMIT")
        if reverse:
            has_previous = len(rows) > limit
            rows = list(reversed(rows[:limit]))
            has_next = bool(rows)
        else:
            has_next = len(rows) > limit
            rows = rows[:limit]
            has_previous = after is not None
        page = tuple(
            OperationsRunRecord(
                kind=str(row["kind"]),
                record_id=str(row["record_id"]),
                occurred_at=datetime.fromisoformat(str(row["occurred_at"])),
                item_id=str(row["item_id"]) if row["item_id"] else None,
                source=payloads.get(str(row["record_id"]), row),
            )
            for row in rows
        )
        for key in RUN_RECORD_KINDS:
            kind_counts.setdefault(key, 0)
        return OperationsRunRecordWindow(
            page=page,
            matching_total=matching_total,
            kind_counts=kind_counts,
            has_next=has_next,
            has_previous=has_previous,
        )

    @staticmethod
    def _run_records_union(
        task_id: str | None,
    ) -> tuple[str, tuple[object, ...]]:
        """The exactly-linked record stream as one UNION ALL subquery.

        Every branch binds its linkage through a persisted foreign key or ID
        column; the shared output columns are
        ``(kind, record_id, occurred_at, item_id, action, state, actor, ref, link)``.
        """

        branches: list[str] = []
        parameters: list[object] = []
        if task_id is not None:
            branches.append(
                "SELECT 'result' AS kind, 'result:' || result_id AS record_id, "
                "created_at AS occurred_at, item_id AS item_id, "
                "operation AS action, status AS state, NULL AS actor, "
                "effect_certainty AS ref, NULL AS link "
                "FROM task_results WHERE task_id = ? AND created_at IS NOT NULL"
            )
            parameters.append(task_id)
            branches.append(
                "SELECT 'evidence' AS kind, 'evidence:' || evidence_id AS record_id, "
                "captured_at AS occurred_at, item_id AS item_id, "
                "'pipeline_evidence' AS action, outcome AS state, NULL AS actor, "
                "attempts AS ref, NULL AS link "
                "FROM pipeline_evidence WHERE task_id = ? AND captured_at IS NOT NULL"
            )
            parameters.append(task_id)
        if task_id is not None:
            branches.append(
                "SELECT 'log' AS kind, 'log:' || log_id AS record_id, "
                "occurred_at AS occurred_at, NULL AS item_id, "
                "event AS action, status AS state, component AS actor, "
                "level AS ref, plan_id AS link "
                "FROM operational_logs WHERE task_id = ? AND occurred_at IS NOT NULL"
            )
            parameters.append(task_id)
        if task_id is not None:
            simple_audits = (
                ("task_retry_audit", "decision_id", "decided_at", "task_retry"),
                ("manual_ignore_audit", "decision_id", "decided_at", "ignore_decision"),
                ("recovery_requests", "request_id", "requested_at", "recovery_request"),
                ("recognition_retry_audit", "decision_id", "decided_at", "recognition_retry"),
            )
            for table, id_column, time_column, action in simple_audits:
                state_column = "status" if table == "recovery_requests" else "NULL"
                branches.append(
                    f"SELECT 'audit' AS kind, 'audit:' || {id_column} AS record_id, "
                    f"{time_column} AS occurred_at, item_id AS item_id, "
                    f"'{action}' AS action, {state_column} AS state, actor AS actor, "
                    f"NULL AS ref, NULL AS link "
                    f"FROM {table} WHERE task_id = ? AND {time_column} IS NOT NULL"
                )
                parameters.append(task_id)
            joined_audits = (
                (
                    "recognition_review_decision_audit",
                    "recognition_reviews",
                    "recognition_decision",
                ),
                (
                    "metadata_review_decision_audit",
                    "metadata_reviews",
                    "metadata_decision",
                ),
                (
                    "metadata_correction_decision_audit",
                    "metadata_corrections",
                    "metadata_correction_decision",
                ),
                (
                    "classification_review_decision_audit",
                    "classification_reviews",
                    "classification_decision",
                ),
                ("conflict_decision_audit", "conflict_confirmations", "conflict_decision"),
            )
            for audit_table, parent_table, action in joined_audits:
                parent_id = (
                    "confirmation_id" if parent_table == "conflict_confirmations" else "review_id"
                )
                branches.append(
                    f"SELECT 'audit' AS kind, 'audit:' || a.audit_id AS record_id, "
                    f"a.decided_at AS occurred_at, p.item_id AS item_id, "
                    f"'{action}' AS action, NULL AS state, a.actor AS actor, "
                    f"NULL AS ref, a.{parent_id} AS link "
                    f"FROM {audit_table} a JOIN {parent_table} p "
                    f"ON p.{parent_id} = a.{parent_id} "
                    f"WHERE p.task_id = ? AND a.decided_at IS NOT NULL"
                )
                parameters.append(task_id)
        return " UNION ALL ".join(branches), tuple(parameters)

    def _run_record_payloads_locked(self, rows: list[sqlite3.Row]) -> dict[str, object]:
        """Fetch the durable detail rows the projector needs for one page.

        Bounded by the page size: at most one ``IN`` query per present kind.
        """

        payloads: dict[str, object] = {}
        result_ids = [
            str(row["record_id"]).split(":", 1)[1] for row in rows if str(row["kind"]) == "result"
        ]
        if result_ids:
            placeholders = ", ".join("?" for _ in result_ids)
            for detail in self._connection.execute(
                f"SELECT * FROM task_results WHERE result_id IN ({placeholders})",
                result_ids,
            ).fetchall():
                payloads[f"result:{detail['result_id']}"] = self._result(detail)
        evidence_ids = [
            str(row["record_id"]).split(":", 1)[1] for row in rows if str(row["kind"]) == "evidence"
        ]
        if evidence_ids:
            placeholders = ", ".join("?" for _ in evidence_ids)
            for detail in self._connection.execute(
                f"SELECT * FROM pipeline_evidence WHERE evidence_id IN ({placeholders})",
                evidence_ids,
            ).fetchall():
                payloads[f"evidence:{detail['evidence_id']}"] = self._evidence(detail)
        return payloads

    def _operations_run_overview(self, row: sqlite3.Row) -> OperationsRunOverview:
        """One bounded inventory row from the joined population document."""

        run_kind = str(row["run_kind"])
        anchor_id = str(row["anchor_id"])
        task_id_value = row["linked_task_id"] or row["transfer_task_id"]
        task_id = (
            str(row["anchor_id"])
            if run_kind == "task"
            else (str(task_id_value) if task_id_value else None)
        )
        derived_status = OperationsRunStatus(row["derived_status"])
        command = row["effective_command"] or row["anchor_command"]
        if run_kind == "discovery":
            # A bounded discovery carries no Task command; its business label
            # is its own kind label and the intent link stays a Task link.
            command = None
            task_id = str(task_id_value) if task_id_value else None
        schedule_id = row["schedule_id"]
        origin_definition_id = (
            str(row["origin_definition_id"]) if row["origin_definition_id"] else None
        )
        # A Job-backed occurrence carries the definition on the Job itself; a
        # Task-admitted Run once (and a follow-up that inherits its origin)
        # carries the exact admission-written origin instead.  This is read-only
        # evidence, never a lookup against today's Active configuration.
        definition_id = row["definition_id"] or origin_definition_id
        if row["derived_trigger"] == "manual":
            trigger = OperationsRunTrigger.MANUAL
        elif definition_id or schedule_id:
            trigger = OperationsRunTrigger.SCHEDULED
        elif origin_definition_id:
            # A definition-bound Run once is a *manual* deliberate run: its
            # durable admission origin is a definition, but it was not emitted
            # by the Scheduler and it never advances or consumes due state.
            trigger = OperationsRunTrigger.MANUAL
        else:
            trigger = OperationsRunTrigger.MANUAL
        library_value = row["library_kind"]
        library_kind = (
            LibraryKind(library_value) if library_value in {"media", "resource"} else None
        )
        created_at = datetime.fromisoformat(row["sort_at"])
        updated_raw = row["updated_at"]
        updated_at = datetime.fromisoformat(updated_raw) if updated_raw else created_at
        source_scope = (
            str(row["effective_scope"]) if row["effective_scope"] not in {None, ""} else None
        )
        target_scope_raw = row["effective_target_scope"]
        target_scope = str(target_scope_raw) if target_scope_raw not in {None, ""} else None
        if run_kind == "discovery" and source_scope is None:
            # The discovery's own durable scope lives in its progress JSON; the
            # library identity is the bounded display evidence this row keeps.
            source_scope = (
                str(row["resource_library_id"])
                if row["resource_library_id"] not in {None, ""}
                else None
            )
        total_items = row["total_items"] if run_kind == "task" else None
        item_population = row["item_population"]
        settled = row["settled_items"]
        file_progress = None
        if run_kind == "task" and derived_status is not OperationsRunStatus.UNKNOWN:
            progress_total = None
            if derived_status in {
                OperationsRunStatus.COMPLETED,
                OperationsRunStatus.FAILED,
                OperationsRunStatus.CANCELLED,
            }:
                progress_total = item_population
            elif not row["progress_scope_open"]:
                admitted = total_items or 0
                if not 0 <= admitted <= self._RUN_ADMITTED_ITEMS_MAXIMUM:
                    admitted = 0
                progress_total = max(item_population, admitted) or None
            file_progress = (settled, progress_total)
        problem_types = tuple(
            problem for problem in RECOVERY_PROBLEM_TYPES if bool(row[f"has_{problem}_problem"])
        )
        problem_file_counts = tuple(
            (problem, int(row[f"problem_{problem}_files"] or 0))
            for problem in RECOVERY_PROBLEM_TYPES
        )
        return OperationsRunOverview(
            run_kind=run_kind,
            run_id=anchor_id,
            command=str(command) if command else None,
            command_label=(
                DISCOVERY_COMMAND_LABEL
                if run_kind == "discovery"
                else known_command_label(str(command) if command else None)
            ),
            recognized_command=bool(command) or run_kind == "discovery",
            status=derived_status,
            trigger=trigger,
            created_at=created_at,
            updated_at=updated_at,
            task_id=task_id,
            schedule_id=str(schedule_id) if schedule_id else None,
            definition_id=str(definition_id) if definition_id else None,
            source_scope=source_scope,
            target_scope=target_scope,
            library_kind=library_kind,
            total_items=total_items,
            completed_items=(None if run_kind == "discovery" else row["completed_items"]),
            failed_items=(None if run_kind == "discovery" else row["failed_items"]),
            processed_items=(
                settled if total_items is not None and item_population <= total_items else None
            ),
            file_progress=file_progress,
            current_stage=(str(row["current_stage"]) if row["current_stage"] is not None else None),
            attention=bool(row["derived_attention"]),
            problem_types=problem_types,
            problem_file_counts=problem_file_counts,
            attention_reason=(str(row["attention_reason"]) if row["attention_reason"] else None),
            attention_failure_category=(
                str(row["attention_failure_category"])
                if row["attention_failure_category"]
                else None
            ),
            attention_failure_next_action=(
                str(row["attention_failure_next_action"])
                if row["attention_failure_next_action"]
                else None
            ),
            configuration_snapshot_id=(
                str(row["configuration_snapshot_id"]) if row["configuration_snapshot_id"] else None
            ),
            worker_id=(str(row["worker_id"]) if row["worker_id"] not in {None, ""} else None),
            origin_definition_id=origin_definition_id,
            origin_definition_name=(
                str(row["origin_definition_name"]) if row["origin_definition_name"] else None
            ),
            origin_kind=(str(row["origin_kind"]) if row["origin_kind"] else None),
            execution_started_at=(
                datetime.fromisoformat(row["execution_started_at"])
                if row["execution_started_at"]
                else None
            ),
            execution_finished_at=(
                datetime.fromisoformat(row["execution_finished_at"])
                if row["execution_finished_at"]
                else None
            ),
            organization_success_items=(
                _bounded_item_count(row["organization_success_items"])
                if run_kind != "discovery"
                else 0
            ),
            success_items=(
                _bounded_item_count(row["success_items"]) if run_kind != "discovery" else 0
            ),
            partial_items=(
                _bounded_item_count(row["partial_items"]) if run_kind != "discovery" else 0
            ),
            uncertain_effect_items=(
                _bounded_item_count(row["uncertain_effect_items"]) if run_kind != "discovery" else 0
            ),
            missing_result_items=(
                _bounded_item_count(row["missing_result_items"]) if run_kind != "discovery" else 0
            ),
            file_result_counts=(
                json.loads(row["file_result_counts"])
                if run_kind != "discovery" and row["file_result_counts"] is not None
                else None
            ),
            uncertain_success_items=(
                _bounded_item_count(row["uncertain_success_items"])
                if run_kind != "discovery"
                else 0
            ),
            admitted_item_bound=(
                _bounded_item_count(row["admitted_item_bound"])
                if run_kind != "discovery" and row["admitted_item_bound"] is not None
                else None
            ),
            recovered_completion=bool(row["recovered_completion"]),
        )
