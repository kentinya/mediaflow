"""Cross-entry source ownership, version matching and history reads."""

from __future__ import annotations

import json
import sqlite3

#: The conservative owner generation written to ``file_locks`` rows that predate
#: schema 38.  It is a fixed, non-guessable-looking sentinel rather than NULL so
#: the column stays ``NOT NULL`` and a legacy row keeps one stable identity; a
#: generation-carrying release never matches it, so an upgraded row is neither
#: unlocked nor broadly releasable during migration.
from _thread import RLock
from datetime import datetime
from types import SimpleNamespace
from typing import TYPE_CHECKING

from mediaflow.domain.media_discovery import (
    DiscoveryEntryKind,
    DiscoveryProgress,
    DiscoveryScopeEntry,
    DiscoveryStatus,
    MediaDiscovery,
)
from mediaflow.domain.source_evidence import (
    SourceVersionEvidence,
    source_version_is_known_different,
    stored_source_version_evidence,
)
from mediaflow.domain.task_persistence import (
    NON_ORGANIZING_ITEM_STAGES,
    SETTLED_ITEM_STATUSES,
    SETTLED_TASK_FLOW_STATUSES,
    TaskItemStatus,
    task_work_status,
)
from mediaflow.domain.task_scheduling import (
    TaskQueueState,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)
from mediaflow.infrastructure.sqlite_task_queue import (
    _KERNEL_MACHINE_ITEM_STATUSES,
    _SETTLED_ITEM_STATUS_VALUES,
    _SETTLED_TASK_FLOW_STATUS_VALUES,
)
from mediaflow.infrastructure.sqlite_task_statements import (
    _TASK_ITEM_UPSERT,
)

if TYPE_CHECKING:
    from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories


