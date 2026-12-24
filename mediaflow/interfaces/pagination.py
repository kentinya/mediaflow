from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum

_CURSOR_ID = re.compile(r"[A-Za-z0-9._:-]{1,128}")
_ENCODED_CURSOR = re.compile(r"[A-Za-z0-9_-]+")
_KINDS = frozenset(
    {
        "tasks",
        "jobs",
        "operations_runs",
        "run_items",
        "run_problem_items",
        "operations_problem_files",
        "run_records",
        "task_items",
        "task_results",
        "notification_deliveries",
        "automation_definition_occurrences",
        "automation_definitions",
        "operational_logs",
        # The originating library's ordinary file-operation history (Task
        # 46.2).
        # The per-item page of one selected ordinary operation: bound to the
        # exact library kind/ID, the Task and the reading principal, so a
        # cursor from another operation, operation kind or caller is refused
        # rather than re-bound to a different item window.
    }
)
# Kinds whose cursors may carry a scope that binds the submitted query.  Task
# and Job collections accept filters, so a page cursor must be invalidated as
# soon as the filter state it was minted for changes.  Cursors without a scope
# stay decodable for callers that submit no filter state, which keeps the
# pre-existing collection contract usable.  The unified Operations run
# inventory always binds its full filter scope (including the principal), so
# its cursors are scoped without the unscoped fallback.
_OPTIONALLY_SCOPED_KINDS = frozenset({"tasks", "jobs"})
_SCOPED_KINDS = frozenset(
    {
        "notification_deliveries",
        "automation_definition_occurrences",
        "automation_definitions",
        "operational_logs",
        "operations_runs",
        # The selected-run detail reads (Run 42.2): every item/record page is
        # bound to the exact run/task it belongs to, the submitted filters and
        # the reading principal, so a cursor minted for one run, one filter
        # state or one principal is refused as soon as any of them differs.
        "run_items",
        "run_problem_items",
        "operations_problem_files",
        "run_records",
        # The originating library's ordinary file-operation history and its
        # per-operation item page (Task 46.2): every page is bound to the exact
        # library kind/ID (and the Task, for items) and to the reading
        # principal, so a cursor from another kind, library, operation or
        # principal is refused instead of being re-bound to a different
        # population.
    }
)
MAX_CURSOR_LENGTH = 512


class CursorDirection(StrEnum):
    NEXT = "next"
    PREVIOUS = "previous"


@dataclass(frozen=True)
class DecodedCursor:
    created_at: datetime
    record_id: str
    direction: CursorDirection
    scope: str | None = None

    @property
    def position(self) -> tuple[datetime, str]:
        return self.created_at, self.record_id


def encode_cursor(
    kind: str,
    created_at: datetime,
    record_id: str,
    direction: CursorDirection | str = CursorDirection.NEXT,
    *,
    scope: str | None = None,
) -> str:
    if kind not in _KINDS:
        raise ValueError("unsupported cursor kind")
    _validate_position(created_at, record_id)
    try:
        resolved_direction = CursorDirection(direction)
    except ValueError as error:
        raise ValueError("unsupported cursor direction") from error
    document = {
        "at": created_at.isoformat(),
        "direction": resolved_direction.value,
        "id": record_id,
        "kind": kind,
        "version": 2,
    }
    if kind in _SCOPED_KINDS:
        if not scope:
            raise ValueError("cursor scope is required")
        document["scope"] = _scope_digest(kind, scope)
    elif kind in _OPTIONALLY_SCOPED_KINDS:
        if scope is not None:
            if not scope:
                raise ValueError("cursor scope must not be empty")
            document["scope"] = _scope_digest(kind, scope)
    elif scope is not None:
        raise ValueError("cursor scope is unsupported")
    raw = json.dumps(document, ensure_ascii=True, separators=(",", ":"), sort_keys=True).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def decode_cursor(
    value: str, expected_kind: str, *, expected_scope: str | None = None
) -> tuple[datetime, str]:
    return decode_directional_cursor(value, expected_kind, expected_scope=expected_scope).position


