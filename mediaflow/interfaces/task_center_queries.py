"""HTTP query and cursor scopes for Task Center lists and detail pages."""

from __future__ import annotations

from datetime import datetime
from urllib.parse import parse_qs

from mediaflow.domain.operations_run import (
    RECOVERY_PROBLEM_TYPES,
    RUN_DISPOSITIONS,
    RUN_RECORD_KINDS,
    OperationsRunTrigger,
    OperationsRunView,
)
from mediaflow.interfaces.operations_runs import (
    RUN_DEFINITION_FILTER,
    RUN_STATUS_FILTER_VALUES,
    TASK_COMMAND_FILTER,
    run_time_filter,
)
from mediaflow.interfaces.pagination import (
    CursorDirection,
    DecodedCursor,
    decode_directional_cursor,
    encode_cursor,
    parse_bounded_limit,
)


def problem_files_query(environ: dict, principal_id: str) -> dict[str, object]:
    """Bounded aggregate problem-file filters plus the cursor scope."""

    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"limit", "cursor", "problem", "from", "to"}
    if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
        raise ValueError("problem file query accepts limit, cursor, problem, from, and to once")
    limit = parse_bounded_limit(values.get("limit", ["20"])[0], "problem file")
    raw_problem = values.get("problem", [""])[0]
    if raw_problem in {"", "all"}:
        problem_type = None
    elif raw_problem in set(RECOVERY_PROBLEM_TYPES):
        problem_type = raw_problem
    else:
        raise ValueError("problem file type is invalid")
    created_after = run_time_filter(values.get("from", [""])[0], "from")
    created_before = run_time_filter(values.get("to", [""])[0], "to")
    scope = ";".join(
        (
            f"principal={principal_id}",
            f"problem={problem_type or 'all'}",
            f"from={created_after.isoformat() if created_after else ''}",
            f"to={created_before.isoformat() if created_before else ''}",
        )
    )
    raw_cursor = values.get("cursor")
    cursor = (
        decode_directional_cursor(
            raw_cursor[0],
            "operations_problem_files",
            expected_scope=scope,
        )
        if raw_cursor and raw_cursor[0]
        else None
    )
    return {
        "limit": limit,
        "problem": problem_type,
        "created_after": created_after,
        "created_before": created_before,
        "cursor": cursor,
        "scope": scope,
    }


def problem_file_page_cursor(
    page: tuple,
    available: bool,
    direction: CursorDirection,
    scope: str,
) -> str | None:
    if not available or not page:
        return None
    record = page[0] if direction is CursorDirection.PREVIOUS else page[-1]
    return encode_cursor(
        "operations_problem_files",
        record.created_at,
        record.cursor_id,
        direction,
        scope=scope,
    )


