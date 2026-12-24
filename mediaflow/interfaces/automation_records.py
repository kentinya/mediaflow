"""Read-only Automation record and metric documents for the HTTP interface."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

from mediaflow.application.automation_record_display import automation_record_display
from mediaflow.application.operations_lifecycle import (
    bounded_failure_document,
)
from mediaflow.domain.operations_run import (
    OperationsRunTrigger,
)
from mediaflow.interfaces.operations_runs import (
    RUN_DEFINITION_FILTER,
    RUN_STATUS_FILTER_VALUES,
    run_page_cursor,
    run_time_filter,
)
from mediaflow.interfaces.operator_documents import operations_run_document
from mediaflow.interfaces.pagination import (
    CursorDirection,
    decode_directional_cursor,
    parse_bounded_limit,
)


class AutomationRecords:
    def __init__(self, repository) -> None:
        self._repository = repository

    _AUTOMATION_RUNS_QUERY_FIELDS = frozenset(
        {
            "limit",
            "cursor",
            "direction",
            "definition",
            "trigger",
            "status",
            "outcome",
            "from",
            "to",
        }
    )

    @staticmethod
    def _metric_windows(now: datetime, timezone_name: str) -> dict[str, object]:
        """Month-to-date and clamped previous-period windows in one system zone.

        Both windows are derived from the *same* evaluation instant and the
        *same* configured IANA zone, so a DST transition, a leap day or an
        unequal month length cannot make the comparison period longer than the
        elapsed current period.  The windows are returned as absolute UTC
        instants (half-open) together with the exact local boundaries the
        operator can verify.
        """

        try:
            zone = ZoneInfo(timezone_name)
        except Exception:
            zone = ZoneInfo("UTC")
            timezone_name = "UTC"
        local_now = now.astimezone(zone)
        start_local = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        if start_local.month == 12:
            next_start_local = start_local.replace(year=start_local.year + 1, month=1)
        else:
            next_start_local = start_local.replace(month=start_local.month + 1)
        if start_local.month == 1:
            previous_start_local = start_local.replace(year=start_local.year - 1, month=12)
        else:
            previous_start_local = start_local.replace(month=start_local.month - 1)
        # The previous month's comparable elapsed period, clamped to that
        # month's own end: short months and month-length differences never
        # stretch the comparison past a complete previous period.
        elapsed_seconds = (local_now - start_local).total_seconds()
        previous_period_end = previous_start_local + timedelta(seconds=elapsed_seconds)
        if previous_period_end > start_local:
            previous_period_end = start_local
        return {
            "timezone": timezone_name,
            "evaluatedAt": local_now.isoformat(),
            "current": {
                "startLocal": start_local.isoformat(),
                "endLocal": local_now.isoformat(),
                "nextPeriodStartLocal": next_start_local.isoformat(),
                "start": start_local.astimezone(UTC),
                "end": local_now.astimezone(UTC),
            },
            "previous": {
                "startLocal": previous_start_local.isoformat(),
                "endLocal": previous_period_end.astimezone(zone).isoformat(),
                "start": previous_start_local.astimezone(UTC),
                "end": previous_period_end.astimezone(UTC),
            },
        }

    def metrics(self, now: datetime, timezone_name: str) -> dict[str, object]:
        """The four full-population Automation cards (RO-1 metric contract).

        Every number is read from the shared deduplicated admitted-run
        population in one snapshot, so the cards never derive from the current
        browser page, the list filters or one definition's history.  A missing
        denominator or an unavailable query is published as explicitly
        unavailable/``None`` — never as a fabricated zero or percentage.
        """

        repository = self._repository
        reader = getattr(repository, "automation_run_metrics", None)
        windows = self._metric_windows(now, timezone_name)
        current = windows["current"]
        previous = windows["previous"]
        base: dict[str, object] = {
            "available": False,
            "successRate": None,
            "evaluatedCount": None,
            "scope": "full_authorized_population",
            "basis": (
                "each original admitted run counted once by its durable admission "
                "timestamp in the configured system timezone"
            ),
            "timezone": timezone_name,
            "cronTimezoneNote": (
                "Cron definition timezones stay separate from this system calendar"
            ),
            "evaluatedAt": windows["evaluatedAt"],
            "windows": {
                "current": {
                    "start": current["start"].isoformat(),
                    "end": current["end"].isoformat(),
                    "startLocal": current["startLocal"],
                    "endLocal": current["endLocal"],
                    "nextPeriodStartLocal": current["nextPeriodStartLocal"],
                },
                "previous": {
                    "start": previous["start"].isoformat(),
                    "end": previous["end"].isoformat(),
                    "startLocal": previous["startLocal"],
                    "endLocal": previous["endLocal"],
                },
            },
            "sideEffects": "none",
        }
        if repository is None or not callable(reader):
            base["nextAction"] = (
                "restore the runtime database read model, then refresh the Automation cards"
            )
            base["denominatorStatement"] = "unavailable"
            return base
        try:
            values = reader(
                current_start=current["start"],
                current_end=current["end"],
                previous_start=previous["start"],
                previous_end=previous["end"],
            )
        except Exception:
            base["nextAction"] = "inspect the runtime database, then refresh the Automation cards"
            base["denominatorStatement"] = "unavailable"
            return base
        admitted = int(values.get("currentAdmitted", 0))
        previous_admitted = int(values.get("previousAdmitted", 0))
        terminal = int(values.get("currentTerminal", 0))
        completed = int(values.get("currentCompleted", 0))
        no_work = int(values.get("currentNoWork", 0))
        failed = int(values.get("currentFailed", 0))
        cancelled = int(values.get("currentCancelled", 0))
        uncertain = int(values.get("currentUncertain", 0))
        active = int(values.get("currentActive", 0))
        unavailable = int(values.get("currentUnavailable", 0))
        # Slice48 RO-4: the rate's denominator is the evaluated Task-flow
        # population (completed + failed), never the all-ended count.  The
        # latter stays available for the separate records/ended display.
        evaluated = int(values.get("currentEvaluated", completed + failed))
        base.update(
            {
                "available": True,
                "monthToDateAdmitted": admitted,
                "previousPeriodAdmitted": previous_admitted,
                "comparisonAvailable": previous_admitted > 0,
                "comparisonUnavailableReason": (
                    None if previous_admitted > 0 else "no_comparable_previous_period"
                ),
                "monthToDateTerminal": terminal,
                "monthToDateActive": active,
                "monthToDateUnavailable": unavailable,
                "evaluatedCount": evaluated,
                "monthToDateNoWork": no_work,
                "monthToDateFailed": failed,
                "monthToDateCancelled": cancelled,
                "monthToDateUncertain": uncertain,
                "denominatorStatement": (
                    "completed plus failed Task flow results in the current "
                    f"local month ({evaluated})"
                    if evaluated > 0
                    else "no completed or failed Task flow result in the current local month"
                ),
                "successRate": (completed / evaluated if evaluated > 0 else None),
                "completedCount": completed,
                "noWorkCount": no_work,
                "noWorkStatement": (
                    "no work means the completed Task had no admitted source or its "
                    "whole source population was excluded by recorded history; zero "
                    "successful files, all-failed/all-skipped work, unknown effects and "
                    "absent file results never prove no work"
                ),
            }
        )
        return base

    @classmethod
    def _read_query(cls, query_string: str, principal_id: str) -> dict[str, object]:
        """Bounded admitted-run record filters plus their principal-bound cursor.

        Every selector is one of the durable identities the shared run
        population exposes; an unknown or contradictory value is a rejected
        filter, never a silently different population.  A recovery attempt is a
        distinct admission with its own identity, so it appears as its own
        record and never replaces or duplicates the original.
        """

        values = parse_qs(query_string, keep_blank_values=True)
        if set(values).difference(cls._AUTOMATION_RUNS_QUERY_FIELDS) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError(
                "automation records query accepts limit, cursor, direction, definition, "
                "trigger, status, outcome, from, and to once"
            )
        limit = parse_bounded_limit(values.get("limit", ["20"])[0], "automation record")
        raw_direction = values.get("direction", ["next"])[0]
        if raw_direction not in {"next", "previous"}:
            raise ValueError("automation record direction is invalid")
        raw_definition = values.get("definition", [""])[0]
        definition_id = None if raw_definition in {"", "all"} else raw_definition
        if definition_id is not None and not RUN_DEFINITION_FILTER.fullmatch(definition_id):
            raise ValueError("automation record definition filter is invalid")
        raw_trigger = values.get("trigger", [""])[0]
        if raw_trigger in {"", "all"}:
            trigger = None
        elif raw_trigger in {item.value for item in OperationsRunTrigger}:
            trigger = raw_trigger
        else:
            raise ValueError("automation record trigger filter is invalid")
        raw_status = values.get("status", [""])[0]
        if raw_status in {"", "all"}:
            status = None
        elif raw_status in RUN_STATUS_FILTER_VALUES:
            status = raw_status
        else:
            raise ValueError("automation record status filter is invalid")
        raw_outcome = values.get("outcome", [""])[0]
        outcome = None if raw_outcome in {"", "all"} else raw_outcome
        if outcome is not None and outcome not in {
            "completed",
            "failed",
            "pending",
            "running",
            "waiting",
            "cancelled",
            "unknown",
        }:
            raise ValueError("automation record outcome filter is invalid")
        created_after = run_time_filter(values.get("from", [""])[0], "from")
        created_before = run_time_filter(values.get("to", [""])[0], "to")
        if created_after is not None and created_before is not None:
            if created_after > created_before:
                raise ValueError("automation record time window is inverted")
        scope = ";".join(
            (
                f"principal={principal_id}",
                "kind=automation-records",
                f"definition={definition_id or 'all'}",
                f"trigger={trigger or 'all'}",
                f"status={status or 'all'}",
                *((f"outcome={outcome}",) if outcome is not None else ()),
                f"from={created_after.isoformat() if created_after else ''}",
                f"to={created_before.isoformat() if created_before else ''}",
            )
        )
        raw_cursor = values.get("cursor", [""])[0]
        cursor = (
            decode_directional_cursor(raw_cursor, "operations_runs", expected_scope=scope)
            if raw_cursor
            else None
        )
        if cursor is not None and cursor.direction.value != raw_direction:
            raise ValueError("automation record direction does not match its cursor")
        return {
            "limit": limit,
            "direction": raw_direction,
            "definition_id": definition_id,
            "trigger": trigger,
            "status": status,
            "outcome": outcome,
            "created_after": created_after,
            "created_before": created_before,
            "cursor": cursor,
            "scope": scope,
        }

    def page(self, query_string: str, principal_id: str) -> dict[str, object] | None:
        """One bounded page of admitted Automation runs (RO-5 read model).

        The records read is the *shared* deduplicated run population restricted
        to runs with a durable Automation origin, so a linked Job→Task pair
        stays one identity with one count, a pre-Task failure stays visible and
        a definition that has since been renamed or removed still resolves
        through its admission-written identity.  Every row is read-only: no
        analysis, no admission, no Provider/Storage access and no authority.
        """

        repository = self._repository
        window_reader = getattr(repository, "operations_runs_window", None)
        if repository is None or not callable(window_reader):
            return None
        query = self._read_query(query_string, principal_id)
        # The mandatory original-Automation-admission population predicate: an
        # ordinary Files/CLI run, a standalone manual organize Task, a
        # preparation-only discovery/analysis, a rejected or blocked attempt and
        # a Task Center recovery follow-up are never Automation execution
        # records.  It is applied as a population predicate *before* the page
        # window, the filtered total, the status partitions and the metrics, so
        # no optional definition/trigger filter can accidentally widen it.
        arguments: dict[str, object] = {
            "limit": query["limit"],
            "status": query["status"],
            "created_after": query["created_after"],
            "created_before": query["created_before"],
            "definition_id": query["definition_id"],
            "trigger": query["trigger"],
            "automation_admissions": True,
            "record_evidence": True,
            "record_outcome": query["outcome"],
        }
        cursor = query["cursor"]
        if cursor is not None and cursor.direction is CursorDirection.PREVIOUS:
            window = window_reader(before=cursor.position, **arguments)
        else:
            window = window_reader(after=cursor.position if cursor else None, **arguments)
        page = window.page
        handling = self._handling_evidence(page)
        failure_evidence = self._failure_evidence(page)
        rows = [
            self._record_document(
                item,
                handling.get(item.run_id),
                failure_evidence.get(item.task_id) if item.task_id else None,
            )
            for item in page
        ]
        scope = query["scope"]
        return {
            "items": rows,
            "limit": query["limit"],
            "definition": query["definition_id"],
            "trigger": query["trigger"],
            "status": query["status"],
            "outcome": query["outcome"],
            "from": (query["created_after"].isoformat() if query["created_after"] else None),
            "to": (query["created_before"].isoformat() if query["created_before"] else None),
            "total": window.total,
            "statusCounts": window.status_counts,
            "truncated": bool(window.has_next),
            "population": ("admitted Automation runs deduplicated by explicit task linkage"),
            "historyBasis": (
                "definition/name/scope/version from the durable admission, never "
                "backfilled from the current Active configuration"
            ),
            "sideEffects": "none",
            "previous_cursor": run_page_cursor(
                page, bool(window.has_previous), CursorDirection.PREVIOUS, scope
            ),
            "next_cursor": run_page_cursor(
                page, bool(window.has_next), CursorDirection.NEXT, scope
            ),
        }

    def _handling_evidence(self, page) -> dict[str, dict]:
        """Durable follow-up evidence for one page of original runs.

        The read is batched per page and keyed by the run's own durable Task
        identity, so no unbounded scan happens.  An unavailable read is
        reported explicitly instead of being presented as "no follow-up".
        """

        repository = self._repository
        reader = getattr(repository, "automation_linked_handling", None)
        if not callable(reader):
            return {}
        task_ids = tuple(
            dict.fromkeys(item.task_id for item in page if getattr(item, "task_id", None))
        )
        if not task_ids:
            # Every run on this page is still pre-Task: there is nothing a
            # follow-up could link to, and "unhandled" is the honest state.
            return {}
        unavailable = {
            "state": "unavailable",
            "attempts": 0,
            "latestKind": None,
            "latestStatus": None,
            # An unavailable read proves nothing about coverage, so the counts
            # are explicitly absent-from-zero rather than a fabricated 0/0.
            "affectedItems": None,
            "resolvedItems": None,
            "unresolvedItems": None,
            "nextAction": (
                "the linked follow-up state could not be read; reload this record and, if it "
                "stays unavailable, inspect the exact Task Center run"
            ),
        }
        try:
            by_task = reader(task_ids)
        except Exception:
            # A failed read is never "no follow-up" and never "unhandled": the
            # operator must not be told there is nothing to handle when the
            # evidence simply could not be read.
            return {item.run_id: dict(unavailable) for item in page}
        if not isinstance(by_task, dict):
            return {item.run_id: dict(unavailable) for item in page}
        handling: dict[str, dict] = {}
        for item in page:
            if not item.task_id:
                # A pre-Task run genuinely has nothing a follow-up could link
                # to yet, so "unhandled" is the honest state.
                handling[item.run_id] = {
                    "state": "unhandled",
                    "attempts": 0,
                    "latestKind": None,
                    "latestStatus": None,
                    "affectedItems": 0,
                    "resolvedItems": 0,
                    "unresolvedItems": 0,
                    "nextAction": (
                        "open the exact Task Center run once this admission acquires its Task"
                    ),
                }
                continue
            evidence = by_task.get(item.task_id)
            handling[item.run_id] = evidence if isinstance(evidence, dict) else dict(unavailable)
        return handling

    def _failure_evidence(self, page) -> dict[str, dict]:
        """Batched concrete per-item failure evidence for this page's runs.

        A records read must tell the operator why an affected item failed and
        what is known about its effects, using the durable evidence that already
        exists on the linked Task's failed/partial items and their Results.  The
        read is batched per page and bounded, and an unavailable read stays
        explicitly unavailable rather than being published as "no failure".
        """

        repository = self._repository
        reader = getattr(repository, "automation_record_failure_evidence", None)
        if not callable(reader):
            return {}
        task_ids = tuple(
            dict.fromkeys(item.task_id for item in page if getattr(item, "task_id", None))
        )
        if not task_ids:
            return {}
        try:
            return reader(task_ids)
        except Exception:
            return {}

    def _record_document(
        self,
        overview,
        handling: dict | None = None,
        failure_evidence: dict | None = None,
    ) -> dict[str, object]:
        """One read-only Automation execution record with its exact next action.

        The record reports the *original* durable outcome, its real execution
        window, reached bound, item evidence, stage/reason and known effects,
        plus its separately linked follow-up handling state and the exact legal
        next action.  It never embeds a file-decision form, re-analysis,
        continue/cancel, retry command or recovery execution: after a
        durable formal organizing Task exists, all of that belongs to the exact
        native Task Center run.
        """

        document = operations_run_document(overview)
        task_center = (
            {"runId": overview.task_id, "path": f"/api/operations/runs/{overview.task_id}"}
            if overview.task_id
            else None
        )
        route = self._record_route(overview)
        document["recordId"] = overview.run_id
        document["origin"] = (
            {
                "kind": overview.origin_kind,
                "definitionId": overview.origin_definition_id,
                "definitionName": overview.origin_definition_name,
            }
            if overview.origin_definition_id
            else None
        )
        # The real execution window.  A pending/queued row has none, and
        # ``created_at``/``updated_at`` are never relabelled as execution start
        # or end.  A Task whose first automatic execution stage already ended
        # publishes that stage's own frozen window: the original run's real
        # start and end, never a later recovery's settlement time.
        evidence = overview.automation_record_evidence or {}
        document["executionStartedAt"] = evidence.get("record_started_at") or (
            overview.execution_started_at.isoformat()
            if overview.execution_started_at is not None
            else None
        )
        document["executionFinishedAt"] = evidence.get("record_finished_at") or (
            overview.execution_finished_at.isoformat()
            if overview.execution_finished_at is not None
            else None
        )
        document["historyContext"] = {
            "definitionId": overview.definition_id or overview.origin_definition_id,
            "definitionName": overview.origin_definition_name,
            "sourceScope": document.get("source_scope"),
            "trigger": overview.trigger.value,
            "scheduleId": overview.schedule_id,
            "recoveredFrom": None,
        }
        # The result envelope: the original outcome plus the durable item
        # evidence behind it.  A completed queue/admission row and a no-work
        # completion are explicitly distinguished from organizing success.
        document["result"] = {
            "status": overview.status.value,
            "organized": overview.organized_successfully,
            "noWork": overview.no_work_completion,
            "successItems": overview.organization_success_items,
            "uncertainSuccessItems": overview.uncertain_success_items,
            "reachedItemBound": overview.reached_item_bound,
            "admittedItemBound": overview.admitted_item_bound,
            "statement": self._result_statement(overview),
        }
        failure_stage = self._failure_stage(overview, failure_evidence)
        document["failureStage"] = failure_stage
        document["recordOutcome"] = automation_record_display(
            overview,
            failure_evidence,
            fallback_category=(
                str(failure_stage["category"])
                if failure_stage is not None and failure_stage.get("category")
                else None
            ),
        )
        document["nextAction"] = route["next_action"]
        # The separately linked follow-up handling state.  It never rewrites the
        # original outcome; a recovery attempt is not a new scheduled trigger and
        # a changed current Task status cannot prove recovery success.
        document["handling"] = handling or {
            # No linked follow-up is a truthful state, not a failed read: a
            # pre-Task admission simply has nothing a repair could attach to yet.
            "state": "unhandled",
            "attempts": 0,
            "latestKind": None,
            "latestStatus": None,
            "affectedItems": 0,
            "resolvedItems": 0,
            "unresolvedItems": 0,
            "nextAction": ("open the exact Task Center run once this admission acquires its Task"),
        }
        document["handoff"] = {
            # Ownership is determined by the durable formal-execution evidence,
            # never by the first media mutation and never by an absent Task
            # link alone.
            "ownership": route["ownership"],
            "formalExecution": route["formal_execution"],
            "durableState": route["durable_state"],
            "explanation": route["explanation"],
            "taskCenter": task_center,
            "definitionSettings": (
                f"/operations/automation/lifecycle/"
                f"{overview.definition_id or overview.origin_definition_id}"
                if (overview.definition_id or overview.origin_definition_id)
                else None
            ),
            "supportedCommand": route["supported_command"],
            "supportedCommandPath": route["supported_command_path"],
            "startAgainAllowed": False,
            "retryExplanation": route["retry_explanation"],
        }
        return document

    @staticmethod
    def _result_statement(overview) -> str:
        """One bounded, truthful statement of what this run's result means."""

        if overview.organized_successfully:
            return f"已整理 {overview.organization_success_items} 个条目" + (
                f"（另有 {overview.uncertain_success_items} 个条目效果不确定，不计为成功）"
                if overview.uncertain_success_items
                else ""
            )
        if overview.no_work_completion:
            status = overview.status.value
            if status == "completed":
                return "本次执行已完成，但没有产生已整理的条目（无工作完成）"
            return "本次执行尚未产生已整理的条目"
        if overview.status.value == "completed":
            # Slice 48 RO-4: a completed flow with zero proven success (all
            # failed/partial/skipped files) is neither no-work nor execution
            # failure — the file facts stay independently readable.
            return (
                f"本次已结束；已整理 {overview.organization_success_items} 个条目"
                + (
                    f"（另有 {overview.uncertain_success_items} 个条目效果不确定）"
                    if overview.uncertain_success_items
                    else ""
                )
                + "；逐项结果在任务中心查看"
            )
        if overview.uncertain_success_items:
            return (
                f"有 {overview.uncertain_success_items} 个条目效果不确定，"
                "不会被当作整理成功；请在任务中心核对已知效果"
            )
        if overview.status.value == "partial_success":
            return "部分条目已整理，其余条目有独立结果；请在任务中心查看逐项结果"
        if overview.status.value == "failed":
            return "本次执行失败；已受理的运行和逐项结果仍然保留，请在任务中心查看原因"
        if overview.status.value == "cancelled":
            return "本次执行已取消；已完成的效果保持不变，未执行的部分没有被重放"
        return "本次执行仍在进行或等待，逐项结果会在任务中心更新"

    def _failure_stage(
        self, overview, failure_evidence: dict | None = None
    ) -> dict[str, object] | None:
        """The bounded failure stage/reason of one record, or ``None``.

        Two truthful shapes exist:

        - a proven settled **pre-start** failure publishes the structured
          durable category and next action the Job itself recorded;
        - a **formal Task** failure publishes the concrete evidence that already
          exists on its failed/partial items and their Results: the bounded
          failure category/message, the durable stage, the per-item known or
          uncertain effects and the exact safe next action.

        No raw exception text is ever published, and admission completion is
        never a failure stage.  When the linked evidence cannot be read the
        record says so explicitly instead of silently showing no reason.
        """

        # A settled pre-start failure keeps its structured durable repair facts
        # for this explicit administrative handoff, even though Task Center
        # RO-4 does not treat it as a fifth attention type.
        if (
            not overview.task_id
            and overview.attention_failure_category
            and overview.attention_failure_next_action
            and overview.status.value == "failed"
        ):
            return {
                "stage": "before_formal_execution",
                "category": overview.attention_failure_category,
                "nextAction": overview.attention_failure_next_action,
                "statement": ("整理开始前失败：没有创建正式整理任务，也没有产生媒体效果"),
                # Publish the same closed shape as every other failure stage:
                # there are no items or effects, and the read is available.  A
                # strict Web consumer can therefore render this durable
                # pre-start fact instead of rejecting the whole records page.
                "items": [],
                "effects": {"none": 0, "known": 0, "uncertain": 0, "partial": 0},
                "itemsTruncated": False,
                "unavailable": False,
            }
        if overview.status.value not in {"failed", "partial_success"}:
            return None
        if not overview.task_id:
            return None
        items = (failure_evidence or {}).get("items") or []
        # ``bounded_failure_document`` decodes this backend's own envelope and
        # otherwise classifies the persisted value into the same closed set, so
        # a legacy or adapter-written error column never surfaces raw text.
        decoded = [
            (value, bounded_failure_document(value.get("error")) if value.get("error") else None)
            for value in items
            if isinstance(value, dict)
        ]
        explained = [(value, document) for value, document in decoded if document is not None]
        lead = next((document for _value, document in explained if document), None)
        stage_values = [
            str(value["stage"])
            for value, _document in decoded
            if value.get("stage") not in {None, ""}
        ]
        stage = (
            f"{overview.current_stage}_stage"
            if overview.current_stage
            else (f"{stage_values[0]}_stage" if stage_values else "linked_task_stage")
        )
        if not items:
            # A Task that failed before producing an item can still carry the
            # bounded structured evidence of that stage.  Publish it through the
            # same closed failure shape instead of claiming the reason is
            # unreadable.
            task = self._repository.get_task(overview.task_id)
            task_failure = (
                bounded_failure_document(task.error) if task is not None and task.error else None
            )
            if task_failure is not None:
                return {
                    "stage": stage,
                    "category": task_failure.get("category"),
                    "nextAction": task_failure.get("nextAction"),
                    "statement": task_failure.get("message")
                    or "正式整理任务在产生逐项结果前失败；已完成的效果保持不变",
                    "unavailable": False,
                    "items": [],
                    "effects": {"none": 0, "known": 0, "uncertain": 0, "partial": 0},
                    "itemsTruncated": False,
                }
            # The same closed shape as an inspectable failure, with every
            # count explicitly absent-from-zero: a Web consumer must not have to
            # guess which keys a partially-unavailable document carries.
            return {
                "stage": stage,
                "category": None,
                "nextAction": None,
                "statement": (
                    "正式整理任务已经存在，但持久化的逐项失败原因当前不可读；"
                    "请在任务中心核对该运行的条目证据"
                ),
                "unavailable": True,
                "items": [],
                "effects": {"none": 0, "known": 0, "uncertain": 0, "partial": 0},
                "itemsTruncated": False,
            }
        # The effect partition covers the whole durable failed/partial item
        # population (the repository computes it separately from the bounded
        # sample), so a count is never silently the sample size.
        raw_effects = (failure_evidence or {}).get("effects") or {}
        effects = {
            key: int(raw_effects.get(key) or 0) for key in ("none", "known", "uncertain", "partial")
        }
        item_documents = [
            {
                "itemId": value.get("itemId"),
                "status": value.get("status"),
                "stage": value.get("stage"),
                "destination": value.get("destination"),
                "category": (document or {}).get("category"),
                "message": (document or {}).get("message"),
                "durableState": (document or {}).get("durableState"),
                "sideEffects": (document or {}).get("sideEffects"),
                "retrySafe": (document or {}).get("retrySafe"),
                "nextAction": (document or {}).get("nextAction"),
                "effectCertainty": value.get("effectCertainty"),
                # Whether this entry is the durable failed/partial Result (its
                # own status and effect certainty) or the current TaskItem
                # fallback, which exists only because no such Result does.
                "statusSource": value.get("statusSource"),
            }
            for value, document in decoded
        ]
        affected = (failure_evidence or {}).get("failedItems") or 0
        affected += (failure_evidence or {}).get("partialItems") or 0
        affected = affected or len(items)
        statement = (
            f"正式整理任务中有 {affected} 个条目失败或部分完成，原因与已知效果已记录"
            if lead is None
            else f"正式整理任务中有 {affected} 个条目失败或部分完成：{lead['message']}"
        )
        return {
            "stage": stage,
            "category": (lead or {}).get("category"),
            "nextAction": (lead or {}).get("nextAction"),
            "statement": statement,
            "items": item_documents,
            "effects": effects,
            "itemsTruncated": bool((failure_evidence or {}).get("truncated")),
            "unavailable": False,
        }

    @staticmethod
    def _record_route(overview) -> dict[str, object]:
        """Classify one record's recovery ownership from durable evidence only.

        Three disjoint cases are published:

        - ``task_center``: a formal organizing Task exists (including one that
          failed during scanning/recognition/metadata/planning before any
          mutation).  Every execution/recovery command belongs to that Task.
        - ``prestart_repair``: a proven settled pre-start failure with a stable
          failure category and next action, no Task and no claimed/queued work.
          Only the existing supported definition command may be used again, and
          only after the command owner revalidates the current context.
        - ``reconcile``: an ambiguous handoff or unknown effect.  The operator
          must reconcile/investigate before any further command; no start-again
          retry is offered.
        """

        has_task = overview.task_id is not None
        if has_task:
            return {
                "ownership": "task_center",
                "formal_execution": True,
                "durable_state": "formal_execution_exists",
                "explanation": (
                    "a durable organizing Task exists for this run; its plan, per-item "
                    "results and every recovery command belong to that exact Task Center run"
                ),
                "supported_command": None,
                "supported_command_path": None,
                "next_action": {
                    "kind": "task-center-run",
                    "runId": overview.task_id,
                    "statement": ("在一次正式整理任务中选择安全动作，例如重新分析、继续或恢复条目"),
                },
                "retry_explanation": (
                    "Task Center owns recovery for this run; successful or uncertain "
                    "effects are never replayed from Automation"
                ),
            }
        status = overview.status.value
        if status in {"pending", "running", "waiting"}:
            return {
                "ownership": "reconcile",
                "formal_execution": False,
                "durable_state": "attempt_in_progress",
                "explanation": (
                    "this admission is still queued, claimed or running; it is not a "
                    "settled pre-start failure and no second attempt may be started"
                ),
                "supported_command": None,
                "supported_command_path": None,
                "next_action": {
                    "kind": "wait",
                    "statement": "等待这次执行结束，再重新读取该记录；当前不能再次发起",
                },
                "retry_explanation": (
                    "wait for this attempt to settle; a settled record can then be "
                    "reconciled and, if provably pre-start, re-run deliberately"
                ),
            }
        if (
            status == "failed"
            and not has_task
            and overview.attention_failure_category
            and overview.attention_failure_next_action
        ):
            definition_id = overview.definition_id or overview.origin_definition_id
            command = "run-once" if overview.origin_definition_id else "scheduled-evaluation"
            return {
                "ownership": "prestart_repair",
                "formal_execution": False,
                "durable_state": "settled_before_formal_execution",
                "explanation": (
                    "this admission failed before any formal organizing execution or "
                    "media effect; repair the stated prerequisite, then deliberately "
                    "start a new run from the definition"
                ),
                "supported_command": command,
                "supported_command_path": (
                    f"/operations/automation/lifecycle/{definition_id}" if definition_id else None
                ),
                "definition_settings": definition_id,
                "next_action": {
                    "kind": "repair-prerequisite",
                    "definitionId": definition_id,
                    "category": overview.attention_failure_category,
                    "statement": (
                        overview.attention_failure_next_action
                        or "修复失败阶段指出的前置条件，再显式重新发起一次"
                    ),
                },
                "retry_explanation": (
                    "the existing supported definition command may be used again after "
                    "the prerequisite is repaired and the current scope, pins and "
                    "authority are revalidated; this record stays as the historical fact"
                ),
            }
        return {
            "ownership": "reconcile",
            "formal_execution": False,
            "durable_state": "handoff_uncertain",
            "explanation": (
                "no durable Task proves a formal execution, but the handoff or its "
                "effects cannot be proven absent; investigate before any command"
            ),
            "supported_command": None,
            "supported_command_path": None,
            "next_action": {
                "kind": "investigate",
                "statement": (
                    "先核对这次执行的持久证据（是否有正式任务或已知媒体效果），确认之前不要重试"
                ),
            },
            "retry_explanation": (
                "start-again is refused while the handoff is ambiguous; reconcile the "
                "durable evidence first and preserve this record"
            ),
        }
