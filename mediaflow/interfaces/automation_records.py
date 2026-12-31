"""Read-only Automation record and metric documents for the HTTP interface."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

from mediaflow.domain.operations_run import (
    OperationsRunTrigger,
)
from mediaflow.interfaces.operations_runs import (
    RUN_DEFINITION_FILTER,
    RUN_STATUS_FILTER_VALUES,
    run_page_cursor,
    run_time_filter,
)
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
        """One bounded, read-only page of original Automation executions."""

        window_reader = getattr(self._repository, "automation_records_window", None)
        if not callable(window_reader):
            return None
        query = self._read_query(query_string, principal_id)
        arguments: dict[str, object] = {
            "limit": query["limit"],
            "status": query["status"],
            "created_after": query["created_after"],
            "created_before": query["created_before"],
            "definition_id": query["definition_id"],
            "trigger": query["trigger"],
            "outcome": query["outcome"],
        }
        cursor = query["cursor"]
        if cursor is not None and cursor.direction is CursorDirection.PREVIOUS:
            window = window_reader(before=cursor.position, **arguments)
        else:
            window = window_reader(after=cursor.position if cursor else None, **arguments)
        page = window.page
        scope = query["scope"]
        return {
            "items": [self._record_document(item) for item in page],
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
                "definition identity from the durable admission, never "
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

    @staticmethod
    def _record_document(record) -> dict[str, object]:
        return {
            "recordId": record.run_id,
            "definitionId": record.definition_id,
            "definitionName": record.definition_name,
            "trigger": record.trigger,
            "executionStartedAt": record.started_at,
            "executionFinishedAt": record.finished_at,
            "totalItems": record.total_items,
            "recordOutcome": {
                "status": record.status,
                "noWork": record.no_work,
                "successItems": record.success_items,
            },
        }
