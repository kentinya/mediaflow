"""Read-only Task Center HTTP routes over the existing runs and evidence services."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.operations_lifecycle import (
    TaskLifecycleService,
    bounded_identity_path,
    manual_execution_plan_evidence_operator,
    run_item_evidence_document,
    run_progress_document,
    run_record_document,
    task_item_operator_document,
)
from mediaflow.application.package_exchange import PackageExchangeService
from mediaflow.application.processing_checkpoint import ProcessingCheckpointService
from mediaflow.application.task_item_recovery import TaskItemRecoveryService
from mediaflow.domain.manual_safety import redact_manual_value
from mediaflow.domain.media_discovery import (
    discovery_primary_limit_stopped,
)
from mediaflow.domain.operations_run import (
    RUN_DISPOSITIONS,
    OperationsRunRecord,
)
from mediaflow.domain.package_exchange import (
    PackageExchangeError,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.task_persistence import (
    SETTLED_TASK_FLOW_STATUSES,
)
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.operations_runs import (
    run_page_cursor,
)
from mediaflow.interfaces.operator_documents import (
    operations_run_document,
    task_lifecycle_for_principal,
)
from mediaflow.interfaces.pagination import (
    CursorDirection,
    DecodedCursor,
    page_cursor,
)
from mediaflow.interfaces.task_center_queries import (
    operations_runs_query,
    problem_file_page_cursor,
    problem_files_query,
    run_items_query,
    run_problem_items_query,
    run_records_query,
)


def public_run_summary(summary: dict[str, object]) -> dict[str, object]:
    """Redact bounded source options before publishing snapshot statistics."""

    summary = dict(summary)
    # The source options are published through the same bounded identity
    # boundary as the run rows: a legacy absolute host/adapter root, a
    # private endpoint or a credential-shaped scope never reaches the
    # public document.  Redacted markers are omitted because they cannot
    # be submitted as a useful exact source filter and could conflate
    # unrelated private locations.
    raw_sources = summary.get("sources")
    if isinstance(raw_sources, list):
        sources: list[dict[str, str]] = []
        redacted = False
        for entry in raw_sources:
            if not isinstance(entry, dict):
                redacted = True
                continue
            value = bounded_identity_path(entry.get("value"))
            label = bounded_identity_path(entry.get("label"))
            if value in (None, "[redacted-path]") or label in (None, "[redacted-path]"):
                redacted = True
                continue
            sources.append({"value": value, "label": label})
        summary["sources"] = sources
        if redacted:
            summary["sources_truncated"] = True
    return summary


class TaskCenterRoutes:
    """Serve the Task Center's inventory, detail and evidence reads."""

    def __init__(
        self,
        *,
        repository,
        checkpoint_service: ProcessingCheckpointService,
        task_item_recovery: TaskItemRecoveryService,
        package_exchange: PackageExchangeService | None,
        runtime_snapshot_validator: Callable[[str, str], None] | None,
    ) -> None:
        self._repository = repository
        self._checkpoint_service = checkpoint_service
        self._task_item_recovery = task_item_recovery
        self._package_exchange = package_exchange
        self._runtime_snapshot_validator = runtime_snapshot_validator

    def runs(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """Dispatch the bounded unified run inventory and detail reads.

        The inventory reads one organizing population through durable Task links.  Every read is
        side-effect-free: no admission, no Provider call, no Storage access
        and no display backfill.  Besides the page and one run's overview,
        the projection serves the selected-run detail reads (RO-3): the
        server-filtered item pages, the exactly-linked operation records,
        one item's durable evidence and the existing task-scoped result
        package export resolved through the run's own durable link.
        """

        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        require_permission(principal, ApiPermission.READ)
        if len(parts) == 3:
            return self._page(environ, start_response, principal)
        if len(parts) == 4:
            return self._overview(parts[3], start_response, principal)
        if len(parts) == 5 and parts[4] == "items":
            return self._items(parts[3], environ, start_response, principal)
        if len(parts) == 5 and parts[4] == "records":
            return self._records(parts[3], environ, start_response, principal)
        if len(parts) == 5 and parts[4] == "export":
            return self._export(parts[3], environ, start_response, principal)
        if len(parts) == 6 and parts[4] == "items":
            return self._item_evidence(parts[3], parts[5], environ, start_response, principal)
        if len(parts) == 5 and parts[4] == "problem-items":
            return self._problem_items(parts[3], environ, start_response, principal)
        return error_response(start_response, 404, "not_found", "route was not found")

    def problem_files(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """One aggregate, grouped problem-file list for Attention (RO-5).

        The read reuses the exact run population and durable four-type item
        predicates; it never infers a problem from a status, a filename or a
        Provider result.  One current file is one aggregate row even when it
        carries several types, while the per-type counts keep their real
        overlapping membership.  The page, all counts and the cursor scope are
        read from one repository snapshot.
        """

        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        require_permission(principal, ApiPermission.READ)
        query = problem_files_query(environ, principal.principal_id)
        repository = self._repository
        if repository is None or not callable(
            getattr(repository, "operations_problem_files_window", None)
        ):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "problem files are unavailable for this runtime",
            )
        cursor: DecodedCursor | None = query["cursor"]
        limit: int = query["limit"]
        arguments: dict[str, object] = {
            "limit": limit,
            "problem_type": query["problem"],
            "created_after": query["created_after"],
            "created_before": query["created_before"],
        }
        if cursor is not None and cursor.direction is CursorDirection.PREVIOUS:
            window = repository.operations_problem_files_window(before=cursor.position, **arguments)
        else:
            window = repository.operations_problem_files_window(
                after=cursor.position if cursor else None, **arguments
            )
        items = []
        for record in window.page:
            item = record.item
            items.append(
                {
                    "run": operations_run_document(record.overview),
                    "item": task_item_operator_document(
                        item,
                        checkpoint=self._checkpoint_service.summary(
                            item.item_id, task_id=item.task_id
                        ),
                    ),
                    "problem_types": list(record.problem_types),
                }
            )
        scope: str = query["scope"]
        return json_response(
            start_response,
            200,
            {
                "problem": query["problem"],
                "limit": limit,
                "items": items,
                "total": window.total,
                "problem_file_total": window.problem_file_total,
                "task_total": window.task_total,
                "problem_file_counts": dict(window.problem_file_counts),
                "from": (query["created_after"].isoformat() if query["created_after"] else None),
                "to": (query["created_before"].isoformat() if query["created_before"] else None),
                "truncated": window.has_next,
                "previous_cursor": problem_file_page_cursor(
                    window.page, window.has_previous, CursorDirection.PREVIOUS, scope
                ),
                "next_cursor": problem_file_page_cursor(
                    window.page, window.has_next, CursorDirection.NEXT, scope
                ),
                "sideEffects": "none",
            },
        )

    def _page(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """One bounded inventory page with truthful counts (AC-T2)."""

        query = operations_runs_query(environ, principal.principal_id)
        repository = self._repository
        if repository is None or not callable(getattr(repository, "operations_runs_window", None)):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "unified run inventory is unavailable for this runtime",
            )
        # One repository window call derives the page, the filtered total,
        # the status partitions and the overlapping attention facet from one
        # database read snapshot.  The submitted cursor only bounds the page
        # window — it never narrows the reported population — and both page
        # directions keep one newest-first ordering with honestly derived
        # adjacent-page flags, so an operator can page forward and back
        # through the whole filtered population.
        cursor: DecodedCursor | None = query["cursor"]
        limit: int = query["limit"]
        arguments: dict[str, object] = {
            "limit": limit,
            "status": query["status"],
            "command": query["command"],
            "search": query["search"],
            "created_after": query["created_after"],
            "created_before": query["created_before"],
            "attention": query["attention"],
            "view": query["view"],
            "problem_type": query["problem"],
            "source": query["source"],
            "definition_id": query["definition_id"],
            "trigger": query["trigger"],
        }
        if cursor is not None and cursor.direction is CursorDirection.PREVIOUS:
            window = repository.operations_runs_window(before=cursor.position, **arguments)
        else:
            window = repository.operations_runs_window(
                after=cursor.position if cursor else None, **arguments
            )
        page = window.page
        has_next = bool(window.has_next)
        has_previous = bool(window.has_previous)
        scope: str = query["scope"]
        # The current-problem facet is the exact same derived fact the page
        # rows carry: with the attention facet applied, the page *is* that
        # overlapping population, so the card keeps showing exactly the count
        # it filters to.
        attention_count = window.attention_count
        raw_summary = getattr(window, "summary", None)
        summary = (
            public_run_summary(raw_summary)
            if isinstance(raw_summary, dict)
            else {"available": False}
        )
        return json_response(
            start_response,
            200,
            {
                "items": [self._run_document(item) for item in page],
                "limit": limit,
                "status": query["status"],
                "command": query["command"],
                "q": query["search"],
                "attention": bool(query["attention"]),
                "view": query["view"],
                "problem": query["problem"],
                "source": bounded_identity_path(query["source"]),
                "definition": query["definition_id"],
                "trigger": query["trigger"],
                "from": (query["created_after"].isoformat() if query["created_after"] else None),
                "to": (query["created_before"].isoformat() if query["created_before"] else None),
                "total": window.total,
                "truncated": has_next,
                "status_counts": window.status_counts,
                "attention_count": attention_count,
                "summary": summary,
                "population": (
                    "unified job/task run inventory, deduplicated by explicit task linkage"
                ),
                "sideEffects": "none",
                "previous_cursor": run_page_cursor(
                    page, has_previous, CursorDirection.PREVIOUS, scope
                ),
                "next_cursor": run_page_cursor(page, has_next, CursorDirection.NEXT, scope),
            },
        )

    def _overview(self, run_id: str, start_response: Callable, principal: ResolvedApiPrincipal):
        """One selected run's bounded overview plus its durable progress.

        The overview row and its progress facts come from one repository read
        snapshot.  A supported Task detail identity also resolves here through
        the exact persisted Job→Task link, so deep-opening either side of the
        linkage reaches the same stable run without a manual join.
        """

        repository = self._repository
        if repository is None or not callable(getattr(repository, "operations_run", None)):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "unified run inventory is unavailable for this runtime",
            )
        overview, progress = self._read_detail(repository, run_id)
        if overview is None:
            raise LookupError(f"operations run {run_id!r} was not found")
        document = self._run_document(overview)
        document["progress"] = (
            run_progress_document(progress, command=overview.command)
            if progress is not None
            else None
        )
        # The selected run's backend-computed lifecycle controls.  A run that
        # resolves to a linked Task advertises that Task's exact controls; a
        # pre-Task queue admission advertises its Job's controls.  The
        # projection is computed for this exact principal and durable state, so
        # the panel renders only what the backend would really accept, and a run
        # with neither object publishes `null` instead of a guessed control.
        document["lifecycle"] = self._lifecycle(overview, principal)
        # The selected run's durable continuation chain.  A cancelled run whose
        # remaining scope was already continued keeps a native entry to the run
        # that really owns that scope, so the operator never has to guess an
        # internal identifier and never repeats finished work.
        # The selected run's own Files preparation, when this Task really owns
        # one.  The bounded identity lets Task Center reopen the same existing
        # summary/preparation instead of keeping a second record list.
        document["filesPreparation"] = self._files_preparation(overview)
        # The selected run's own durable primary-limit fact, when its Files
        # preparation crossed the bound.  It is a bounded boolean beside the
        # preparation identity, so Task Center can label "失败／准备阶段超限"
        # and keep the ended flow read-only without exposing the discovery
        # payload or inventing a reason from the Task's free-text error.
        document["filesPreparationPrimaryLimit"] = self._files_preparation_primary_limit(overview)
        # The selected run's own manual Organize acceptances, when the reading
        # principal admitted them.  A Task can receive several explicit
        # confirmations (for example one ready subset, then the remaining
        # source after its own analysis).  Each is the durable acceptance
        # record behind a lost Execute response: it carries the exact
        # Preview/version/selection/effect authority that request used, so Task
        # Center can reconcile that request without guessing from today's
        # summary or replaying the mutation.
        document["manualOrganizeSubmissions"] = self._manual_organize_submissions(
            overview, principal
        )
        return json_response(start_response, 200, document)

    def _manual_organize_submissions(
        self, overview, principal: ResolvedApiPrincipal
    ) -> list[dict[str, object]]:
        """The manual Organize acceptances of this exact Task, read-only.

        Every confirmation is its own durable admission with its own Preview,
        summary version, selected items and effect authority.  The list keeps
        the chronological order, so the first and any later subset remain
        distinguishable by time, summary and scope.  Only executions admitted
        by the reading principal are published; another authorized reader gets
        an empty list instead of someone else's request identity.  The
        projection contains no authority material and performs no write.
        """

        repository = self._repository
        task_id = getattr(overview, "task_id", None)
        if not isinstance(task_id, str) or not task_id:
            return []
        reader = getattr(repository, "list_manual_executions_for_task", None)
        if not callable(reader):
            return []
        executions = tuple(reader(task_id, limit=500))
        submissions = sorted(
            (value for value in executions if value.actor == principal.principal_id),
            key=lambda value: (value.created_at, value.execution_id),
        )
        return [
            redact_manual_value(
                {
                    "executionId": execution.execution_id,
                    "previewId": execution.preview_id,
                    "intentVersion": execution.intent_version,
                    "selectedItemIds": list(execution.selected_item_ids),
                    "destructiveAuthority": {
                        "allowOverwrite": execution.allow_overwrite,
                        "allowSourceCleanup": execution.allow_source_cleanup,
                    },
                    "status": execution.status.value,
                    "createdAt": execution.created_at.isoformat(),
                    "items": [
                        {
                            "itemId": item.item_id,
                            "taskItemId": item.task_item_id,
                            "status": item.status.value,
                            "resultId": item.result_id,
                            "sourcePath": item.source.path,
                            "checkpointPath": (
                                f"/api/tasks/{item.task_id}/items/{item.task_item_id}"
                            ),
                        }
                        for item in execution.items
                    ],
                    "sideEffects": "none",
                }
            )
            for execution in submissions
        ]

    def _files_preparation(self, overview) -> dict[str, object] | None:
        """The selected run's own Files preparation identity, or ``None``.

        Only the discovery durably linked to this exact organizing Task (its
        persisted ``organize_task_id``) is published.  It is a bounded read-only
        identity: no scope, plan, claim or authority travels here, and a Task
        without that exact relationship exposes no entry instead of a guessed
        recent record.

        PATCH-20261109-3: the identity carries the backend-computed continuation
        eligibility of the same durable work.  ``continuable`` judges the linked
        Task's *flow* status — the same settled-flow fact the repository's source
        ownership reads, the execution adoption and the confirmation boundary all
        judge — so the Task Center can offer "继续整理" only while the original
        work can really still be continued, and an ended flow keeps its read-only
        summary link plus the failure evidence instead of a control that the
        backend would refuse.
        """

        repository = self._repository
        task_id = getattr(overview, "task_id", None)
        if not isinstance(task_id, str) or not task_id:
            return None
        reader = getattr(repository, "get_media_discovery_for_task", None)
        if not callable(reader):
            return None
        discovery = reader(task_id)
        if discovery is None or discovery.organize_task_id != task_id:
            return None
        return {
            "discoveryId": discovery.discovery_id,
            "resourceLibraryId": discovery.resource_library_id,
            "continuable": self._organize_flow_continuable(discovery.organize_task_id),
        }

    def _files_preparation_primary_limit(self, overview) -> bool:
        """Whether this exact Task's Files preparation stopped at the bound."""

        repository = self._repository
        task_id = getattr(overview, "task_id", None)
        if not isinstance(task_id, str) or not task_id:
            return False
        reader = getattr(repository, "get_media_discovery_for_task", None)
        if not callable(reader):
            return False
        discovery = reader(task_id)
        if discovery is None or discovery.organize_task_id != task_id:
            return False
        return discovery_primary_limit_stopped(discovery.progress)

    def _organize_flow_continuable(self, task_id: str) -> bool:
        """Whether the linked organizing Task's flow can still be continued.

        PATCH-20261109-3: the durable Task flow status is the single backend
        fact behind the Task Center's "继续整理" entry, the preview document's
        execute action and the old-summary refusal.  A terminal flow —
        completed, failed or cancelled — has ended as a whole: its remaining
        waiting scope is frozen evidence and its files are re-admitted through
        the ordinary Files journey instead.  A Task whose row cannot be read
        answers "not continuable" fail-closed; the ordinary read failure still
        raises to the caller instead of being hidden here.
        """

        task = self._repository.get_task(task_id)
        if task is None:
            return False
        return task.status not in SETTLED_TASK_FLOW_STATUSES

    def _lifecycle(self, overview, principal) -> dict[str, object] | None:
        """Backend-computed controls for one selected run, or ``None``."""

        repository = self._repository
        task_id = getattr(overview, "task_id", None)
        if isinstance(task_id, str) and task_id:
            task = repository.get_task(task_id)
            if task is not None:
                # The projection judges the same binding the control endpoint
                # would use, so an advertised Continue and an accepted Continue
                # can never disagree about the live authority.
                service = TaskLifecycleService(
                    repository,
                    snapshot_validator=self._runtime_snapshot_validator,
                    mutation_authority=None,
                )
                return redact_manual_value(
                    task_lifecycle_for_principal(
                        service,
                        task,
                        principal,
                        results=service.results(task.task_id),
                    )
                )
        return None

    @staticmethod
    def _read_detail(repository, identifier: str):
        """Resolve one supported *Task Center* identity to ``(overview, progress)``.

        The exact run anchor is the Task ID (never a filename, label or time
        proximity).  Task Center's population is admitted
        organizing work only (Slice46 RO-4), so an ordinary file work's Task or
        an unrelated Job published the same ID resolves to *nothing* here: the
        ordinary record keeps its own library-local surface and cannot be
        reached through a center deep link.  When the repository has no combined
        detail read, the plain overview read still answers with
        ``progress=None`` instead of failing a supported deep link.
        """

        membership = getattr(repository, "is_task_center_run", None)
        with_progress = getattr(repository, "operations_run_with_progress", None)

        def read(identity: str):
            if callable(membership) and not membership(identity):
                return None
            return with_progress(identity) if callable(with_progress) else None

        detail = read(identifier) if isinstance(identifier, str) else None
        if detail is None:
            resolver = getattr(repository, "resolve_operations_run_link", None)
            if callable(resolver) and callable(with_progress) and isinstance(identifier, str):
                anchor = resolver(identifier)
                if isinstance(anchor, str) and anchor and anchor != identifier:
                    detail = read(anchor)
            # A Job-linked Task that is not Task Center work may still resolve
            # its anchor through the plain read; but the membership check above
            # already refused it, so nothing is guessed here.
        if detail is not None:
            return detail[0], detail[1]
        if callable(membership) and isinstance(identifier, str) and not membership(identifier):
            return None, None
        return repository.operations_run(identifier), None

    def _items(self, run_id: str, environ: dict, start_response: Callable, principal):
        """One bounded item page with page-independent population totals (AC-T3).

        The page, the filtered total and the whole-population disposition
        partition come from one repository read snapshot, so a concurrent
        transition can never fabricate progress or drop a successful sibling,
        and a status filter never hides the full population's counts.
        """

        repository = self._repository
        if repository is None or not callable(
            getattr(repository, "operations_run_items_window", None)
        ):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "run detail items are unavailable for this runtime",
            )
        overview, progress = self._read_detail(repository, run_id)
        if overview is None:
            raise LookupError(f"operations run {run_id!r} was not found")
        limit, disposition, cursor, scope = run_items_query(
            environ, principal.principal_id, overview
        )
        task_id = overview.task_id
        if task_id is None:
            # A pre-Task admission has honest queue/detail state and explicit
            # item unavailability — never a fabricated empty success.
            return json_response(
                start_response,
                200,
                {
                    "run_id": overview.run_id,
                    "task_id": None,
                    "filter": {"status": disposition},
                    "limit": limit,
                    "items": [],
                    "total": 0,
                    "matching_total": 0,
                    "dispositions": {key: 0 for key in RUN_DISPOSITIONS},
                    "uncertain_success": 0,
                    "truncated": False,
                    "previous_cursor": None,
                    "next_cursor": None,
                    "unavailable": (
                        progress.unavailable_reason
                        if progress is not None and progress.unavailable_reason
                        else "this run has no linked Task yet"
                    ),
                    "sideEffects": "none",
                },
            )
        window = repository.operations_run_items_window(
            task_id,
            limit=limit,
            after=cursor.position if cursor and cursor.direction is CursorDirection.NEXT else None,
            before=(
                cursor.position if cursor and cursor.direction is CursorDirection.PREVIOUS else None
            ),
            disposition=disposition,
        )
        items = []
        for item in window.page:
            checkpoint = self._checkpoint_service.get(item.item_id, task_id=task_id)
            document = task_item_operator_document(
                item,
                checkpoint=checkpoint.summary(),
            )
            document["missing_result"] = item.item_id in window.missing_result_item_ids
            # The same bounded per-item decision the item panel and batch
            # document publish.  The center's per-item selection uses it, so a
            # technical failure beside an unrelated business problem never
            # becomes a batch recovery candidate (B46.4-03).
            document["recoveryKind"] = self._task_item_recovery.recovery_kind(
                item.item_id, has_blocker=checkpoint.blocker is not None
            )
            items.append(document)
        return json_response(
            start_response,
            200,
            {
                "run_id": overview.run_id,
                "task_id": task_id,
                "filter": {"status": disposition},
                "limit": limit,
                "items": items,
                "total": window.total,
                "matching_total": window.matching_total,
                "dispositions": dict(window.dispositions),
                "uncertain_success": window.uncertain_success,
                "truncated": window.has_next,
                "previous_cursor": page_cursor(
                    "run_items",
                    window.page,
                    window.has_previous,
                    CursorDirection.PREVIOUS,
                    scope=scope,
                ),
                "next_cursor": page_cursor(
                    "run_items",
                    window.page,
                    window.has_next,
                    CursorDirection.NEXT,
                    scope=scope,
                ),
                "sideEffects": "none",
            },
        )

    def _problem_items(self, run_id: str, environ: dict, start_response: Callable, principal):
        """One problem-type-filtered file page of a recovery list entry (RO-3).

        The recovery row leads to the exact Task/type file list, server-
        filtered and server-paged on the same durable predicate the list view
        uses.  A Task with no linked Task (a pre-Task admission) reports honest
        item unavailability instead of an empty success, and a file carrying
        several problems still appears once per type.
        """

        repository = self._repository
        if repository is None or not callable(
            getattr(repository, "operations_run_problem_items_window", None)
        ):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "run problem items are unavailable for this runtime",
            )
        overview, progress = self._read_detail(repository, run_id)
        if overview is None:
            raise LookupError(f"operations run {run_id!r} was not found")
        limit, problem, cursor, scope = run_problem_items_query(
            environ, principal.principal_id, overview
        )
        task_id = overview.task_id
        if task_id is None:
            return json_response(
                start_response,
                200,
                {
                    "run_id": overview.run_id,
                    "task_id": None,
                    "problem": problem,
                    "limit": limit,
                    "items": [],
                    "total": 0,
                    "matching_total": 0,
                    "dispositions": {key: 0 for key in RUN_DISPOSITIONS},
                    "uncertain_success": 0,
                    "truncated": False,
                    "previous_cursor": None,
                    "next_cursor": None,
                    "unavailable": (
                        progress.unavailable_reason
                        if progress is not None and progress.unavailable_reason
                        else "this run has no linked Task yet"
                    ),
                    "sideEffects": "none",
                },
            )
        window = repository.operations_run_problem_items_window(
            task_id,
            problem,
            limit=limit,
            after=cursor.position if cursor and cursor.direction is CursorDirection.NEXT else None,
            before=(
                cursor.position if cursor and cursor.direction is CursorDirection.PREVIOUS else None
            ),
        )
        items = [
            task_item_operator_document(
                item,
                checkpoint=self._checkpoint_service.summary(item.item_id, task_id=task_id),
            )
            for item in window.page
        ]
        return json_response(
            start_response,
            200,
            {
                "run_id": overview.run_id,
                "task_id": task_id,
                "problem": problem,
                "limit": limit,
                "items": items,
                "total": window.total,
                "matching_total": window.matching_total,
                "dispositions": dict(window.dispositions),
                "uncertain_success": window.uncertain_success,
                "truncated": window.has_next,
                "previous_cursor": page_cursor(
                    "run_problem_items",
                    window.page,
                    window.has_previous,
                    CursorDirection.PREVIOUS,
                    scope=scope,
                ),
                "next_cursor": page_cursor(
                    "run_problem_items",
                    window.page,
                    window.has_next,
                    CursorDirection.NEXT,
                    scope=scope,
                ),
                "sideEffects": "none",
            },
        )

    def _records(self, run_id: str, environ: dict, start_response: Callable, principal):
        """One bounded operation-record page from exactly-linked evidence (AC-T4).

        Results, captured plan/analysis evidence, task/job-linked operational
        logs and control/recovery audit rows are joined only through persisted
        IDs and paged on the server; the browser never merges truncated
        collections and the global log collection is never fetched to filter
        client-side.
        """

        repository = self._repository
        if repository is None or not callable(
            getattr(repository, "operations_run_records_window", None)
        ):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "run operation records are unavailable for this runtime",
            )
        overview, _progress = self._read_detail(repository, run_id)
        if overview is None:
            raise LookupError(f"operations run {run_id!r} was not found")
        limit, kind, cursor, scope = run_records_query(environ, principal.principal_id, overview)
        window = repository.operations_run_records_window(
            overview.task_id,
            kind=kind,
            limit=limit,
            after=cursor.position if cursor and cursor.direction is CursorDirection.NEXT else None,
            before=(
                cursor.position if cursor and cursor.direction is CursorDirection.PREVIOUS else None
            ),
        )
        return json_response(
            start_response,
            200,
            {
                "run_id": overview.run_id,
                "task_id": overview.task_id,
                "filter": {"kind": kind},
                "limit": limit,
                "records": [run_record_document(record) for record in window.page],
                "matching_total": window.matching_total,
                "kind_counts": dict(window.kind_counts),
                "truncated": window.has_next,
                "previous_cursor": page_cursor(
                    "run_records",
                    window.page,
                    window.has_previous,
                    CursorDirection.PREVIOUS,
                    scope=scope,
                ),
                "next_cursor": page_cursor(
                    "run_records",
                    window.page,
                    window.has_next,
                    CursorDirection.NEXT,
                    scope=scope,
                ),
                "sideEffects": "none",
            },
        )

    def _item_evidence(
        self, run_id: str, item_id: str, environ: dict, start_response: Callable, principal
    ):
        """One exact item's durable evidence through its persisted links (AC-T4).

        The item must belong to this run's linked Task — an item from another
        run is an honest 404, never a cross-run join.  The document composes
        the persisted checkpoint, Results, captured plan/analysis evidence and
        exactly plan-linked operational logs without re-running any Provider,
        planner or Storage read, and absent logs never erase a Result.
        """

        repository = self._repository
        if repository is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "run item evidence is unavailable for this runtime",
            )
        require_empty_query(environ, "run item evidence")
        overview, _progress = self._read_detail(repository, run_id)
        if overview is None:
            raise LookupError(f"operations run {run_id!r} was not found")
        task_id = overview.task_id
        item = repository.get_item(item_id) if task_id is not None else None
        if task_id is None or item is None or item.task_id != task_id:
            raise LookupError(f"run item {item_id!r} was not found")
        checkpoint = self._checkpoint_service.get(item.item_id, task_id=task_id)
        checkpoint_document = checkpoint.document()
        results = repository.list_results_for_item(item.item_id, limit=32)
        evidence_documents = [
            value.document() for value in repository.list_evidence_for_item(item.item_id, limit=16)
        ]
        plan_evidence = None
        execution_reader = getattr(repository, "manual_execution_item_for_task_item", None)
        if callable(execution_reader):
            # The durable reviewed plan joins through the exact persisted
            # (task_id, task_item_id) Manual execution linkage only.  CLI,
            # scheduled and legacy items have no such row, so their plan
            # evidence stays explicitly unavailable.
            execution_document = execution_reader(task_id, item.item_id)
            if isinstance(execution_document, dict):
                plan_evidence = manual_execution_plan_evidence_operator(execution_document)
        if plan_evidence is None and checkpoint.confirmation_expired and item.plan_id:
            # The unsubmitted continuation has an exact persisted Preview,
            # but no execution row. Read its plan as evidence, not a summary
            # that can still admit work.
            preparation = repository.get_current_manual_recovery_preparation(task_id, item_id)
            if preparation is not None:
                preview = repository.get_manual_preview(preparation.preview_id)
                if preview is not None:
                    for entry in preview.items:
                        if (
                            isinstance(entry.plan, dict)
                            and entry.plan.get("planId") == item.plan_id
                        ):
                            plan_evidence = manual_execution_plan_evidence_operator(
                                {"preview_id": preview.preview_id, "plan": entry.plan}
                            )
                            break
        logs = []
        plan_id = item.plan_id
        log_reader = getattr(repository, "list_operational_logs_for_plan", None)
        if plan_id and callable(log_reader):
            # A plan ID is deterministic but not run-unique: two attempts at
            # the same source share one plan while being distinct Tasks.
            # Attribution therefore also binds the run's own persisted Task/Job
            # linkage; a log row that carries neither stays unavailable
            # evidence instead of being claimed through its reusable plan ID.
            logs = [
                OperationsRunRecord(
                    kind="log",
                    record_id=f"log:{value.log_id}",
                    occurred_at=value.occurred_at,
                    item_id=None,
                    source={
                        "action": value.event,
                        "state": value.status,
                        "actor": value.component,
                        "ref": int(value.level),
                        "link": value.plan_id,
                    },
                )
                for value in log_reader(
                    plan_id,
                    task_id=task_id,
                    limit=20,
                )
            ]
        document = run_item_evidence_document(
            item=item,
            checkpoint_document=checkpoint_document,
            results=results,
            evidence=evidence_documents,
            logs=logs,
            plan_evidence=plan_evidence,
        )
        document["run_id"] = overview.run_id
        document["task_id"] = task_id
        document["item_id"] = item.item_id
        # The evidence panel and the item row must make the same technical-
        # history/four-type decision from the server, never from a label.
        document["recoveryKind"] = self._task_item_recovery.recovery_kind(
            item.item_id, has_blocker=checkpoint.blocker is not None
        )
        return json_response(start_response, 200, redact_manual_value(document))

    def _export(self, run_id: str, environ: dict, start_response: Callable, principal):
        """Download the eligible linked Task's existing result package (AC-T5).

        The server resolves the exact linked Task through the run's durable
        link and delegates to the existing ``export_results`` authority, so
        package ordering, redaction, limits, digest and truncation stay
        truthful.  A pre-Task run is an explicit refusal — never an empty
        successful download.
        """

        if self._package_exchange is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "result package export is unavailable for this runtime",
            )
        repository = self._repository
        if repository is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "result package export is unavailable for this runtime",
            )
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"limit"}) or any(len(value) != 1 for value in values.values()):
            raise ValueError("run export accepts one optional limit")
        raw_limit = values.get("limit", ["100"])[0]
        try:
            limit = int(raw_limit)
        except ValueError as error:
            raise ValueError("run export limit must be an integer") from error
        overview, _progress = self._read_detail(repository, run_id)
        if overview is None:
            raise LookupError(f"operations run {run_id!r} was not found")
        if overview.task_id is None:
            raise PackageExchangeError(
                "this run has no linked Task yet, so no eligible result package exists",
                code="task_not_linked",
                status=409,
                durable_state="no_package_state_changed",
                next_action=(
                    "wait until the admission acquires its Task, then export the "
                    "linked Task's result package"
                ),
            )
        package = self._package_exchange.export_results(
            actor=principal.principal_id,
            task_id=overview.task_id,
            limit=limit,
        )
        return json_response(start_response, 200, package)

    @staticmethod
    def _run_document(overview) -> dict[str, object]:
        document = operations_run_document(overview)
        counts = overview.file_result_counts
        document["file_result_counts"] = dict(counts) if counts is not None else None
        progress = overview.file_progress
        document["file_progress"] = (
            {"settled": progress[0], "total": progress[1]} if progress is not None else None
        )
        return document