class SQLiteSourceOwnershipRepository:
    """Cross-entry source ownership, version matching and history reads."""

    def __init__(
        self, connection: sqlite3.Connection, lock: RLock, repositories: SQLiteRuntimeRepositories
    ) -> None:
        self._connection = connection
        self._lock = lock
        self._repositories = repositories

    def _reserve_admitted_sources_locked(
        self, discovery: MediaDiscovery, *, reserve_sources=None
    ) -> tuple[DiscoveryScopeEntry, ...]:
        """The already-observed direct sources of an admission another work owns.

        Called inside the caller's ``BEGIN IMMEDIATE`` transaction so the ownership
        read and the Task/discovery insert are one decision.  Only *directly
        selected files* are judged: their exact confined Storage path came from a
        real ``stat`` at admission, so this is verified identity rather than a
        library-relative string or a filename.  A folder is admitted as outer work
        before traversal and its discovered sources are reserved one by one inside
        the walk, so no pre-task traversal and no Storage call happens here.

        B46.3-04: a *same-library* admission that still holds a source is a real
        competing owner here, exactly like another library's.  Skipping it let two
        concurrent Files submissions of one library both commit a Task for the same
        file, because each treated the other as the mergeable open-work case without
        ever proving the merge inside a transaction.  The service layer converges
        on an open work *before* it reaches this boundary, and the convergence is
        idempotent, so a duplicate never needs an exemption to become legal: it is
        simply refused with the exact winning work.

        The exact ``(path, kind)`` of every refused entry is returned; a non-empty
        answer means the whole admission must roll back, because admitting a
        *different* (truncated) scope under the operator's deliberate selection
        would silently change what they asked to organize.
        """

        recorded = {
            str(item[0]): str(item[1])
            for item in discovery.storage_scope
            if isinstance(item, (list, tuple)) and len(item) == 2
        }
        refused: list[DiscoveryScopeEntry] = []
        for entry in discovery.progress.scope_entries:
            if entry.kind is not DiscoveryEntryKind.FILE:
                continue
            storage_path = recorded.get(entry.path)
            finder = reserve_sources if callable(reserve_sources) else self._find_owned_source_work
            observed = finder(
                discovery.storage_id,
                entry.path,
                storage_path,
                discovery.resource_library_id,
            )
            if observed is None:
                continue
            refused.append(entry)
        return tuple(refused)

    def _find_owned_source_work(
        self,
        storage_id: str,
        source_path: str,
        storage_path: str | None,
        resource_library_id: str,
        source_version: SourceVersionEvidence | None = None,
    ) -> dict[str, object] | None:
        """Positional adapter for the supplier-shaped reservation callback."""

        return self.find_owned_source_work(
            storage_id=storage_id,
            source_path=source_path,
            storage_path=storage_path,
            resource_library_id=resource_library_id,
            source_version=source_version,
            exclude_discovery_id=None,
        )

    def claim_task_item_with_ownership(
        self,
        item,
        *,
        source_version: SourceVersionEvidence | None = None,
        exclude_discovery_id: str | None = None,
    ) -> dict[str, object] | None:
        """Persist one admitted TaskItem only while its source is still free.

        B46.3-05: the ownership decision and this attempt's item write are one
        ``BEGIN IMMEDIATE`` transaction, so a scheduled, Run-once or continuation
        entrance cannot pass a check made before its own admission and then
        consume a source a *concurrent* Files admission claimed in the gap.  The
        caller still asks once before consuming a lock (a fast refusal) but this
        boundary is the deciding one: it never writes the item, never analyzes and
        never mutates Storage for a source another unfinished work owns.

        Returns the durable owner when the source is taken (nothing written), or
        ``None`` after the item row is committed.  No Storage call happens inside
        the transaction, so a slow provider can never hold the write lock.
        """

        if item.source_storage_path is None:
            raise ValueError("Task item source Storage identity is required")
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                owner = self._find_owned_source_work_locked(
                    storage_id=item.storage_id,
                    source_path=item.source_path,
                    storage_path=item.source_storage_path,
                    resource_library_id=item.resource_library_id,
                    source_fingerprint=item.source_fingerprint,
                    source_version=source_version,
                    exclude_task_id=item.task_id,
                    exclude_discovery_id=exclude_discovery_id,
                )
                if owner is not None:
                    self._connection.rollback()
                    return owner
                bound = self._repositories.records._bind_item_to_current_occurrence(item)
                self._connection.execute(
                    _TASK_ITEM_UPSERT, self._repositories.records._item_values(bound)
                )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return None

    def find_owned_source_work(
        self,
        *,
        storage_id: str,
        source_path: str,
        storage_path: str | None = None,
        resource_library_id: str | None = None,
        source_fingerprint: str | None = None,
        source_version: SourceVersionEvidence | None = None,
        exclude_task_id: str | None = None,
        exclude_discovery_id: str | None = None,
    ) -> dict[str, object] | None:
        """The unfinished work that already owns one verified concrete source.

        Ownership is proven by the verified Storage identity — the exact Storage
        plus its ResourceLibrary-root-relative path *and* the observed content
        version.  It is never proven by a filename, a UI label or today's Active
        configuration.

        B46.3-04: the observed content version is deliberately *not* the
        ResourceLibrary-scoped fingerprint digest.  That digest intentionally covers
        the library binding, so two valid bindings of one Storage produce two
        different digests for the very same physical file; comparing them would
        report an unchanged source as "replaced" and let a second work start.  Only
        comparable, same-semantic evidence — the observed size, modification instant
        and the provider validators that were present — may prove a replacement.  A
        side that cannot produce that evidence answers "unknown", never "different",
        so a live claim is never released on incomparable evidence.

        A Task item owns its source from admission until it reaches a *settled*
        state, so queued, running, waiting-for-decision and saved-decision work
        all keep their claim; a terminal item does not.  A discovery admission
        owns the sources of its admitted selection for the same reason.
        """

        if not isinstance(storage_id, str) or not storage_id.strip():
            raise ValueError("Storage identity is required")
        if not isinstance(source_path, str) or not source_path.strip():
            raise ValueError("source path is required")
        if exclude_task_id is not None and not isinstance(exclude_task_id, str):
            raise ValueError("excluded Task identity is invalid")
        if exclude_discovery_id is not None and not isinstance(exclude_discovery_id, str):
            raise ValueError("excluded discovery identity is invalid")
        with self._lock:
            return self._find_owned_source_work_locked(
                storage_id=storage_id,
                source_path=source_path,
                storage_path=storage_path,
                resource_library_id=resource_library_id,
                source_fingerprint=source_fingerprint,
                source_version=source_version,
                exclude_task_id=exclude_task_id,
                exclude_discovery_id=exclude_discovery_id,
            )

    def _find_owned_source_work_locked(
        self,
        *,
        storage_id: str,
        source_path: str,
        storage_path: str | None = None,
        resource_library_id: str | None = None,
        source_fingerprint: str | None = None,
        source_version: SourceVersionEvidence | None = None,
        exclude_task_id: str | None = None,
        exclude_discovery_id: str | None = None,
    ) -> dict[str, object] | None:
        """The ownership answer itself, without taking the read lock again.

        Called by :meth:`find_owned_source_work` for an ordinary read and by
        :meth:`claim_task_item_with_ownership` inside the caller's own
        ``BEGIN IMMEDIATE`` transaction, so both ask exactly one question.
        """

        settled = tuple(item.value for item in SETTLED_ITEM_STATUSES)
        # PATCH-20261109-3: a *terminal* Task flow can never continue its own
        # remaining scope, so its still-unsettled items are frozen evidence, not
        # live work.  They no longer own their sources: a deliberate new Files
        # request re-admits the exact file without cancelling the terminal Task
        # or clearing any record, and every recorded item outcome stays history.
        # A pending/running/paused Task — including one waiting for a human
        # decision — keeps owning its unfinished items exactly as before.
        settled_tasks = tuple(item.value for item in SETTLED_TASK_FLOW_STATUSES)
        # One concrete source is identified by its path *inside the Storage*, not by
        # the ResourceLibrary binding that happens to expose it.  Two valid library
        # bindings of the same Storage (a nested root and the whole root) therefore
        # agree on identity, while equal relative names under genuinely distinct
        # roots still resolve to different Storage paths and never collide.
        clauses = [
            "items.storage_id=?",
            "("
            "items.source_storage_path=? "
            # A pre-change row carries no Storage-relative path; its library-relative
            # path plus its exact library binding is the conservative legacy identity.
            "OR (items.source_storage_path IS NULL AND items.source_path=? "
            "AND items.resource_library_id=?)"
            ")",
            f"items.status NOT IN ({', '.join('?' for _ in settled)})",
            f"tasks.status NOT IN ({', '.join('?' for _ in settled_tasks)})",
        ]
        parameters: list[object] = [
            storage_id,
            storage_path if storage_path is not None else source_path,
            source_path,
            resource_library_id or "",
            *settled,
            *settled_tasks,
        ]
        excluded_tasks: set[str] = set()
        if exclude_task_id is not None:
            excluded_tasks.add(exclude_task_id)
        if excluded_tasks:
            clauses.append("items.task_id NOT IN (" + ", ".join("?" for _ in excluded_tasks) + ")")
            parameters.extend(sorted(excluded_tasks))
        rows = self._connection.execute(
            "SELECT items.task_id, items.item_id, items.status, items.stage, "
            "items.source_path, items.source_storage_path, items.source_fingerprint, "
            "items.resource_library_id, tasks.command, tasks.status AS task_status "
            "FROM task_items items JOIN tasks ON tasks.task_id = items.task_id "
            f"WHERE {' AND '.join(clauses)} "
            "ORDER BY items.updated_at DESC, items.item_id DESC LIMIT 25",
            parameters,
        ).fetchall()
        row = next(
            (
                candidate
                for candidate in rows
                if not self._task_item_observed_a_replaced_source_locked(
                    candidate,
                    storage_path=storage_path if storage_path is not None else source_path,
                    resource_library_id=resource_library_id,
                    source_fingerprint=source_fingerprint,
                    source_version=source_version,
                )
            ),
            None,
        )
        if row is not None:
            return {
                "kind": "task",
                "taskId": row["task_id"],
                "taskItemId": row["item_id"],
                "taskCommand": row["command"],
                "taskStatus": row["task_status"],
                "itemStatus": row["status"],
                "itemStage": row["stage"],
                # The admitting principal, when this Task is a principal's own
                # work.  It lets the caller publish a permission-bounded
                # refusal to a *different* operator instead of handing over
                # another operator's Task identity.  A scheduled/Run-once Task
                # has no admitting operator and honestly reports ``None``.
                "actor": self._task_admitting_actor_locked(row["task_id"]),
            }
        return self._discovery_source_owners_locked(
            storage_id,
            source_path,
            storage_path=storage_path,
            resource_library_id=resource_library_id,
            source_fingerprint=source_fingerprint,
            source_version=source_version,
            exclude_discovery_id=exclude_discovery_id,
        )

    def _task_item_observed_a_replaced_source_locked(
        self,
        row: sqlite3.Row,
        *,
        storage_path: str,
        resource_library_id: str | None,
        source_fingerprint: str | None,
        source_version: SourceVersionEvidence | None,
    ) -> bool:
        """Whether one owning TaskItem observed a genuinely *replaced* source.

        Only same-semantic evidence may prove a replacement:

        * Inside the *same* ResourceLibrary binding the stored fingerprint digest
          and the observed one are directly comparable, so an unequal digest is
          real proof that the file was replaced.
        * Across two valid bindings of one Storage those digests are incomparable
          by construction (the digest covers the library identity).  The comparable
          evidence then comes from the Task's own durable admission — the Files
          discovery linked to it records every observed source with its size,
          modification instant and validator names, which two bindings agree on.

        Anything unprovable answers ``False``: the live claim holds, and the item's
        own confirmation/continuation still re-observes the exact source before any
        effect, so no stale source is ever executed.
        """

        if source_version is None and source_fingerprint is None:
            return False
        binding = row["resource_library_id"]
        if (
            source_fingerprint is not None
            and isinstance(row["source_fingerprint"], str)
            and binding == resource_library_id
        ):
            return row["source_fingerprint"] != source_fingerprint
        stored = self._linked_task_source_version_locked(row["task_id"], storage_path)
        return source_version_is_known_different(source_version, stored)

    def latest_organize_source_outcome(
        self,
        *,
        storage_id: str,
        source_path: str,
        storage_path: str | None = None,
        resource_library_id: str | None = None,
        source_fingerprint: str | None = None,
        source_version: SourceVersionEvidence | None = None,
        exclude_task_id: str | None = None,
    ) -> dict[str, object] | None:
        """The latest *formal organizing outcome* of one concrete source version.

        Slice 47 RO-6: shared per-source admission asks one question — "what did
        the last real organizing attempt of *this* file version record?" — from
        the complete matching durable population, never from a bounded display
        page, an enclosing Task aggregate or an arbitrary recent Result.

        The population is every settled organizing TaskItem of the same verified
        source identity (exact Storage plus its Storage-relative path, with the
        library-relative path plus its exact binding as the conservative legacy
        identity) whose command belongs to an organizing family.  A row applies
        to the observed version under the same comparable-evidence rule as
        verified ownership: inside one binding an unequal fingerprint digest
        proves a replaced file, across bindings the Task's own discovery-recorded
        version evidence decides, and anything incomparable answers "may
        apply" instead of inventing a new file.  The rows are ordered by their
        durable admission/attempt order (not publication time), so a late
        publication of an older attempt can never masquerade as the newest
        attempt, and the newest applicable row is returned.

        Analysis-only DRY_RUN rows, ignored/uncancelled operator decisions and
        the pass's own exclusion records (``history_excluded``/
        ``history_unavailable``) are not formal organizing outcomes, so none of
        them can create, mask or overwrite the history this query reports.  The
        scan is the complete matching population, read in bounded keyset
        batches, never a display-page window.

        Returns a bounded, secret-free outcome document, or ``None`` when no
        applicable formal outcome exists.  A read failure raises: callers must
        fail closed instead of treating history as absent.
        """

        if not isinstance(storage_id, str) or not storage_id.strip():
            raise ValueError("Storage identity is required")
        if not isinstance(source_path, str) or not source_path.strip():
            raise ValueError("source path is required")
        if exclude_task_id is not None and not isinstance(exclude_task_id, str):
            raise ValueError("excluded Task identity is invalid")
        canonical = storage_path if storage_path is not None else source_path
        with self._lock:
            # The complete matching population is read newest-admission first,
            # in keyset batches, and the newest *applicable* row wins.  No
            # display-page bound (32/100) and no arbitrary scan cap replaces
            # the real population: a source organized many times still finds
            # its true latest formal outcome.
            for row in self._iter_organize_source_outcome_rows_locked(
                storage_id,
                canonical,
                source_path,
                resource_library_id,
                exclude_task_id=exclude_task_id,
            ):
                applicable, comparable = self._outcome_applies_to_observed_version_locked(
                    row,
                    storage_path=canonical,
                    resource_library_id=resource_library_id,
                    source_fingerprint=source_fingerprint,
                    source_version=source_version,
                )
                if not applicable:
                    continue
                recorded = str(row["result_status"] or row["item_status"])
                return {
                    "kind": "result" if row["result_status"] is not None else "item",
                    "taskId": row["task_id"],
                    "itemId": row["item_id"],
                    "taskCommand": row["command"],
                    "taskStatus": row["task_status"],
                    "itemStatus": row["item_status"],
                    "itemStage": row["stage"],
                    "status": recorded.lower(),
                    "admittedAt": row["admitted_at"],
                    "outcomeAt": row["result_created_at"] or row["item_updated_at"],
                    "attempts": row["attempts"],
                    "effectCertainty": row["effect_certainty"],
                    "uncertainEffects": tuple(json.loads(row["uncertain_effects"] or "[]")),
                    "completedOperations": tuple(json.loads(row["completed_operations"] or "[]")),
                    "primaryCompleted": bool(row["primary_completed"]),
                    "operation": row["operation"],
                    "destinationStorageId": row["destination_storage_id"],
                    "destinationPath": row["destination_path"],
                    "error": row["result_error"] or row["item_error"],
                    "versionComparable": comparable,
                }
            return None

    def _iter_organize_source_outcome_rows_locked(
        self,
        storage_id: str,
        canonical: str,
        source_path: str,
        resource_library_id: str | None,
        *,
        exclude_task_id: str | None,
        statuses: tuple[str, ...] = ("success", "failed", "partial", "skipped", "cancelled"),
        batch_size: int = 400,
    ):
        """Yield one source's organizing-outcome rows newest admission first.

        The shared read behind the history decision and the per-file hand-off:
        every settled organizing TaskItem of the exact same verified source
        identity, joined to its own formal Result.  The Result link is the
        item's *durable* one: a manual execution's Result is named by its
        ``manual_execution_items.result_id`` (a fresh UUID), while automatic,
        CLI and continuation results carry the exact attempt id
        ``item_id:attempts`` — neither format guesses the other, and a missing
        Result honestly degrades to the item row instead of inventing one.
        Rows are read in keyset batches so the complete matching population is
        reachable no matter how many times this source was organized.
        """

        excluded_stages = ", ".join("?" for _ in sorted(NON_ORGANIZING_ITEM_STAGES))
        base = (
            "SELECT i.item_id, i.task_id, i.status AS item_status, i.stage, i.attempts, "
            "i.created_at AS admitted_at, i.updated_at AS item_updated_at, "
            "i.source_fingerprint, i.resource_library_id, "
            "COALESCE(r.destination_storage_id, i.destination_storage_id) "
            "AS destination_storage_id, "
            "COALESCE(r.destination_path, i.destination_path) AS destination_path, "
            "i.error AS item_error, "
            "t.command, t.status AS task_status, "
            "r.status AS result_status, r.created_at AS result_created_at, "
            "r.effect_certainty, r.uncertain_effects, r.completed_operations, "
            "r.primary_completed, r.operation, r.error AS result_error "
            "FROM task_items i "
            "JOIN tasks t ON t.task_id = i.task_id "
            "LEFT JOIN manual_execution_items mei ON mei.task_item_id = i.item_id "
            "LEFT JOIN task_results r ON r.result_id = "
            "COALESCE(mei.result_id, i.item_id || ':' || i.attempts) "
            "WHERE i.storage_id=? "
            "AND (i.source_storage_path=? OR (i.source_storage_path IS NULL "
            "AND i.source_path=? AND i.resource_library_id=?)) "
            "AND (t.command='organize' OR t.command='manual_organize' "
            "OR t.command LIKE 'retry:%' OR t.command LIKE 'retry-failed:%') "
            f"AND i.status IN ({', '.join('?' for _ in statuses)}) "
            f"AND i.stage NOT IN ({excluded_stages}) "
            "AND i.task_id != ? "
        )
        constants: list[object] = [
            storage_id,
            canonical,
            source_path,
            resource_library_id or "",
            *statuses,
            *sorted(NON_ORGANIZING_ITEM_STAGES),
            exclude_task_id or "",
        ]
        order = "ORDER BY i.created_at DESC, i.attempts DESC, i.item_id DESC"
        cursor_created: str | None = None
        cursor_attempts: int | None = None
        cursor_item: str | None = None
        while True:
            parameters = [*constants]
            query = base
            if cursor_created is not None:
                query += "AND (i.created_at < ? OR (i.created_at = ? AND (i.attempts < ? "
                query += "OR (i.attempts = ? AND i.item_id < ?)))) "
                parameters.extend(
                    [cursor_created, cursor_created, cursor_attempts, cursor_attempts, cursor_item]
                )
            query += order + f" LIMIT {int(batch_size)}"
            rows = self._connection.execute(query, parameters).fetchall()
            if not rows:
                return
            yield from rows
            last = rows[-1]
            cursor_created = last["admitted_at"]
            cursor_attempts = int(last["attempts"])
            cursor_item = last["item_id"]

    def hand_off_superseded_source_owner(
        self,
        *,
        storage_id: str,
        source_path: str,
        storage_path: str | None = None,
        resource_library_id: str | None = None,
        source_fingerprint: str | None = None,
        source_version: SourceVersionEvidence | None = None,
        successor_task_id: str,
        now: datetime,
    ) -> dict[str, object] | None:
        """Hand one confirmed source's previous failed/partial owner over.

        The explicit-confirmation admission transaction calls the locked form;
        this public wrapper runs the identical decision in its own transaction
        so focused repository journeys exercise exactly the same scope.
        Returns the bounded hand-off evidence, or ``None`` when no unfinished
        same-version failed/partial owner exists.
        """

        if not isinstance(storage_id, str) or not storage_id.strip():
            raise ValueError("Storage identity is required")
        if not isinstance(source_path, str) or not source_path.strip():
            raise ValueError("source path is required")
        if not isinstance(successor_task_id, str) or not successor_task_id.strip():
            raise ValueError("successor Task identity is required")
        if not isinstance(now, datetime) or now.tzinfo is None:
            raise ValueError("hand-off timestamp needs timezone")
        canonical = storage_path if storage_path is not None else source_path
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                handoff = self._hand_off_superseded_source_owner_locked(
                    storage_id,
                    canonical,
                    source_path,
                    resource_library_id,
                    source_fingerprint=source_fingerprint,
                    source_version=source_version,
                    successor_task_id=successor_task_id,
                    now=now,
                )
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return handoff

    def _hand_off_superseded_source_owner_locked(
        self,
        storage_id: str,
        canonical: str,
        source_path: str,
        resource_library_id: str | None,
        *,
        source_fingerprint: str | None,
        source_version: SourceVersionEvidence | None,
        successor_task_id: str,
        now: datetime,
    ) -> dict[str, object] | None:
        """The atomic per-file hand-off inside the caller's open transaction.

        Slice 47 AC-23: a deliberate new manual organize of a source whose
        latest applicable formal outcome is ``failed``/``partial`` takes the
        file over from every *unfinished* previous owner that recorded that
        outcome.  Inside this same transaction each such owner's TaskItem is
        marked with the successor Task identity, and the owner's own further
        qualification is resolved:

        * the marked item can no longer be started, advanced or published by
          the previous owner (see ``_require_scheduled_item_locked``), while
          its recorded Result, pin, completed steps and uncertain evidence
          stay exactly as they were;
        * an in-flight mutation boundary that names the handed-off item is
          resolved — the boundary's own protective purpose is superseded by
          the durable marker, and the unknown evidence it guarded stays
          readable — so unknown history alone cannot hold a slot forever;
        * when the previous owner has no remaining machine work left, its
          slot is released (a wholly human-waiting Task waits, a fully
          settled one settles); when genuine machine work remains, the owner
          keeps exactly one slot and its claim stays valid.

        A queued/processing source without its own terminal outcome is never
        touched here: normal source ownership and the exact file locks keep
        their mutual exclusion.
        """

        handed_off: dict[str, object] | None = None
        for row in self._iter_organize_source_outcome_rows_locked(
            storage_id,
            canonical,
            source_path,
            resource_library_id,
            exclude_task_id=successor_task_id,
            statuses=("failed", "partial"),
        ):
            applicable, _comparable = self._outcome_applies_to_observed_version_locked(
                row,
                storage_path=canonical,
                resource_library_id=resource_library_id,
                source_fingerprint=source_fingerprint,
                source_version=source_version,
            )
            if not applicable:
                continue
            owner_task_id = row["task_id"]
            state = self._repositories.queue._scheduled_state_locked(owner_task_id)
            if state is None or state.queue_state not in {
                TaskQueueState.QUEUED,
                TaskQueueState.CLAIMED,
                TaskQueueState.WAITING_HUMAN,
            }:
                # A finished or non-kernel owner holds no slot and no live
                # claim: its recorded outcome stays pure history.
                continue
            marked = self._connection.execute(
                "UPDATE task_items SET superseded_by_task_id=?, updated_at=? "
                "WHERE item_id=? AND status IN ('failed','partial') "
                "AND superseded_by_task_id IS NULL",
                (successor_task_id, now.isoformat(), row["item_id"]),
            )
            if marked.rowcount != 1:
                # A concurrent hand-off or outcome change got there first;
                # never overwrite an existing marker.
                continue
            queue_state = self._resolve_superseded_owner_queue_locked(
                owner_task_id, (row["item_id"],), now
            )
            handed_off = {
                "kind": "item",
                "taskId": owner_task_id,
                "itemId": row["item_id"],
                "itemStatus": row["item_status"],
                "successorTaskId": successor_task_id,
                "ownerQueueState": queue_state,
            }
        return handed_off

    def _resolve_superseded_owner_queue_locked(
        self, task_id: str, handed_off_item_ids: tuple[str, ...], now: datetime
    ) -> str:
        """Resolve one handed-off owner's claim/marker/slot for its remaining work.

        The mutation boundary is cleared only when it names a handed-off item;
        a genuinely in-flight effect of other work is never touched.  The slot
        is released only when no durable machine work remains and no control
        request is pending; remaining human decisions keep the Task on
        human-waiting, remaining machine work keeps the claim and the slot.
        """

        state = self._repositories.queue._scheduled_state_locked(task_id)
        if state is None:
            return "missing"
        if state.mutation_item_id in handed_off_item_ids:
            self._connection.execute(
                "UPDATE task_scheduling SET mutation_state=NULL, mutation_item_id=NULL, "
                "mutation_action=NULL, updated_at=? WHERE task_id=? AND mutation_item_id=?",
                (now.isoformat(), task_id, state.mutation_item_id),
            )
        rows = self._connection.execute(
            "SELECT status FROM task_items WHERE task_id=?", (task_id,)
        ).fetchall()
        statuses = [row["status"] for row in rows]
        if any(status in _KERNEL_MACHINE_ITEM_STATUSES for status in statuses):
            # Real machine work remains: the owner keeps its one slot and its
            # live claim (capacity is counted per Task, never per file).
            return state.queue_state.value
        if state.control_request is not None:
            # A pending pause/cancel belongs to its own acknowledgement path.
            return state.queue_state.value
        all_settled = all(status in _SETTLED_ITEM_STATUS_VALUES for status in statuses)
        target = TaskQueueState.SETTLED if all_settled else TaskQueueState.WAITING_HUMAN
        if all_settled:
            item_rows = self._connection.execute(
                "SELECT item_id, status FROM task_items WHERE task_id=?", (task_id,)
            ).fetchall()
            honest = task_work_status(
                tuple(SimpleNamespace(status=TaskItemStatus(row["status"])) for row in item_rows)
            )
            current = self._connection.execute(
                "SELECT status FROM tasks WHERE task_id=?", (task_id,)
            ).fetchone()
            if current is not None and current["status"] != honest.value:
                # The honest aggregate of the same settled outcomes: never a
                # rewritten Result, only the Task's own factual sum.
                self._connection.execute(
                    "UPDATE tasks SET status=?, updated_at=? WHERE task_id=?",
                    (honest.value, now.isoformat(), task_id),
                )
        self._connection.execute(
            "UPDATE task_scheduling SET queue_state=?, machine_stage=NULL, claim_token=NULL, "
            "claim_worker_id=NULL, claimed_at=NULL, claim_expires_at=NULL, heartbeat_at=NULL, "
            "updated_at=? WHERE task_id=?",
            (target.value, now.isoformat(), task_id),
        )
        # The owner has no machine work left, so its short-lived execution
        # locks are retired exactly like a claim release; durable ownership
        # evidence stays on the items.
        self._connection.execute("DELETE FROM file_locks WHERE task_id=?", (task_id,))
        return target.value

    def _outcome_applies_to_observed_version_locked(
        self,
        row: sqlite3.Row,
        *,
        storage_path: str,
        resource_library_id: str | None,
        source_fingerprint: str | None,
        source_version: SourceVersionEvidence | None,
    ) -> tuple[bool, bool]:
        """Whether one historical organizing row describes the observed version.

        Exactly the comparable-evidence rule verified ownership uses: inside the
        same binding both fingerprint digests decide, otherwise the row's own
        Task-recorded version evidence decides, and an incomparable side never
        claims "replaced" — the history may apply instead.  Returns
        ``(applies, comparable)``: a row that cannot be compared at all applies
        with an honest "possibly" instead of an invented certainty.
        """

        binding = row["resource_library_id"]
        if (
            source_fingerprint is not None
            and isinstance(row["source_fingerprint"], str)
            and binding == (resource_library_id or "")
        ):
            return row["source_fingerprint"] == source_fingerprint, True
        stored = self._linked_task_source_version_locked(row["task_id"], storage_path)
        if source_version is None or stored is None:
            return True, False
        return not source_version_is_known_different(source_version, stored), True

    def _linked_task_source_version_locked(
        self, task_id: str, storage_path: str
    ) -> SourceVersionEvidence | None:
        """The comparable version a Task's own admission recorded for one source."""

        row = self._connection.execute(
            "SELECT sources_json, storage_scope_json FROM media_discoveries "
            "WHERE organize_task_id=? ORDER BY created_at DESC, discovery_id DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        if row is None:
            return None
        try:
            sources = json.loads(row["sources_json"] or "[]")
            scope = json.loads(row["storage_scope_json"] or "[]")
        except ValueError:
            return None
        relative = {
            str(item[0]): str(item[1])
            for item in (scope if isinstance(scope, list) else [])
            if isinstance(item, (list, tuple)) and len(item) == 2
        }
        for value in sources if isinstance(sources, list) else []:
            if not isinstance(value, dict):
                continue
            if relative.get(str(value.get("path"))) != storage_path:
                continue
            return stored_source_version_evidence(value.get("fingerprintEvidence"))
        return None

    def _task_admitting_actor_locked(self, task_id: str) -> str | None:
        """The principal that admitted one owning Task, when it has one.

        ``tasks`` carries no actor column, so the admitting principal is read from
        the durable link that created the Task: a Files admission names its
        organizing Task, and an admitted manual execution names both its Task and
        its actor.  A scheduled or Run-once Task is not one operator's private
        work, so the honest answer is ``None`` and its reference stays publishable.
        """

        row = self._connection.execute(
            "SELECT actor FROM media_discoveries WHERE organize_task_id=? "
            "ORDER BY created_at DESC, discovery_id DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        if row is not None and isinstance(row["actor"], str):
            return row["actor"]
        row = self._connection.execute(
            "SELECT actor FROM manual_executions WHERE task_id=? LIMIT 1",
            (task_id,),
        ).fetchone()
        if row is not None and isinstance(row["actor"], str):
            return row["actor"]
        return None

    def _discovery_source_owners_locked(
        self,
        storage_id: str,
        source_path: str,
        *,
        storage_path: str | None = None,
        resource_library_id: str | None = None,
        source_fingerprint: str | None = None,
        source_version: SourceVersionEvidence | None = None,
        exclude_discovery_id: str | None,
    ) -> dict[str, object] | None:
        """A durable organizing admission that still owns one concrete source.

        A Files admission owns its source from admission until its organizing work
        is really settled.  That covers the queued/running/waiting walk, a frozen
        preparation whose exact plan summary is still waiting for the operator's
        confirmation, and a paused record.  It stops owning the source once a manual
        execution of its linked intent was admitted (that execution's own Task then
        owns the concrete source through its TaskItems) and once the admission itself
        settled as cancelled or failed.
        """

        clauses = ["d.storage_id=?", "d.status NOT IN (?, ?)"]
        parameters: list[object] = [
            storage_id,
            DiscoveryStatus.CANCELLED.value,
            DiscoveryStatus.FAILED.value,
        ]
        if exclude_discovery_id is not None:
            clauses.append("d.discovery_id<>?")
            parameters.append(exclude_discovery_id)
        # A confirmed execution of this work owns the source through its own
        # TaskItems, not through the admission any more.  This is decided as part of
        # the durable predicate rather than per fetched row: B46.3-05 requires the
        # *concrete source* question to be settled before any candidate truncation, so
        # a row that can never be an owner must not consume one of the bounded pages
        # the real owner needs in order to be found at all.
        clauses.append(
            "(d.intent_id IS NULL OR NOT EXISTS ("
            "SELECT 1 FROM manual_executions execution WHERE execution.intent_id=d.intent_id))"
        )
        # B46.3-05: the previous read took the 50 most recent discoveries and only
        # afterwards asked whether any of them held this exact source.  An owner that
        # older unrelated admissions had pushed out of that window then answered
        # "free", and a scheduled/Run-once entrance consumed a source a Files
        # admission still owned.  The concrete source is therefore matched *before*
        # any window applies: only rows this predicate proves relevant to the
        # requested source (or that carry no recorded identity at all) reach the
        # bounded read below, so ``LIMIT`` bounds the answer instead of the population
        # that contains it.  Nothing here replaces the bounded read with an unbounded
        # history load and no global source catalog is introduced: the predicate is
        # evaluated by SQLite against the same durable discovery rows and their
        # already-recorded identity evidence.
        #
        # B46.3-06: a row that *did* record the exact Storage-relative path of its own
        # scope entry has proven its concrete source, and two different canonical
        # paths are two different files (``A/One.mkv`` and ``B/One.mkv`` under two
        # library bindings of one Storage).  The library-relative ``progress``
        # document is therefore only the identity of an entry that recorded *no*
        # canonical path at all — a pre-change row, or an entry a pre-change record
        # extended after the amendment — and then only inside that record's own
        # immutable library binding.  Reading it unconditionally let a modern record
        # reach its per-row decision through a "legacy" branch and refuse a genuinely
        # different file for sharing a library-relative name.
        wanted = storage_path if storage_path is not None else source_path
        legacy_clauses = [
            "EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(d.progress_json) "
            "THEN json_extract(d.progress_json, '$.scopeEntries') END) scope "
            "WHERE json_extract(scope.value, '$.kind')='file' "
            "AND json_extract(scope.value, '$.path')=?)",
        ]
        legacy_parameters: list[object] = [source_path]
        if storage_path is not None:
            # A caller that *did* supply the concrete source proves every entry of
            # this record that recorded its own canonical path; only an entry that
            # recorded none is still the conservative legacy identity.
            legacy_clauses.append(
                "NOT EXISTS (SELECT 1 FROM json_each("
                "CASE WHEN json_valid(d.storage_scope_json) THEN d.storage_scope_json END"
                ") recorded WHERE json_extract(recorded.value, '$[0]')=?)"
            )
            legacy_parameters.append(source_path)
        if resource_library_id is not None:
            # The conservative legacy identity is the library-relative path *plus*
            # the record's own binding; without a comparable binding the answer
            # stays "owner" instead of releasing a live claim.
            legacy_clauses.append("d.resource_library_id=?")
            legacy_parameters.append(resource_library_id)
        clauses.append(
            "("
            # The exact confined Storage-relative path of every admitted scope entry
            # is the identity two valid bindings of one Storage agree on.
            "EXISTS (SELECT 1 FROM json_each("
            "CASE WHEN json_valid(d.storage_scope_json) THEN d.storage_scope_json END"
            ") pair WHERE json_extract(pair.value, '$[1]')=?)"
            # The exact sources a completed walk already recorded carry that same
            # canonical Storage path.
            " OR EXISTS (SELECT 1 FROM json_each("
            "CASE WHEN json_valid(d.sources_json) THEN d.sources_json END"
            ") entry WHERE json_extract(entry.value, '$.path')=?)"
            " OR (" + " AND ".join(legacy_clauses) + ")"
            ")"
        )
        parameters.extend((wanted, wanted, *legacy_parameters))
        rows = self._connection.execute(
            "SELECT d.discovery_id, d.actor, d.status, d.resource_library_id, "
            "d.progress_json, d.sources_json, d.intent_id, d.storage_scope_json, "
            "d.organize_task_id "
            "FROM media_discoveries d "
            "WHERE " + " AND ".join(clauses) + " "
            "ORDER BY d.created_at DESC, d.discovery_id DESC LIMIT 50",
            parameters,
        ).fetchall()
        for row in rows:
            try:
                progress = DiscoveryProgress.from_document(json.loads(row["progress_json"]))
            except Exception:
                continue
            if not progress.manual_selection:
                continue
            # The exactly recorded Storage-relative scope is the identity when the
            # record has one.  A record written before that amendment falls back to
            # its library-relative paths, which is the conservative legacy answer
            # for rows that never recorded the canonical form.
            try:
                recorded_scope = json.loads(row["storage_scope_json"] or "[]")
            except Exception:
                continue
            canonical = {
                str(item[0]): str(item[1])
                for item in (recorded_scope if isinstance(recorded_scope, list) else [])
                if isinstance(item, (list, tuple)) and len(item) == 2
            }
            # Every admitted entry's exact confined Storage path, plus the exact
            # sources a completed walk already recorded.  Comparing these makes two
            # valid bindings of one Storage agree on the concrete source.
            owned_paths: set[str] = set(canonical.values())
            # The comparable content version every recorded source proves, keyed by
            # its Storage path.  It comes from the durable fingerprint evidence
            # (size, modification instant, present provider validators), which is
            # the only same-semantic evidence two ResourceLibrary bindings of one
            # Storage can compare.  A record without it stays unknown.
            owned_versions: dict[str, SourceVersionEvidence] = {}
            try:
                for value in json.loads(row["sources_json"] or "[]"):
                    if not isinstance(value, dict) or not isinstance(value.get("path"), str):
                        continue
                    owned_paths.add(value["path"])
                    version = stored_source_version_evidence(value.get("fingerprintEvidence"))
                    if version is not None:
                        owned_versions[value["path"]] = version
            except Exception:
                pass
            matched = wanted if wanted in owned_paths else None
            if matched is None and (storage_path is None or source_path not in canonical):
                # Only an entry this record never recorded a canonical path for
                # falls back to the conservative legacy identity — its
                # library-relative file path.  An entry whose canonical path *is*
                # recorded has proven its concrete source, so a differing path is a
                # different file, not the same source under another name.  The
                # legacy answer never leaves the record's own binding: the predicate
                # above already required this record's ResourceLibrary when the
                # caller supplied one.
                legacy = {
                    entry.path
                    for entry in progress.scope_entries
                    if entry.kind is DiscoveryEntryKind.FILE
                }
                if source_path in legacy:
                    matched = source_path
            matched_version = owned_versions.get(matched) if matched else None
            # A replaced file is a *different* concrete source, so this work no
            # longer owns the physical file -- but only comparable evidence may
            # prove that.  Inside one binding the fingerprint is comparable too, so
            # an old record whose evidence document is incomplete still releases on
            # a proven different version instead of holding the path forever.
            replaced = source_version_is_known_different(source_version, matched_version)
            if not replaced and matched is not None and source_version is None:
                replaced = bool(
                    source_fingerprint is not None
                    and row["resource_library_id"] == resource_library_id
                    and matched_version is None
                    and (row["sources_json"] or "[]") != "[]"
                    and source_fingerprint
                    not in {
                        str(value.get("fingerprint"))
                        for value in json.loads(row["sources_json"] or "[]")
                        if isinstance(value, dict)
                        and value.get("path") == matched
                        and isinstance(value.get("fingerprint"), str)
                    }
                )
            if matched is not None and not replaced:
                if self._discovery_owner_still_holds_source_locked(
                    row,
                    storage_id=storage_id,
                    wanted=wanted,
                    source_path=source_path,
                    resource_library_id=resource_library_id,
                ):
                    return {
                        "kind": "discovery",
                        "discoveryId": row["discovery_id"],
                        "actor": row["actor"],
                        "status": row["status"],
                        "resourceLibraryId": row["resource_library_id"],
                        "path": source_path,
                    }
                # PATCH-20261109-3: this preparation no longer holds the exact
                # source (its linked flow ended, or that file recorded its own
                # durable outcome), so the bounded read continues: an older
                # candidate or a live TaskItem may still be the honest owner.
                continue
        return None

    def _discovery_owner_still_holds_source_locked(
        self,
        row: sqlite3.Row,
        *,
        storage_id: str,
        wanted: str,
        source_path: str,
        resource_library_id: str | None,
    ) -> bool:
        """Whether one matched discovery row still legally holds the source.

        PATCH-20261109-3: a Files preparation owns its sources through its
        *unfinished* organizing work, not through the mere existence of the
        record.  The judgment reads the same durable facts the confirmation
        boundary judges, so ownership and eligibility can never disagree:

        * A linked Task whose flow already reached a terminal status has ended
          as a whole — its preparation and summary lost every execution
          eligibility, so none of its sources are held any more.  The recorded
          failure, results and pins stay untouched history.
        * A still-unfinished Task releases exactly the sources whose own
          TaskItems all recorded settled outcomes (a failed/partial analysis
          sibling, an ignored or completed file); its waiting, four-type and
          queued siblings keep their exact ownership, so a normal
          ``completed`` discovery never releases a still-confirmable summary.

        A record without a linked Task (a legacy pre-Task row) and a record
        whose Task row cannot be read stay conservative owners: an unreadable
        state is never answered as "free".
        """

        task_id = row["organize_task_id"]
        if not isinstance(task_id, str) or not task_id:
            return True
        task = self._connection.execute(
            "SELECT status FROM tasks WHERE task_id=?",
            (task_id,),
        ).fetchone()
        if task is None:
            return True
        if task["status"] in _SETTLED_TASK_FLOW_STATUS_VALUES:
            return False
        items = self._connection.execute(
            "SELECT status FROM task_items WHERE task_id=? AND storage_id=? AND "
            "("
            "source_storage_path=? "
            "OR (source_storage_path IS NULL AND source_path=? "
            "AND resource_library_id=?)"
            ")",
            (
                task_id,
                storage_id,
                wanted,
                source_path,
                resource_library_id or "",
            ),
        ).fetchall()
        if not items:
            # The Task's own per-file rows have not been written yet (the work
            # is queued or mid-flight before its first item projection): the
            # preparation stays the conservative owner.
            return True
        settled = tuple(item.value for item in SETTLED_ITEM_STATUSES)
        return any(item["status"] not in settled for item in items)