def operations_runs_query(environ: dict, principal_id: str) -> dict[str, object]:
    """Bounded inventory filter state plus its filter-bound cursor.

    The submitted filters, the cursor kind and the principal identity are
    part of the cursor scope, so a cursor minted for one filter state or
    one principal is refused as soon as either differs: no cross-principal
    or cross-filter cursor replay.
    """

    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {
        "limit",
        "cursor",
        "status",
        "command",
        "q",
        "from",
        "to",
        "attention",
        "view",
        "problem",
        "source",
        "definition",
        "trigger",
    }
    if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
        raise ValueError(
            "operations runs query accepts limit, cursor, status, command, q, from, to, "
            "attention, view, problem, source, definition, and trigger once"
        )
    limit = parse_bounded_limit(values.get("limit", ["50"])[0], "run")
    raw_view = values.get("view", ["all"])[0]
    if raw_view in {"", "all"}:
        view = None
    elif raw_view in {item.value for item in OperationsRunView}:
        view = raw_view
    else:
        # A retired view (the former fifth Failure Recovery page) is a
        # rejected filter, never a silently different population: the old
        # deep link cannot resurrect a failure-recovery list.
        raise ValueError("operations run view filter is invalid")
    raw_problem = values.get("problem", [""])[0]
    if raw_problem in {"", "all"}:
        problem_type = None
    elif raw_problem in set(RECOVERY_PROBLEM_TYPES):
        problem_type = raw_problem
    else:
        # Only the four business problem types are filterable.  A technical
        # failure is read-only history in All/Ended, never a fifth problem
        # filter.
        raise ValueError("operations run problem filter is invalid")
    if view in RECOVERY_PROBLEM_TYPES and problem_type is not None and problem_type != view:
        # A recovery view already owns its problem type; a contradicting
        # explicit problem is a rejected filter, never a silently
        # different population.
        raise ValueError("operations run problem filter contradicts the view")
    raw_status = values.get("status", [""])[0]
    if raw_status in {"", "all"}:
        status = None
    elif raw_status in RUN_STATUS_FILTER_VALUES:
        status = raw_status
    else:
        raise ValueError("operations run status filter is invalid")
    raw_attention = values.get("attention", [""])[0]
    if raw_attention in {"", "all", "false", "no"}:
        attention = False
    elif raw_attention in {"true", "yes"}:
        attention = True
    else:
        raise ValueError("operations run attention filter is invalid")
    # A recovery view always applies its own problem filter server-side;
    # the standalone `problem` parameter lets the operator narrow a
    # lifecycle view without inventing a client-side filter.
    if view in RECOVERY_PROBLEM_TYPES:
        problem_type = view
    raw_source = values.get("source", [""])[0]
    source = None if raw_source in {"", "all"} else raw_source
    if source is not None and (
        len(source) > 512
        or source != source.strip()
        or any(ord(character) < 32 or ord(character) == 127 for character in source)
    ):
        raise ValueError("operations run source filter is invalid")
    raw_command = values.get("command", [""])[0]
    command = None if raw_command in {"", "all"} else raw_command
    if command is not None and not TASK_COMMAND_FILTER.fullmatch(command):
        raise ValueError("operations run command filter is invalid")
    raw_search = values.get("q", [""])[0].strip()
    if len(raw_search) > 128:
        raise ValueError("operations run search text is too long")
    search = raw_search or None
    # The Automation execution-record selectors bind the admission-written
    # definition identity and the derived trigger.  Both are optional, so
    # the existing Operations list keeps its exact population when neither
    # is submitted.
    raw_definition = values.get("definition", [""])[0]
    definition_id = None if raw_definition in {"", "all"} else raw_definition
    if definition_id is not None and not RUN_DEFINITION_FILTER.fullmatch(definition_id):
        raise ValueError("operations run definition filter is invalid")
    raw_trigger = values.get("trigger", [""])[0]
    if raw_trigger in {"", "all"}:
        trigger = None
    elif raw_trigger in {item.value for item in OperationsRunTrigger}:
        trigger = raw_trigger
    else:
        raise ValueError("operations run trigger filter is invalid")
    created_after = run_time_filter(values.get("from", [""])[0], "from")
    created_before = run_time_filter(values.get("to", [""])[0], "to")
    scope = _operations_runs_scope(
        principal_id=principal_id,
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
    )
    raw_cursor = values.get("cursor")
    cursor = (
        decode_directional_cursor(
            raw_cursor[0],
            "operations_runs",
            expected_scope=scope,
        )
        if raw_cursor and raw_cursor[0]
        else None
    )
    return {
        "limit": limit,
        "cursor": cursor,
        "status": status,
        "command": command,
        "search": search,
        "attention": attention,
        "view": view,
        "problem": problem_type,
        "source": source,
        "definition_id": definition_id,
        "trigger": trigger,
        "created_after": created_after,
        "created_before": created_before,
        "scope": scope,
    }


def _operations_runs_scope(
    *,
    principal_id: str,
    status: str | None,
    command: str | None,
    search: str | None,
    created_after: datetime | None,
    created_before: datetime | None,
    attention: bool = False,
    view: str | None = None,
    problem_type: str | None = None,
    source: str | None = None,
    definition_id: str | None = None,
    trigger: str | None = None,
) -> str:
    """Deterministic cursor scope binding filters and the reading principal.

    The principal identity is part of the digested scope, so a cursor
    minted by one API principal is refused for another: a cross-principal
    replay recovers as an invalid cursor, never as a silently different
    page.  The digest hides the identity from the cursor payload itself.
    Every submitted population filter — including the overlapping
    attention facet, the selected view and the recovery problem type — is
    bound the same way, so a cursor minted for one filter state is refused
    as soon as any filter differs.
    """

    parts = [
        f"principal={principal_id}",
        f"status={status or 'all'}",
        f"attention={'true' if attention else 'false'}",
        f"view={view or 'all'}",
        f"problem={problem_type or 'all'}",
        f"source={source or 'all'}",
        f"command={command or 'all'}",
        f"q={search or ''}",
        f"from={created_after.isoformat() if created_after else ''}",
        f"to={created_before.isoformat() if created_before else ''}",
    ]
    # The Automation execution-record selectors are appended only when they
    # are actually submitted.  A cursor minted without them therefore never
    # matches a read that submits one, and a cursor minted with a specific
    # definition/trigger never matches any other value — while the existing
    # unfiltered/already-supported scopes keep their exact historical form.
    if definition_id is not None:
        parts.append(f"definition={definition_id}")
    if trigger is not None:
        parts.append(f"trigger={trigger}")
    return ";".join(parts)


