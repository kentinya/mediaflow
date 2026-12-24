"""HTTP task lists, detail and cooperative cancellation."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.manual_organize_execution import ManualOrganizeExecutionService
from mediaflow.application.operations_lifecycle import (
    TaskLifecycleService,
    bounded_failure_document,
    bounded_identity_path,
    require_cancellable,
    task_item_operator_document,
    task_operator_document,
    task_result_operator_document,
)
from mediaflow.application.processing_checkpoint import ProcessingCheckpointService
from mediaflow.domain.manual_safety import redact_manual_text, redact_manual_value
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.task_persistence import PersistentTaskRepository, PersistentTaskStatus
from mediaflow.interfaces.api_http import (
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.operations_runs import TASK_COMMAND_FILTER
from mediaflow.interfaces.operator_documents import (
    operator_record_value,
    task_lifecycle_for_principal,
)
from mediaflow.interfaces.pagination import (
    CursorDirection,
    DecodedCursor,
    decode_directional_cursor,
    list_page,
    page_cursor,
    page_window,
    parse_bounded_limit,
)


class TaskRoutes:
    def __init__(
        self,
        *,
        repository: PersistentTaskRepository,
        checkpoints: ProcessingCheckpointService,
        manual_execution: ManualOrganizeExecutionService | None,
        runtime_snapshot_validator: Callable[[str, str], None] | None,
    ) -> None:
        self._repository = repository
        self._checkpoint_service = checkpoints
        self._manual_execution = manual_execution
        self._runtime_snapshot_validator = runtime_snapshot_validator

    def dispatch(
        self,
        path: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        *,
        bounded: bool,
    ) -> list[bytes] | None:
        if method == "GET":
            if not path:
                return self._list(environ, start_response, principal, bounded)
            if len(path) == 1:
                return self._detail(environ, start_response, principal, path[0], bounded)
        if method == "POST" and len(path) == 2 and path[1] == "cancel":
            return self._cancel(environ, start_response, principal, path[0])
        return None

    def _list(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        bounded: bool,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        task_status, task_command, limit, cursor = _task_collection_query(environ)
        scope = _collection_scope(task_status.value if task_status else None, task_command)
        values = list_page(
            lambda **kwargs: self._repository.list_tasks(
                status=task_status.value if task_status else None,
                command=task_command,
                **kwargs,
            ),
            limit,
            cursor,
        )
        page, has_previous, has_next = page_window(values, limit, cursor)
        return json_response(
            start_response,
            200,
            {
                "items": [_task_document(item, bounded=bounded) for item in page],
                "limit": limit,
                "status": task_status.value if task_status else None,
                "command": task_command,
                "truncated": has_next,
                "previous_cursor": page_cursor(
                    "tasks",
                    page,
                    has_previous,
                    CursorDirection.PREVIOUS,
                    scope=scope,
                ),
                "next_cursor": page_cursor(
                    "tasks", page, has_next, CursorDirection.NEXT, scope=scope
                ),
            },
        )

    def _detail(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        task_id: str,
        bounded: bool,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        item_limit, result_limit, item_cursor, result_cursor = _task_detail_page(environ)
        task = self._repository.get_task(task_id)
        if task is None:
            raise LookupError(f"task {task_id!r} was not found")
        items = list_page(
            lambda **kwargs: self._repository.list_items(task.task_id, **kwargs),
            item_limit,
            item_cursor,
        )
        results = list_page(
            lambda **kwargs: self._repository.list_results(task.task_id, **kwargs),
            result_limit,
            result_cursor,
        )
        item_page, has_previous_items, has_next_items = page_window(items, item_limit, item_cursor)
        result_page, has_previous_results, has_next_results = page_window(
            results, result_limit, result_cursor
        )
        checkpoint_items = []
        for item in item_page:
            checkpoint_items.append(
                _task_item_document(
                    item,
                    bounded=bounded,
                    checkpoint=self._checkpoint_service.summary(item.item_id, task_id=task.task_id),
                )
            )
        manual_discovery = (
            self._manual_execution.discovery_for_task(task.task_id)
            if self._manual_execution is not None
            else None
        )
        return json_response(
            start_response,
            200,
            {
                **_task_document(task, bounded=bounded),
                "items": checkpoint_items,
                "results": [_task_result_document(item, bounded=bounded) for item in result_page],
                "manualExecutionDiscovery": manual_discovery,
                "item_limit": item_limit,
                "result_limit": result_limit,
                "items_truncated": has_next_items,
                "results_truncated": has_next_results,
                "previous_item_cursor": page_cursor(
                    "task_items", item_page, has_previous_items, CursorDirection.PREVIOUS
                ),
                "previous_result_cursor": page_cursor(
                    "task_results",
                    result_page,
                    has_previous_results,
                    CursorDirection.PREVIOUS,
                ),
                "next_item_cursor": page_cursor(
                    "task_items", item_page, has_next_items, CursorDirection.NEXT
                ),
                "next_result_cursor": page_cursor(
                    "task_results", result_page, has_next_results, CursorDirection.NEXT
                ),
                "lifecycle": redact_manual_value(
                    task_lifecycle_for_principal(
                        TaskLifecycleService(
                            self._repository,
                            snapshot_validator=(self._runtime_snapshot_validator),
                            mutation_authority=None,
                        ),
                        task,
                        principal,
                        results=tuple(result_page),
                        # Effect certainty is claimed only from a view that
                        # provably holds every durable Result.
                        results_complete=result_cursor is None and not has_next_results,
                    )
                ),
            },
        )

    def _cancel(
        self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal, task_id: str
    ) -> list[bytes]:
        # Cooperative Task cancellation.  It keeps its safe boundary; a
        # four-type problem continues through its own decision journey.
        require_permission(principal, ApiPermission.CANCEL_JOB)
        require_empty_query(environ, "Task cancel")
        expected_version = _control_version(environ, "Task cancel control")
        service = TaskLifecycleService(
            self._repository,
            snapshot_validator=self._runtime_snapshot_validator,
            mutation_authority=None,
        )
        task = service.require(task_id)
        require_cancellable(task)
        task = service.cancel(task_id, expected_version=expected_version)
        lifecycle = task_lifecycle_for_principal(
            service, task, principal, results=service.results(task.task_id)
        )
        return json_response(
            start_response,
            200,
            {
                "action": "cancel",
                "taskId": task.task_id,
                "task": task_operator_document(task),
                "lifecycle": lifecycle,
                "durableOutcome": next(
                    (
                        item["durableOutcome"]
                        for item in lifecycle["actions"]
                        if item["action"] == "cancel"
                    ),
                    None,
                ),
                "sideEffects": "none",
                "retrySafe": False,
                "nextAction": lifecycle["nextAction"],
            },
        )


_HIDDEN_DOCUMENT_FIELDS = frozenset(
    {
        "claim_token",
        "scope_path",
        "source_scope",
        "definition_fingerprint",
        "source_fingerprint",
        "source_occurrence_id",
        # The exact file-lock owner generation is an execution fence, not an
        # operator value: it must never appear in a Files/Operations document.
        "lock_owner_token",
    }
)


def _collection_scope(status: str | None, command: str | None) -> str:
    """Deterministic cursor scope binding the submitted collection filters."""

    return f"status={status or 'all'};command={command or 'all'}"


def _control_version(environ: dict, resource: str) -> str | None:
    """Read the optional optimistic-concurrency body of a lifecycle control.

    An empty body keeps the pre-existing cancellation contract working.
    When a body is supplied it must carry exactly the version the operator
    read, so a control submitted against a state that has already changed is
    rejected before any durable transition.
    """

    raw_length = str(environ.get("CONTENT_LENGTH", "")).strip()
    if not raw_length:
        return None
    try:
        length = int(raw_length)
    except ValueError as error:
        raise ValueError("invalid Content-Length") from error
    if length == 0:
        return None
    document = read_json_object(environ)
    if set(document) != {"expectedUpdatedAt"}:
        raise ValueError(f"{resource} accepts only expectedUpdatedAt")
    expected = document["expectedUpdatedAt"]
    if (
        not isinstance(expected, str)
        or not expected.strip()
        or len(expected) > 128
        or not expected.isascii()
    ):
        raise ValueError("expectedUpdatedAt must be the version read by the operator")
    return expected


def _task_collection_query(
    environ: dict,
) -> tuple[PersistentTaskStatus | None, str | None, int, DecodedCursor | None]:
    """Bounded Task collection filter state plus its filter-bound cursor.

    The submitted filters are part of the cursor scope, so a cursor minted
    for one filter state is rejected as soon as the submitted status or
    command differs, and a cursor minted without filters is rejected when
    filters are submitted.
    """

    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    if set(values).difference({"limit", "cursor", "status", "command"}) or any(
        len(value) != 1 for value in values.values()
    ):
        raise ValueError("task query accepts limit, cursor, status, and command once")
    limit = parse_bounded_limit(values.get("limit", ["100"])[0], "task")
    raw_status = values.get("status", ["all"])[0]
    if raw_status in {"", "all"}:
        status = None
    else:
        try:
            status = PersistentTaskStatus(raw_status)
        except ValueError as error:
            raise ValueError("task status is invalid") from error
    raw_command = values.get("command", [""])[0]
    command = None if raw_command in {"", "all"} else raw_command
    if command is not None and not TASK_COMMAND_FILTER.fullmatch(command):
        raise ValueError("task command filter is invalid")
    scope = _collection_scope(status.value if status else None, command)
    raw_cursor = values.get("cursor")
    cursor = (
        decode_directional_cursor(
            raw_cursor[0],
            "tasks",
            expected_scope=scope,
            # Without a submitted filter the collection keeps the
            # pre-existing unfiltered cursor contract.
            scope_optional=status is None and command is None,
        )
        if raw_cursor
        else None
    )
    return status, command, limit, cursor


def _task_detail_page(
    environ: dict,
) -> tuple[int, int, DecodedCursor | None, DecodedCursor | None]:
    values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"itemLimit", "resultLimit", "itemCursor", "resultCursor"}
    if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
        raise ValueError("task detail query fields must be supported and specified once")
    raw_item_cursor = values.get("itemCursor")
    raw_result_cursor = values.get("resultCursor")
    return (
        parse_bounded_limit(values.get("itemLimit", ["100"])[0], "task item"),
        parse_bounded_limit(values.get("resultLimit", ["100"])[0], "task result"),
        decode_directional_cursor(raw_item_cursor[0], "task_items") if raw_item_cursor else None,
        decode_directional_cursor(raw_result_cursor[0], "task_results")
        if raw_result_cursor
        else None,
    )


def _compatibility_document(value) -> dict[str, object]:
    """Keep the historical document keys without the forbidden values.

    Existing clients may read these documents, so the historical field names
    are preserved.  Internal claim/fence, scope and fingerprint values never
    belong in an operator document, and a raw durable error is replaced by
    the normalized failure message plus the bounded failure evidence: a
    legacy or externally written row must never echo a credential, a private
    path or raw adapter text through this API.
    """

    document = {
        key: item
        for key, item in operator_record_value(value).items()
        if key not in _HIDDEN_DOCUMENT_FIELDS
    }
    raw_error = getattr(value, "error", None)
    failure = bounded_failure_document(raw_error)
    if "error" in document:
        document["error"] = None if failure is None else failure["message"]
    if failure is not None:
        document["failure"] = failure
    for key in (
        "failure_category",
        "failure_durable_state",
        "failure_side_effects",
        "failure_next_action",
    ):
        if key in document and isinstance(document[key], str):
            # Structured failure evidence is app-authored and bounded, but a
            # legacy or externally written row must not smuggle a credential
            # through it either.
            document[key] = redact_manual_text(document[key], limit=512) or None
    return document


def _task_document(task, *, bounded: bool) -> dict[str, object]:
    return task_operator_document(task) if bounded else _compatibility_document(task)


def _task_item_document(
    item, *, bounded: bool, checkpoint: dict[str, object] | None = None
) -> dict[str, object]:
    if bounded:
        return task_item_operator_document(item, checkpoint=checkpoint)
    document = _compatibility_document(item)
    for key in ("source_path", "destination_path"):
        if key in document:
            # A persisted identity column that is not a provably
            # Storage-relative identity fails closed in the compatibility
            # read too; bounded consumers render source_display, not this.
            document[key] = bounded_identity_path(document[key])
    if checkpoint is not None:
        document["checkpoint"] = checkpoint
    return document


def _task_result_document(result, *, bounded: bool) -> dict[str, object]:
    if bounded:
        return task_result_operator_document(result)
    document = _compatibility_document(result)
    for key in ("source_path", "destination_path"):
        if key in document:
            document[key] = bounded_identity_path(document[key])
    return document
