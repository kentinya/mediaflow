"""Persist discovery progress and settle cooperative control under the current claim."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import replace
from datetime import datetime

from mediaflow.domain.media_discovery import (
    REASON_SOURCE_ALREADY_OWNED,
    DiscoveryConflict,
    DiscoveryEntryKind,
    DiscoveryFindingKind,
    DiscoveryIncompleteReason,
    DiscoveryObservation,
    DiscoveryReasonCount,
    DiscoveryScopeEntry,
    DiscoveryStatus,
    DiscoveryUnavailable,
    MediaDiscovery,
    canonical_refusals,
    owned_source_refusal,
)
from mediaflow.domain.task_persistence import (
    PersistentTaskStatus,
)


def reserved_refusals(
    conflict: DiscoveryConflict,
) -> tuple[tuple[str, str | None, Mapping[str, object]], ...]:
    """The exact sources one in-transaction reservation found already owned.

    The repository publishes only bounded, secret-free evidence — the relative
    path and the publishable owner reference/principal fact — so nothing here can
    leak a fingerprint, a claim token, a pin or a physical Storage path.
    """

    reserved: list[tuple[str, str | None, Mapping[str, object]]] = []
    for value in getattr(conflict, "refused_sources", ()):
        if not isinstance(value, Mapping):
            continue
        path = value.get("path")
        if not isinstance(path, str) or not path:
            continue
        reserved.append(
            (
                path,
                value.get("storagePath") if isinstance(value.get("storagePath"), str) else None,
                dict(value),
            )
        )
    return tuple(reserved)


def without_reserved_sources(
    updated: MediaDiscovery,
    reserved: tuple[tuple[str, str | None, Mapping[str, object]], ...],
) -> tuple[MediaDiscovery, frozenset[str]]:
    """One projection with the reserved sources really removed.

    One decision serves both the first publication of a walk and every later
    settlement of that walk.  An in-transaction reservation alone only vetoes
    the single attempted write: the attempted projection is then carried into
    ``_merge_attempted_work`` and republished by a control/reconcile path that
    knows nothing about ownership.  Pruning here means a refused manifest can
    never be re-offered by any publication of this record.

    Three coordinates meet in this method and are deliberately kept apart:

    * ``path`` is the operator-facing ResourceLibrary-relative path.  It is
      what a refusal publishes, what the operator recognises, and the key
      this record's findings and stability observations are stored under.
    * ``storagePath`` is the exact *Storage*-relative key of the same source,
      which is what the durable ``sources`` manifest is keyed by
      (``Movies/Movies/Sub/One.mkv`` under root ``Movies``).

    The two are *not* interchangeable and must never be tried as alternatives:
    with a non-empty library root they differ, and a legitimate duplicate
    directory name can make one source's display path equal a *different*
    source's Storage key.  Treating both as candidate keys for one refusal
    therefore deleted an unrelated, genuinely free sibling.  One refusal
    therefore resolves exactly one manifest row, and only through the internal
    Storage key the repository proves for that same source.  There is
    deliberately no display-path fallback: every admitted manifest row is keyed
    by its Storage path, so a refusal without an internal key prunes nothing
    rather than inventing a key from a value that may name another real source.

    Returns the pruned projection and the exact ResourceLibrary-relative paths
    that were removed, so the caller can drop their matching stability
    observations (which are keyed by the same coordinate as findings, never by
    the Storage key).
    """

    manifest_paths = {
        source["path"]
        for source in updated.sources
        if isinstance(source, dict) and isinstance(source.get("path"), str)
    }
    refusals = list(updated.progress.refused_entries)
    known = {(item.path, item.kind.value) for item in refusals}
    # The exact Storage-relative manifest rows this refusal prunes.
    removed: set[str] = set()
    # The ResourceLibrary-relative coordinate of the same sources: findings and
    # observations are recorded against it, so only it may prune them.
    pruned_relative: set[str] = set()
    for path, storage_path, owned in reserved:
        # One refusal, one manifest identity: only the exact Storage key the
        # repository reported for *this* source can prune a manifest row.  An
        # absent or unmatched key prunes nothing, because reinterpreting the
        # display path as a key may delete a different real source.
        if isinstance(storage_path, str) and storage_path in manifest_paths:
            removed.add(storage_path)
            pruned_relative.add(path)
        entry = DiscoveryScopeEntry(path, DiscoveryEntryKind.FILE)
        if (entry.path, entry.kind.value) in known:
            continue
        refusals.append(owned_source_refusal(entry, owned, actor=updated.actor))
        known.add((entry.path, entry.kind.value))
    if not removed:
        # Nothing to prune: keep the projection exactly as it was so a
        # republish without a real manifest conflict never rewrites one.
        return updated, frozenset()
    counters = replace(
        updated.progress.counters,
        primary_sources=max(0, updated.progress.counters.primary_sources - len(removed)),
        excluded_entries=updated.progress.counters.excluded_entries + len(removed),
    )
    reasons = {item.reason: item for item in updated.progress.reasons}
    retained = [
        finding
        for finding in updated.progress.findings
        if not (finding.kind is DiscoveryFindingKind.PRIMARY and finding.path in pruned_relative)
    ]
    # One bounded reason increment per pruned source, keyed by the operator's
    # own coordinate, so the counts can never double-count two coordinate
    # strings of the same source.
    for path in sorted(pruned_relative):
        existing = reasons.get(REASON_SOURCE_ALREADY_OWNED)
        reasons[REASON_SOURCE_ALREADY_OWNED] = DiscoveryReasonCount(
            REASON_SOURCE_ALREADY_OWNED,
            1 if existing is None else existing.count + 1,
            existing.example_path if existing is not None else path,
        )
    remaining = tuple(
        source
        for source in updated.sources
        if not (isinstance(source.get("path"), str) and source["path"] in removed)
    )
    # A manifest that lost every observed source kept its truthful conclusion:
    # no eligible primary was admitted because the concrete sources already
    # belong to other unfinished work.  That is neither an empty scope nor a
    # successful discovery, so the phase says exactly that.
    phase = updated.progress.phase
    if not remaining and refusals:
        phase = "empty_excluded"
    return (
        replace(
            updated,
            sources=remaining,
            progress=replace(
                updated.progress,
                phase=phase,
                counters=counters,
                findings=tuple(retained),
                reasons=tuple(reasons.values()),
                refused_entries=canonical_refusals(tuple(refusals)),
            ),
        ),
        frozenset(pruned_relative),
    )


class DiscoveryProgressStore:
    def __init__(self, repository, clock: Callable[[], datetime]) -> None:
        self._repository = repository
        self._clock = clock

    _ORGANIZE_TASK_STATUS = {
        DiscoveryStatus.QUEUED: PersistentTaskStatus.PENDING,
        DiscoveryStatus.RUNNING: PersistentTaskStatus.RUNNING,
        DiscoveryStatus.WAITING_STABILITY: PersistentTaskStatus.RUNNING,
        DiscoveryStatus.ANALYZING: PersistentTaskStatus.RUNNING,
        DiscoveryStatus.COMPLETED: PersistentTaskStatus.RUNNING,
        DiscoveryStatus.PARTIAL_SUCCESS: PersistentTaskStatus.RUNNING,
        DiscoveryStatus.FAILED: PersistentTaskStatus.FAILED,
        DiscoveryStatus.CANCELLED: PersistentTaskStatus.CANCELLED,
    }

    def release_claim(self, discovery_id: str, claim_token: str) -> None:
        releaser = getattr(self._repository, "release_media_discovery_claim", None)
        if callable(releaser) and claim_token:
            try:
                releaser(discovery_id, claim_token)
            except Exception:
                # A claim that cannot be released simply expires on its lease;
                # the durable progress already published is unaffected.
                pass

    def cancel(
        self,
        discovery: MediaDiscovery,
        claim_token: str,
        *,
        observations: tuple[DiscoveryObservation, ...] = (),
    ) -> MediaDiscovery:
        """Record a cooperative cancellation that preserves every known finding.

        The transition is settled under the exact current claim, so a Worker
        whose lease was already taken over can never cancel the successor's
        work, and the settlement releases the claim in the same transaction.
        A returning owner that already completed bounded observations passes
        them here so the accepted cancellation keeps that work durable instead
        of discarding it.
        """

        now = self._clock()
        updated = replace(
            discovery,
            status=DiscoveryStatus.CANCELLED,
            version=discovery.version + 1,
            cancel_requested=True,
            claim_worker_id=None,
            claim_token=None,
            claim_expires_at=None,
            updated_at=now,
            progress=replace(
                discovery.progress,
                phase="cancelled",
                incomplete_reason=DiscoveryIncompleteReason.CANCELLED,
                message=(
                    "discovery was cancelled cooperatively; known findings are preserved and "
                    "no execution authority was created"
                ),
            ),
        )
        return self.settle_control(
            updated,
            expected_version=discovery.version,
            claim_token=claim_token,
            observations=observations,
        )

    def persist(
        self,
        discovery: MediaDiscovery,
        *,
        expected_version: int,
        claim_token: str | None = None,
        observations: tuple[DiscoveryObservation, ...] = (),
    ) -> MediaDiscovery:
        recorder = getattr(self._repository, "record_media_discovery_progress", None)
        if callable(recorder):
            persisted = recorder(
                discovery,
                expected_version=expected_version,
                claim_token=claim_token,
                observations=observations,
            )
        else:
            updater = getattr(self._repository, "update_media_discovery", None)
            if not callable(updater):
                raise DiscoveryUnavailable("durable media discovery storage is unavailable")
            persisted = updater(discovery, expected_version=expected_version)
        self._sync_organize_task(persisted)
        return persisted

    def _sync_organize_task(self, discovery: MediaDiscovery) -> None:
        """Keep the admitted organizing Task's aggregate state truthful.

        The Task admitted with this selection is the durable subject the operator
        sees in Running/All, so its status follows the real discovery stage instead
        of a fabricated one.  A completed or partial *walk* stays a running Task: the
        organizing work is not finished while its four-type decisions or its exact
        confirmation are still outstanding, and only a real execution outcome may
        settle it.

        This is an aggregate projection only.  It never grants execution authority,
        never creates an item and never mutates Storage.  A Task that already reached
        a terminal execution outcome is never reopened by a later publication.
        """

        task_id = discovery.organize_task_id
        if task_id is None:
            return
        getter = getattr(self._repository, "get_task", None)
        updater = getattr(self._repository, "update_task", None)
        if not callable(getter) or not callable(updater):
            return
        try:
            task = getter(task_id)
        except Exception:  # noqa: BLE001 - a missing Task is an honest absence
            return
        if task is None:
            return
        wanted = self._ORGANIZE_TASK_STATUS.get(discovery.status)
        if wanted is None or task.status is wanted:
            return
        terminal_task = {
            PersistentTaskStatus.COMPLETED,
            PersistentTaskStatus.COMPLETED,
            PersistentTaskStatus.CANCELLED,
            PersistentTaskStatus.FAILED,
        }
        if task.status in terminal_task and wanted in {
            PersistentTaskStatus.PENDING,
            PersistentTaskStatus.RUNNING,
        }:
            # A real execution already settled the Task.
            return
        now = self._clock()
        started = task.started_at
        if wanted is PersistentTaskStatus.RUNNING and started is None:
            started = now
        terminal = wanted in {
            PersistentTaskStatus.FAILED,
            PersistentTaskStatus.CANCELLED,
        }
        try:
            updater(
                replace(
                    task,
                    status=wanted,
                    updated_at=now,
                    started_at=started,
                    completed_at=now if terminal else task.completed_at,
                    error=(
                        (discovery.error or discovery.progress.message or None)
                        if terminal
                        else task.error
                    ),
                )
            )
        except Exception:  # noqa: BLE001 - a lost Task update is not a media fault
            return

    def settle_control(
        self,
        discovery: MediaDiscovery,
        *,
        expected_version: int,
        claim_token: str | None = None,
        observations: tuple[DiscoveryObservation, ...] = (),
    ) -> MediaDiscovery:
        """Settle one boundary and release the claim as one durable outcome.

        Status, progress, the stability observations that were part of the same
        atomic write and the claim release are one transaction, so an accepted
        cancellation or acknowledged pause can never leave an open record that
        no Worker is allowed to claim again, and can never discard the bounded
        work the returning owner had already completed.  When ``claim_token`` is
        supplied the settlement is fenced by the exact current claim, so a
        Worker that already lost its lease cannot pause, fail or cancel the
        successor's work.

        A settlement publishes a manifest too, so it obeys the same per-source
        ownership decision as the walk that produced it.  When the durable boundary
        refuses a source another unfinished work owns, that source is removed with
        its per-item refusal and the settlement is retried once; it is never
        reported as a control failure, because the operator's pause/cancel/fail is
        still legitimate and the record still has to be settled.
        """

        settler = getattr(self._repository, "settle_media_discovery_control", None)
        if not callable(settler):
            return self.persist(
                discovery,
                expected_version=expected_version,
                claim_token=claim_token,
                observations=observations,
            )
        try:
            return settler(
                discovery,
                expected_version=expected_version,
                claim_token=claim_token,
                observations=observations,
            )
        except DiscoveryConflict as conflict:
            reserved = reserved_refusals(conflict)
            if not reserved:
                raise
            pruned, removed = without_reserved_sources(discovery, reserved)
            if not removed:
                # The manifest does not hold the refused row (a repeated
                # settlement or a record whose row was already dropped), so the
                # refusal is already durable and the settlement adds nothing.
                return discovery
            return settler(
                pruned,
                expected_version=expected_version,
                claim_token=claim_token,
                observations=tuple(
                    observation for observation in observations if observation.path not in removed
                ),
            )

    def read(self, discovery_id: str) -> MediaDiscovery | None:
        reader = getattr(self._repository, "get_media_discovery", None)
        if not callable(reader):
            return None
        return reader(discovery_id)