def _run_items_scope(principal_id: str, overview, disposition: str | None) -> str:
    """Deterministic cursor scope binding principal, run/task and filter."""

    return (
        f"principal={principal_id};run={overview.run_id};"
        f"task={overview.task_id or '-'};status={disposition or 'all'}"
    )


def _run_problem_items_scope(principal_id: str, overview, problem: str) -> str:
    """Deterministic cursor scope for one problem-type file list."""

    return (
        f"principal={principal_id};run={overview.run_id};"
        f"task={overview.task_id or '-'};problem={problem}"
    )


def run_problem_items_query(
    environ: dict, principal_id: str, overview
) -> tuple[int, str, DecodedCursor | None, str]:
    """Bounded problem-file page state plus its filter-bound cursor."""

    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"limit", "cursor", "problem"}
    if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
        raise ValueError("run problem item query accepts limit, cursor, and problem once")
    limit = parse_bounded_limit(values.get("limit", ["20"])[0], "run problem item")
    problem = values.get("problem", [""])[0]
    if problem not in RECOVERY_PROBLEM_TYPES:
        raise ValueError("run problem item type is invalid")
    scope = _run_problem_items_scope(principal_id, overview, problem)
    raw_cursor = values.get("cursor")
    cursor = (
        decode_directional_cursor(raw_cursor[0], "run_problem_items", expected_scope=scope)
        if raw_cursor and raw_cursor[0]
        else None
    )
    return limit, problem, cursor, scope


def _run_records_scope(principal_id: str, overview, kind: str | None) -> str:
    """Deterministic cursor scope binding principal, run/task/job and kind."""

    return (
        f"principal={principal_id};run={overview.run_id};"
        f"task={overview.task_id or '-'};kind={kind or 'all'}"
    )


def run_items_query(
    environ: dict, principal_id: str, overview
) -> tuple[int, str | None, DecodedCursor | None, str]:
    """Bounded item-page state plus its filter-bound cursor (AC-T3).

    The submitted disposition filter, the exact run/task identity and the
    reading principal are part of the cursor scope: a cursor minted for
    another run, another filter state or another principal is refused as
    soon as any of them differs.
    """

    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"limit", "cursor", "status"}
    if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
        raise ValueError("run item query accepts limit, cursor, and status once")
    limit = parse_bounded_limit(values.get("limit", ["20"])[0], "run item")
    raw_status = values.get("status", [""])[0]
    if raw_status in {"", "all"}:
        disposition = None
    elif raw_status in set(RUN_DISPOSITIONS):
        disposition = raw_status
    else:
        raise ValueError("run item status filter is invalid")
    scope = _run_items_scope(principal_id, overview, disposition)
    raw_cursor = values.get("cursor")
    cursor = (
        decode_directional_cursor(raw_cursor[0], "run_items", expected_scope=scope)
        if raw_cursor and raw_cursor[0]
        else None
    )
    return limit, disposition, cursor, scope


def run_records_query(
    environ: dict, principal_id: str, overview
) -> tuple[int, str | None, DecodedCursor | None, str]:
    """Bounded record-page state plus its kind-filter-bound cursor."""

    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"limit", "cursor", "kind"}
    if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
        raise ValueError("run record query accepts limit, cursor, and kind once")
    limit = parse_bounded_limit(values.get("limit", ["20"])[0], "run record")
    raw_kind = values.get("kind", [""])[0]
    if raw_kind in {"", "all"}:
        kind = None
    elif raw_kind in set(RUN_RECORD_KINDS):
        kind = raw_kind
    else:
        raise ValueError("run record kind filter is invalid")
    scope = _run_records_scope(principal_id, overview, kind)
    raw_cursor = values.get("cursor")
    cursor = (
        decode_directional_cursor(raw_cursor[0], "run_records", expected_scope=scope)
        if raw_cursor and raw_cursor[0]
        else None
    )
    return limit, kind, cursor, scope