def decode_directional_cursor(
    value: str,
    expected_kind: str,
    *,
    expected_scope: str | None = None,
    scope_optional: bool = False,
) -> DecodedCursor:
    if expected_kind not in _KINDS:
        raise ValueError("unsupported cursor kind")
    if (
        not value
        or len(value) > MAX_CURSOR_LENGTH
        or not value.isascii()
        or not _ENCODED_CURSOR.fullmatch(value)
    ):
        raise ValueError("cursor is malformed")
    try:
        padding = "=" * (-len(value) % 4)
        raw = base64.b64decode(value + padding, altchars=b"-_", validate=True)
        document = json.loads(raw.decode("utf-8"))
    except (binascii.Error, UnicodeError, json.JSONDecodeError) as error:
        raise ValueError("cursor is malformed") from error
    if not isinstance(document, dict):
        raise ValueError("cursor has an invalid schema")
    version = document.get("version")
    v1_fields = {"at", "id", "kind", "version"}
    v2_fields = v1_fields | {"direction"}
    scoped = expected_kind in _SCOPED_KINDS
    optionally_scoped = expected_kind in _OPTIONALLY_SCOPED_KINDS
    if type(version) is not int or version not in {1, 2}:
        raise ValueError("cursor does not match this resource")
    if scoped:
        if version != 2 or set(document) != v2_fields | {"scope"}:
            raise ValueError("cursor has an invalid schema")
    elif optionally_scoped:
        accepted = {frozenset(v1_fields)}
        if version == 2:
            accepted |= {frozenset(v2_fields), frozenset(v2_fields | {"scope"})}
        if frozenset(document) not in accepted:
            raise ValueError("cursor has an invalid schema")
    elif set(document) != (v1_fields if version == 1 else v2_fields):
        raise ValueError("cursor has an invalid schema")
    if not isinstance(document["kind"], str) or document["kind"] != expected_kind:
        raise ValueError("cursor does not match this resource")
    if not isinstance(document["at"], str) or not isinstance(document["id"], str):
        raise ValueError("cursor has invalid position fields")
    try:
        created_at = datetime.fromisoformat(document["at"])
    except ValueError as error:
        raise ValueError("cursor timestamp is invalid") from error
    _validate_position(created_at, document["id"])
    if scoped:
        if not expected_scope:
            raise ValueError("cursor scope is required")
        if not isinstance(document["scope"], str) or not hmac.compare_digest(
            document["scope"], _scope_digest(expected_kind, expected_scope)
        ):
            raise ValueError("cursor does not match this resource scope")
        scope = document["scope"]
    elif optionally_scoped:
        submitted = "scope" in document
        if not submitted:
            if expected_scope is None or scope_optional:
                # An unscoped cursor is exactly the pre-existing collection
                # contract, so it stays valid only while no filter state that
                # would have to be bound is submitted.
                scope = None
            else:
                raise ValueError("cursor does not match this resource scope")
        else:
            if expected_scope is None or not isinstance(document["scope"], str):
                raise ValueError("cursor does not match this resource scope")
            if not hmac.compare_digest(
                document["scope"], _scope_digest(expected_kind, expected_scope)
            ):
                raise ValueError("cursor does not match this resource scope")
            scope = document["scope"]
    else:
        if expected_scope is not None:
            raise ValueError("cursor scope is unsupported")
        scope = None
    if version == 1:
        direction = CursorDirection.NEXT
    else:
        try:
            direction = CursorDirection(document["direction"])
        except (TypeError, ValueError) as error:
            raise ValueError("cursor direction is invalid") from error
    return DecodedCursor(created_at, document["id"], direction, scope)


def _scope_digest(kind: str, scope: str) -> str:
    return hashlib.sha256(f"{kind}\0{scope}".encode()).hexdigest()


def _validate_position(created_at: datetime, record_id: str) -> None:
    if created_at.tzinfo is None or created_at.utcoffset() != timedelta(0):
        raise ValueError("cursor timestamp must use UTC")
    if not _CURSOR_ID.fullmatch(record_id):
        raise ValueError("cursor record ID is invalid")


def parse_bounded_limit(raw: str, resource: str) -> int:
    try:
        limit = int(raw)
    except ValueError as error:
        raise ValueError(f"{resource} limit must be an integer") from error
    if limit < 1 or limit > 100:
        raise ValueError(f"{resource} limit must be between 1 and 100")
    return limit


def page_window(values, limit: int, cursor: DecodedCursor | None):
    if cursor is not None and cursor.direction is CursorDirection.PREVIOUS:
        page = values[-limit:]
        return page, len(values) > limit, bool(page)
    page = values[:limit]
    return page, bool(cursor and page), len(values) > limit


def page_cursor(
    kind: str,
    page: tuple | list,
    available: bool,
    direction: CursorDirection,
    *,
    scope: str | None = None,
) -> str | None:
    if not available or not page:
        return None
    record = page[0] if direction is CursorDirection.PREVIOUS else page[-1]
    attribute = {
        "tasks": "task_id",
        "run_items": "item_id",
        "run_problem_items": "item_id",
        "run_records": "record_id",
        "task_items": "item_id",
        "task_results": "result_id",
        "notification_deliveries": "delivery_id",
        "automation_definition_occurrences": "occurrence_id",
        "operational_logs": "log_id",
    }[kind]
    identifier = getattr(record, attribute)
    timestamp = (
        record.emitted_at
        if kind == "automation_definition_occurrences"
        else record.occurred_at
        if kind in {"operational_logs", "run_records"}
        else record.created_at
    )
    return encode_cursor(kind, timestamp, identifier, direction, scope=scope)


def list_page(list_values: Callable, limit: int, cursor: DecodedCursor | None):
    if cursor is None:
        return list_values(limit=limit + 1)
    boundary = (
        {"after": cursor.position}
        if cursor.direction is CursorDirection.NEXT
        else {"before": cursor.position}
    )
    return list_values(limit=limit + 1, **boundary)
