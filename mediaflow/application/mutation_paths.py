"""Exact Storage paths one confirmed organize attempt may mutate.

The helpers are shared by the Files execution service and the automatic
pipeline so a recorded unverified effect protects the same primary, attachment
and transitional locations at every organizing entrance.
"""

from __future__ import annotations

import posixpath
from collections.abc import Sequence

from mediaflow.domain.organizer import OrganizePlan, PlanOperation
from mediaflow.domain.task_persistence import PersistentResultRecord

PathKey = tuple[str, str]


def plan_mutation_paths(plan: OrganizePlan) -> tuple[PathKey, ...]:
    """Every exact Storage path one plan may touch.

    Besides the planned source, target and attachment paths this includes the
    transitional location of a same-Storage Move that also renames: OpenList
    chains that Move as one native move plus one native rename, so the source
    name may still exist under the target directory until the rename settles.
    """

    source_path = plan.source_location.path if plan.source_location else plan.source
    target_path = plan.destination_location.path if plan.destination_location else plan.target
    values: set[PathKey] = {
        (plan.source_storage_id, source_path),
        (plan.target_storage_id, target_path),
    }
    for attachment in plan.attachment_plans:
        values.add((attachment.source.storage_id, attachment.source.path))
        values.add((attachment.destination.storage_id, attachment.destination.path))
    if plan.operation is PlanOperation.MOVE:
        _add_intermediate(
            values,
            plan.source_storage_id,
            plan.target_storage_id,
            source_path,
            target_path,
        )
        for attachment in plan.attachment_plans:
            _add_intermediate(
                values,
                attachment.source.storage_id,
                attachment.destination.storage_id,
                attachment.source.path,
                attachment.destination.path,
            )
    return tuple(sorted(values))


def result_mutation_paths(result: PersistentResultRecord) -> tuple[PathKey, ...]:
    """Durable paths one recorded Result's mutation may have touched.

    The Result keeps the exact source, final destination and each attachment
    outcome after a restart.  A same-Storage Move still exposes the
    transitional location derived from those exact identities.
    """

    values: set[PathKey] = set()
    if result.source_path:
        values.add((result.source_storage_id, result.source_path))
    # A source cleanup's unconfirmed deletion keeps that exact path protected
    # even after a restart, because the Result is the durable evidence.
    for path in unverified_cleanup_paths(result.uncertain_effects):
        values.add((result.source_storage_id, path))
    if result.destination_storage_id is not None and result.destination_path:
        values.add((result.destination_storage_id, result.destination_path))
    for attachment in result.attachment_results:
        source_storage_id = attachment.get("source_storage_id")
        destination_storage_id = attachment.get("destination_storage_id")
        source_path = attachment.get("source_path")
        destination_path = attachment.get("destination_path")
        if isinstance(source_storage_id, str) and isinstance(source_path, str) and source_path:
            values.add((source_storage_id, source_path))
        if (
            isinstance(destination_storage_id, str)
            and isinstance(destination_path, str)
            and destination_path
        ):
            values.add((destination_storage_id, destination_path))
    if result.operation == PlanOperation.MOVE.value:
        if result.destination_storage_id is not None and result.destination_path:
            _add_intermediate(
                values,
                result.source_storage_id,
                result.destination_storage_id,
                result.source_path,
                result.destination_path,
            )
        for attachment in result.attachment_results:
            source_storage_id = attachment.get("source_storage_id")
            destination_storage_id = attachment.get("destination_storage_id")
            source_path = attachment.get("source_path")
            destination_path = attachment.get("destination_path")
            if all(
                isinstance(value, str) and value
                for value in (
                    source_storage_id,
                    destination_storage_id,
                    source_path,
                    destination_path,
                )
            ):
                _add_intermediate(
                    values,
                    source_storage_id,
                    destination_storage_id,
                    source_path,
                    destination_path,
                )
    return tuple(sorted(values))


#: Effect certainties whose last recorded attempt may have reached Storage
#: without proving its final state.
UNPROVED_EFFECT_CERTAINTIES = frozenset({"attempted_unverified", "unknown"})

#: One exact source-Storage path whose admitted delete ended without proof.
UNVERIFIED_CLEANUP_PATH_PREFIX = "unverified_cleanup_path:"


def unverified_cleanup_paths(uncertain_effects: Sequence[object]) -> tuple[str, ...]:
    """The exact cleanup paths one Result recorded as unproved deletions."""

    values: list[str] = []
    for value in uncertain_effects or ():
        if not isinstance(value, str) or not value.startswith(UNVERIFIED_CLEANUP_PATH_PREFIX):
            continue
        path = value[len(UNVERIFIED_CLEANUP_PATH_PREFIX) :]
        if path and path not in values:
            values.append(path)
    return tuple(values)


def unproved_mutation_paths(
    results: Sequence[PersistentResultRecord], *, exclude_item_id: str | None = None
) -> tuple[PathKey, ...]:
    """Paths whose last recorded Result of this Task leaves an effect unproved."""

    values: set[PathKey] = set()
    for result in results:
        if result.item_id == exclude_item_id:
            continue
        if result.effect_certainty not in UNPROVED_EFFECT_CERTAINTIES:
            continue
        values.update(result_mutation_paths(result))
    return tuple(sorted(values))


def mutation_paths_conflict(paths: Sequence[PathKey], protected: Sequence[PathKey]) -> bool:
    """Whether any exact path overlaps a protected one in the same Storage."""

    return any(
        storage_id == other_storage
        and (path == other or path.startswith(f"{other}/") or other.startswith(f"{path}/"))
        for storage_id, path in paths
        for other_storage, other in protected
    )


def _add_intermediate(
    values: set[PathKey],
    source_storage_id: str,
    target_storage_id: str,
    source_path: str,
    target_path: str,
) -> None:
    if source_storage_id != target_storage_id:
        return
    source_name = posixpath.basename(source_path)
    target_parent = posixpath.dirname(target_path)
    if (
        source_name
        and target_parent
        and source_name != posixpath.basename(target_path)
        and posixpath.dirname(source_path) != target_parent
    ):
        values.add((target_storage_id, posixpath.join(target_parent, source_name)))
