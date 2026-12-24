"""Shared HTTP filters and response fields for the Operations run population."""

from __future__ import annotations

import re
from datetime import datetime, timedelta

from mediaflow.domain.operations_run import (
    OperationsRunStatus,
)
from mediaflow.interfaces.pagination import (
    CursorDirection,
    encode_cursor,
)

TASK_COMMAND_FILTER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}")
RUN_DEFINITION_FILTER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}")
RUN_STATUS_FILTER_VALUES = frozenset(value.value for value in OperationsRunStatus)


_RUNS_TIME_FILTER = re.compile(r"\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|\+00:00)?)?")


def run_time_filter(raw: str, field: str) -> datetime | None:
    """Parse one bounded creation-time boundary.

    Only UTC ISO-8601 forms are accepted; anything else is a rejected
    filter value rather than an ignored one, so a silent filter mismatch
    can never look like an empty population.
    """

    if raw in {"", "all"}:
        return None
    # parse_qs has already decoded the query string, so a literal "+"
    # arrived as a space; restore the UTC designator before validating.
    raw = raw.replace(" 00:00", "+00:00").replace(" ", "+")
    if not _RUNS_TIME_FILTER.fullmatch(raw):
        raise ValueError(f"operations run {field} filter is invalid")
    normalized = raw.replace("Z", "+00:00")
    if "T" not in normalized:
        normalized = normalized.replace("+00:00", "") + "T00:00:00+00:00"
    elif not normalized.endswith("+00:00"):
        normalized += "+00:00"
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError as error:
        raise ValueError(f"operations run {field} filter is invalid") from error
    if parsed.utcoffset() != timedelta(0):
        raise ValueError(f"operations run {field} filter must use UTC")
    return parsed


def run_page_cursor(
    page: tuple,
    available: bool,
    direction: CursorDirection,
    scope: str,
) -> str | None:
    if not available or not page:
        return None
    record = page[0] if direction is CursorDirection.PREVIOUS else page[-1]
    return encode_cursor(
        "operations_runs",
        record.created_at,
        record.run_id,
        direction,
        scope=scope,
    )
