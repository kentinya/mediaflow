"""Worker traversal and metadata-only Storage access for media discovery."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import replace
from datetime import datetime, timedelta

from mediaflow.application.attachments import AttachmentDiscovery
from mediaflow.application.media_discovery_progress import (
    DiscoveryProgressStore,
    reserved_refusals,
    without_reserved_sources,
)
from mediaflow.application.scan_filters import (
    TEMPORARY_SUFFIXES,
    ManualEntryVerdict,
    ManualFolderPolicy,
    ObservedSource,
    ScanEntryVerdict,
    StabilityVerdict,
    entry_extension,
    excluded_directory,
    stability_verdict,
    stability_wait_seconds,
)
from mediaflow.domain.manual_organize import (
    ManualIntentError,
    ManualSourceIdentity,
)
from mediaflow.domain.media_discovery import (
    MAX_DISCOVERY_REFUSALS,
    REASON_SOURCE_ALREADY_OWNED,
    DiscoveryBudgets,
    DiscoveryConflict,
    DiscoveryCounters,
    DiscoveryEntryKind,
    DiscoveryFinding,
    DiscoveryFindingKind,
    DiscoveryIncompleteReason,
    DiscoveryObservation,
    DiscoveryOwnershipLost,
    DiscoveryProgress,
    DiscoveryReasonCount,
    DiscoveryRefusedEntry,
    DiscoveryScopeEntry,
    DiscoveryStatus,
    MediaDiscovery,
    canonical_refusals,
    discovery_budget_limited,
    discovery_material_refusal,
    owned_source_refusal,
)
from mediaflow.domain.organizer import StorageLocation
from mediaflow.domain.source_evidence import (
    OccurrenceState,
    SourceVersionEvidence,
    canonical_source_path,
    occurrence_id_for,
    source_fingerprint,
    source_version_evidence,
)
from mediaflow.domain.storage import (
    Storage,
    StorageEntry,
    StorageEntryType,
    StorageError,
)

_REASON_TEMPORARY = "temporary_file"
_REASON_UNSUPPORTED_EXTENSION = "unsupported_extension"
_REASON_PRIMARY_EXTENSION = "unsupported_extension"
_REASON_EXCLUDED_RULE = "configured_exclude"
_REASON_EXCLUDED_EXTENSION = "excluded_extension_rule"
_REASON_NOT_INCLUDED = "not_included"
_REASON_UNSUPPORTED_TYPE = "unsupported_entry_type"
_REASON_SYMLINK = "symbolic_link"
_REASON_UNREADABLE = "unreadable_directory"
_REASON_UNSTABLE_AGE = "waiting_minimum_age"
_REASON_UNSTABLE_SIZE = "waiting_stable_size"
_REASON_CHANGED = "source_changed_since_observation"
_REASON_DEPTH = "configured_depth_exceeded"
_REASON_UNSAFE_ENTRY = "unsafe_provider_entry"
_REASON_CURSOR = "repeated_provider_cursor"
_REASON_SAFETY_DEPTH = "safety_depth_limit"
_REASON_BATCH_FULL = "primary_batch_full"
_REASON_PER_RUN_LIMIT = "per_run_file_limit"


def join_source_path(root: str, relative: str) -> str:
    root_value = (root or "").strip("/")
    if not root_value:
        return relative
    return f"{root_value}/{relative}" if relative else root_value


def source_exclusion_reason(verdict: object, entry: StorageEntry) -> str:
    """Map one entry verdict onto the bounded reason vocabulary.

    The two verdict enums are mapped separately on purpose: both describe
    an extension/rule exclusion with overlapping string values, so folding
    them into one dict would silently pick the wrong operator reason.
    """

    if verdict is ManualEntryVerdict.EXCLUDED_TEMPORARY:
        return _REASON_TEMPORARY
    if verdict is ManualEntryVerdict.EXCLUDED_EXTENSION:
        return _REASON_EXCLUDED_EXTENSION
    if verdict is ManualEntryVerdict.EXCLUDED_PRIMARY_EXTENSION:
        # Inside a deliberately selected folder, the configured primary-media
        # extension set is the one automatic filter RO-2 keeps, so a picture,
        # subtitle or NFO is reported with the same "not a primary media
        # extension" vocabulary an automatic walk uses.
        return _REASON_PRIMARY_EXTENSION
    if verdict is ScanEntryVerdict.EXCLUDED_EXTENSION:
        return (
            _REASON_TEMPORARY
            if entry.name.lower().endswith(TEMPORARY_SUFFIXES)
            else _REASON_UNSUPPORTED_EXTENSION
        )
    if verdict is ScanEntryVerdict.EXCLUDED_RULE:
        return _REASON_EXCLUDED_RULE
    if verdict is ScanEntryVerdict.NOT_INCLUDED:
        return _REASON_NOT_INCLUDED
    return _REASON_UNSUPPORTED_TYPE


class DiscoveryWalk:
    """Expand one pinned scope in a claim-fenced, bounded Worker pass."""

    def __init__(
        self,
        repository,
        intent_service,
        progress: DiscoveryProgressStore,
        *,
        budgets: DiscoveryBudgets,
        clock: Callable[[], datetime],
        monotonic: Callable[[], float],
        begin_preparation_analysis: Callable[[MediaDiscovery], MediaDiscovery],
    ) -> None:
        self._repository = repository
        self._intent_service = intent_service
        self._progress = progress
        self._budgets = budgets
        self._clock = clock
        self._monotonic = monotonic
        self._begin_preparation_analysis = begin_preparation_analysis

    def advance(
        self,
        discovery: MediaDiscovery,
        claim_token: str,
        storage: Storage,
        library,
        runtime,
        heartbeat: Callable[[], bool] | None,
    ) -> MediaDiscovery:
        progress = discovery.progress
        batch_scan = (
            progress.manual_selection
            and discovery.auto_prepare
            and discovery.definition_origin is None
            and discovery.budgets.cap_primary_sources
        )
        primary_bound = discovery.budgets.max_primary_sources
        counters = progress.counters
        pending_files = list(progress.pending_files)
        pending_directories = list(progress.pending_directories)
        active_directory = progress.active_directory
        active_cursor = progress.active_cursor
        seen_cursors = list(progress.active_cursors_seen)
        # The manifest is keyed by the exact ResourceLibrary-relative source
        # path, so a repeated provider page, a repeated observation pass or a
        # resumed Worker can never admit the same ordinary source twice.  The
        # first durable identity/stability evidence wins.
        sources: dict[str, dict[str, object]] = {}
        # A Files stability pass must count only sources it re-observed: a
        # source from a later directory cannot fill this pass's quota early.
        for item in () if batch_scan else discovery.sources:
            path = item.get("path")
            if isinstance(path, str) and path and path not in sources:
                sources[path] = dict(item)
        findings = list(progress.findings)
        reasons = {item.reason: item for item in progress.reasons}
        # RO-2: a deliberate Files selection keeps the configured primary-media
        # extension set (video by default) inside its folder expansion while
        # dropping the automatic include/exclude/match vetoes.  Every other
        # admission (definition-bound Run once and every record written before
        # this amendment) keeps `automatic=True` and therefore the completely
        # unchanged filtering.
        folder_policy = ManualFolderPolicy(library, automatic=not progress.manual_selection)
        # Material refusals are durable and monotonic: an ordinary read failure
        # in another subtree must never erase an earlier budget/safety/cursor
        # refusal, in either order or across a restart.  They are persisted
        # separately from the *current* incomplete reason and are the single
        # authority that disables Finalize.
        refusals = list(progress.refusal_reasons)
        observations: list[DiscoveryObservation] = []
        previous = self._load_observations(discovery.discovery_id)
        stable_since: dict[str, datetime] = {}
        # The candidate paths this pass actually observed, so a fully completed
        # pass can drop a previously eligible source that disappeared.
        observed_candidates: set[str] = set()
        if not pending_files and not pending_directories:
            # A later observation pass re-walks the exact admitted scope so a
            # not-yet-proven stable-size interval can be established.  The walk
            # is idempotent by path and every counter is carried forward.
            pending_files = [
                entry.path
                for entry in progress.scope_entries
                if entry.kind is DiscoveryEntryKind.FILE
            ]
            pending_directories = [
                entry.path
                for entry in progress.scope_entries
                if entry.kind is DiscoveryEntryKind.DIRECTORY
            ]
        direct_by_parent: dict[str, list[str]] = {}
        if batch_scan:
            # Explicit selections keep priority and their exact-file verdict.
            # List their parents only for association, not for sibling discovery.
            for relative in pending_files:
                parent = relative.rpartition("/")[0]
                direct_by_parent.setdefault(parent, []).append(relative)
            pending_directories = [*direct_by_parent, *pending_directories]
            pending_files = []
        started = self._monotonic()
        incomplete = progress.incomplete_reason
        status = DiscoveryStatus.RUNNING
        stop = False
        degraded = False
        # A file the admitted scope names but that cannot be observed is a real
        # incomplete scope, exactly like an unreadable directory: the operator
        # must explicitly review the known subset instead of being told the
        # whole selection was discovered.  It is deliberately *not* a material
        # refusal, so the reviewed subset keeps its legal Finalize path.
        observation_degraded = False
        # The unstable count describes the *current* observation pass (what is
        # still waiting for stability), not a cumulative tally of every earlier
        # pass; excluded/error counters stay cumulative totals.
        pass_unstable: set[str] = set()
        # The remaining real interval each still-waiting source needs.  The
        # shortest one becomes the durable re-observation deadline.
        wait_seconds: list[tuple[str, float]] = []
        directory_candidates: dict[str, dict[str, object]] = {}
        # The file entries observed in the directory currently being walked and
        # in the whole pass.  The authoritative attachment association is
        # evaluated over the real same-directory entry set exactly as the exact
        # Preview does, and it is applied as soon as a directory is finished so
        # a matching sidecar can never inflate the primary count mid-walk.
        directory_entries: list[tuple[str, int, StorageEntry]] = []
        # Every exact regular-file observation participating in this pass,
        # including an explicitly selected file that the API stats directly.
        # Keying by ResourceLibrary-relative path makes overlap between direct
        # selection and a later directory page idempotent.
        observed_file_entries: dict[str, tuple[str, int, StorageEntry]] = {}

        def bump(reason_value: str, path: str) -> None:
            existing = reasons.get(reason_value)
            if existing is None:
                reasons[reason_value] = DiscoveryReasonCount(reason_value, 1, path)
            else:
                reasons[reason_value] = replace(existing, count=existing.count + 1)

        def refuse(reason: DiscoveryIncompleteReason) -> None:
            """Record one durable, monotonic material refusal.

            A material refusal survives a later ordinary read failure in another
            subtree, a later pass and a restart.  It is the single authority that
            keeps Finalize disabled, so a truncated prefix can never be frozen.
            """

            if reason not in refusals and len(refusals) < MAX_DISCOVERY_REFUSALS:
                refusals.append(reason)

        def note(kind: DiscoveryFindingKind, path: str, why: str, entry, depth: int) -> None:
            if len(findings) >= self._budgets.max_findings:
                return
            findings.append(
                DiscoveryFinding(
                    kind,
                    path,
                    why,
                    entry.size if isinstance(entry, StorageEntry) else None,
                    entry.modified_at if isinstance(entry, StorageEntry) else None,
                    depth,
                )
            )

        # Sources discovered inside this admitted walk that an existing unfinished
        # organizing work already owns.  They are refused per source with that
        # work's own reference and never execute twice.
        retained: list[DiscoveryRefusedEntry] = []
        owner_finder = getattr(self._repository, "find_owned_source_work", None)

        def refusal_for_owned_source(
            relative: str,
            observed_fingerprint: str | None,
            observed_version: SourceVersionEvidence | None,
        ) -> DiscoveryRefusedEntry | None:
            if not callable(owner_finder):
                return None
            owned = owner_finder(
                storage_id=library.storage_id,
                source_path=relative,
                storage_path=canonical_source_path(library.root_path, relative),
                resource_library_id=library.library_id,
                source_fingerprint=observed_fingerprint,
                source_version=observed_version,
                exclude_task_id=discovery.organize_task_id,
                exclude_discovery_id=discovery.discovery_id,
            )
            if owned is None:
                return None
            entry_scope = DiscoveryScopeEntry(relative, DiscoveryEntryKind.FILE)
            return owned_source_refusal(entry_scope, owned, actor=discovery.actor)

        def observe(
            relative: str,
            depth: int,
            entry: StorageEntry | None,
            *,
            direct: bool = False,
        ) -> StorageEntry | None:
            """Observe one candidate and return its exact file entry for association.

            ``direct`` marks a path the operator selected by name rather than one
            a folder walk found.  A deliberate selection is admitted unless it is
            explicitly excluded (temporary suffix or configured extension rule);
            the automatic extension allowlist/include/match filters keep their
            unchanged meaning for folder expansion only.
            """

            nonlocal counters, observation_degraded
            observed_candidates.add(relative)
            if entry is None:
                try:
                    entry = storage.stat(join_source_path(library.root_path, relative))
                except (StorageError, OSError, ValueError, KeyError):
                    bump(_REASON_UNREADABLE, relative)
                    note(DiscoveryFindingKind.ERROR, relative, _REASON_UNREADABLE, None, depth)
                    counters = replace(counters, error_entries=counters.error_entries + 1)
                    # The path was seen but its current identity is unknown: it
                    # must not survive in the manifest merely because it was
                    # observed before.
                    sources.pop(relative, None)
                    # A source the admitted scope names but that cannot be
                    # observed makes the walk incomplete: the operator must
                    # explicitly review the known subset, never be told the
                    # whole admitted scope was discovered.
                    observation_degraded = True
                    return None
                if self._admit_stat_entry(entry, relative, library) is None:
                    # A provider ``stat`` that answers for a different path than
                    # the one requested is never normalized into authority.
                    bump(_REASON_UNSAFE_ENTRY, relative)
                    note(
                        DiscoveryFindingKind.ERROR,
                        getattr(entry, "path", relative),
                        _REASON_UNSAFE_ENTRY,
                        entry,
                        depth,
                    )
                    counters = replace(counters, error_entries=counters.error_entries + 1)
                    sources.pop(relative, None)
                    return None
            if entry.entry_type is StorageEntryType.SYMLINK:
                bump(_REASON_SYMLINK, relative)
                note(DiscoveryFindingKind.EXCLUDED, relative, _REASON_SYMLINK, entry, depth)
                counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                sources.pop(relative, None)
                return None
            if entry.entry_type is not StorageEntryType.FILE:
                bump(_REASON_UNSUPPORTED_TYPE, relative)
                note(
                    DiscoveryFindingKind.EXCLUDED, relative, _REASON_UNSUPPORTED_TYPE, entry, depth
                )
                counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                sources.pop(relative, None)
                return None
            verdict = folder_policy.file_verdict(relative, entry, direct=direct)
            # A deliberate selection is admitted unless it is explicitly
            # excluded, so `ManualEntryVerdict.ADMITTED` is not a refusal.
            admitted = (
                verdict is ManualEntryVerdict.ADMITTED
                if isinstance(verdict, ManualEntryVerdict)
                else verdict is ScanEntryVerdict.CANDIDATE
            )
            if not admitted:
                why = source_exclusion_reason(verdict, entry)
                bump(why, relative)
                note(DiscoveryFindingKind.EXCLUDED, relative, why, entry, depth)
                counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                sources.pop(relative, None)
                # The real Preview attachment matcher reads the same directory
                # entries even when a file is excluded as an independent
                # source. Keep this exact observed entry available to that
                # matcher; it can never become a source because it is absent
                # from ``sources``.
                return entry
            observed = source_fingerprint(library.storage_id, library.library_id, entry)
            if observed.state is not OccurrenceState.VERIFIED or observed.value is None:
                bump(_REASON_UNREADABLE, relative)
                note(DiscoveryFindingKind.ERROR, relative, _REASON_UNREADABLE, entry, depth)
                counters = replace(counters, error_entries=counters.error_entries + 1)
                sources.pop(relative, None)
                return entry
            now = self._clock()
            if batch_scan:
                directory_candidates[relative] = self._source_identity(
                    library, entry, relative, observed, now
                )
            prior = previous.get(relative)
            verdict = stability_verdict(
                library,
                entry,
                now=now,
                previous=prior,
                stable_since=stable_since.get(relative),
                observed_value=observed.value,
            )
            prior_since = prior.stable_since if prior is not None else None
            if verdict is StabilityVerdict.STABLE:
                resolved_since = (
                    stable_since.get(relative)
                    or prior_since
                    or (prior.observed_at if prior is not None else now)
                )
            elif (
                verdict is StabilityVerdict.UNSTABLE_SIZE
                and prior is not None
                and prior.matches(entry, observed.value)
            ):
                # The observable identity is unchanged; the interval keeps
                # running from the first unchanged observation.
                resolved_since = stable_since.get(relative) or prior_since or prior.observed_at
            else:
                # A changed source (or a first observation) starts no interval.
                resolved_since = None
            observations.append(
                DiscoveryObservation(
                    relative,
                    entry.size,
                    entry.modified_at,
                    observed.value,
                    now,
                    resolved_since,
                )
            )
            if verdict is StabilityVerdict.STABLE:
                # RO-2/AC-3: a source an *unfinished* organizing work already owns
                # is not admitted a second time.  A folder is admitted as outer work
                # before traversal, so this per-source check happens here, inside the
                # admitted task's own bounded walk — never as a pre-task traversal and
                # never inside a database transaction that spans Storage I/O.  The
                # exact existing work is reported so the operator opens it instead of
                # starting a duplicate.
                owner = refusal_for_owned_source(
                    relative,
                    observed.value,
                    source_version_evidence(entry),
                )
                if owner is not None:
                    bump(REASON_SOURCE_ALREADY_OWNED, relative)
                    note(
                        DiscoveryFindingKind.EXCLUDED,
                        relative,
                        REASON_SOURCE_ALREADY_OWNED,
                        entry,
                        depth,
                    )
                    counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                    sources.pop(relative, None)
                    retained.append(owner)
                    return entry
                # One exact source per admitted Storage/ResourceLibrary/path:
                # a repeated page or a repeated observation pass keeps the first
                # durable identity and never appends a second copy.
                sources.setdefault(
                    relative,
                    directory_candidates[relative]
                    if batch_scan
                    else self._source_identity(library, entry, relative, observed, now),
                )
                note(
                    DiscoveryFindingKind.PRIMARY, relative, "eligible_primary_source", entry, depth
                )
            else:
                why = {
                    StabilityVerdict.UNSTABLE_AGE: _REASON_UNSTABLE_AGE,
                    StabilityVerdict.UNSTABLE_SIZE: _REASON_UNSTABLE_SIZE,
                    StabilityVerdict.UNSTABLE_CHANGED: _REASON_CHANGED,
                }[verdict]
                bump(why, relative)
                note(DiscoveryFindingKind.UNSTABLE, relative, why, entry, depth)
                pass_unstable.add(relative)
                # The real interval still required before a later observation
                # could prove this source stable.  The shortest one is the
                # durable re-observation deadline, so waiting work is never
                # reclaimed in a busy loop.
                wait_seconds.append(
                    (
                        relative,
                        stability_wait_seconds(
                            library,
                            entry,
                            now=now,
                            unchanged_previous=prior is not None
                            and prior.matches(entry, observed.value),
                            observed_since=resolved_since,
                        ),
                    )
                )
                # A previously eligible source that is no longer proven stable
                # cannot survive merely because its path was seen before.
                sources.pop(relative, None)

            return entry

        def demote_observed_attachment_groups(directories: set[str] | None = None) -> None:
            """Apply the production matcher to each exact observed directory.

            A mixed selection can contain files observed by ``stat`` alongside
            files from a walked directory. Grouping the complete observed set
            before checking the primary bound lets those two entrances share
            the same association, while never listing an unselected directory.
            """

            grouped: dict[str, dict[str, tuple[str, int, StorageEntry]]] = {}
            for relative, item in observed_file_entries.items():
                directory = relative.rsplit("/", 1)[0] if "/" in relative else ""
                if directories is not None and directory not in directories:
                    continue
                grouped.setdefault(directory, {})[relative] = item
            for directory in sorted(grouped):
                entries = [grouped[directory][path] for path in sorted(grouped[directory])]
                self._demote_attachments(
                    runtime,
                    library,
                    entries,
                    sources,
                    snapshot_id=discovery.snapshot_id,
                    snapshot_digest=discovery.snapshot_digest,
                )

        explicit_files_associated = False
        while not stop:
            if heartbeat is not None and not heartbeat():
                # The lease was taken over by another Worker.  The old owner
                # must stop *without writing*: publishing a pause, a failure or
                # a claim release here would rewrite the successor's ownership
                # and could leave the record with no valid native continuation.
                raise DiscoveryOwnershipLost(
                    "this Worker lost the discovery claim before its next publication",
                    details={"discoveryId": discovery.discovery_id},
                )
            elapsed = self._monotonic() - started
            if elapsed >= self._remaining_active(counters):
                if not batch_scan:
                    counters = replace(counters, active_seconds=counters.active_seconds + elapsed)
                incomplete = DiscoveryIncompleteReason.TIME_LIMIT
                refuse(incomplete)
                status = DiscoveryStatus.PARTIAL_SUCCESS
                break
            if (
                batch_scan
                and active_directory is None
                and not degraded
                and counters.visited_entries <= self._budgets.max_visited_entries
            ):
                if len(sources) >= primary_bound or not pending_directories:
                    if pending_directories:
                        bump(_REASON_BATCH_FULL, pending_directories[0])
                    status = DiscoveryStatus.COMPLETED
                    break
            if counters.visited_entries >= self._budgets.max_visited_entries:
                incomplete = DiscoveryIncompleteReason.ENTRY_LIMIT
                refuse(incomplete)
                status = DiscoveryStatus.PARTIAL_SUCCESS
                break
            if counters.page_fetches >= self._budgets.max_page_fetches:
                incomplete = DiscoveryIncompleteReason.PAGE_LIMIT
                refuse(incomplete)
                status = DiscoveryStatus.PARTIAL_SUCCESS
                break
            if pending_files:
                relative = pending_files.pop(0)
                observed_entry = observe(relative, 0, None, direct=True)
                if observed_entry is not None:
                    observed_file_entries.setdefault(relative, (relative, 0, observed_entry))
                continue
            if active_directory is None:
                if not batch_scan and not explicit_files_associated:
                    explicit_directories = {
                        relative.rsplit("/", 1)[0] if "/" in relative else ""
                        for relative in observed_file_entries
                    }
                    demote_observed_attachment_groups(explicit_directories)
                    explicit_files_associated = True
                    if not discovery.budgets.cap_primary_sources and self._over_primary_limit(
                        sources, discovery.budgets.max_primary_sources, bump, note
                    ):
                        incomplete = DiscoveryIncompleteReason.PRIMARY_LIMIT
                        refuse(incomplete)
                        status = DiscoveryStatus.PARTIAL_SUCCESS
                        break
                # The previous directory is fully walked (or was abandoned):
                # apply the production attachment association over its real
                # observed entries, so a *proven* sidecar is never counted as an
                # independent primary.  The primary bound is then evaluated
                # against the true primary set, never against candidates that
                # the existing association is about to demote.
                if not batch_scan and directory_entries:
                    walked_directories = {
                        relative.rsplit("/", 1)[0] if "/" in relative else ""
                        for relative, _, _ in directory_entries
                    }
                    demote_observed_attachment_groups(walked_directories)
                    directory_entries = []
                    if not discovery.budgets.cap_primary_sources and self._over_primary_limit(
                        sources, discovery.budgets.max_primary_sources, bump, note
                    ):
                        incomplete = DiscoveryIncompleteReason.PRIMARY_LIMIT
                        refuse(incomplete)
                        status = DiscoveryStatus.PARTIAL_SUCCESS
                        stop = True
                        break
                if not pending_directories:
                    if not degraded:
                        status = DiscoveryStatus.COMPLETED
                    break
                if counters.visited_directories >= self._budgets.max_visited_directories:
                    # A *directory* budget counts distinct directories entered,
                    # not provider pages: a directory already being paged
                    # through is one opened directory and never exhausts this
                    # bound.  The bound is evaluated only when the walk is about
                    # to enter a genuinely new directory.
                    incomplete = DiscoveryIncompleteReason.DIRECTORY_LIMIT
                    refuse(incomplete)
                    status = DiscoveryStatus.PARTIAL_SUCCESS
                    break
                # The previous directory is fully walked: apply the production
                # attachment association, so a sidecar matching an admitted main
                # file is never counted as an independent primary.
                active_directory = pending_directories.pop(0)
                if (
                    batch_scan
                    and active_directory not in direct_by_parent
                    and active_directory.count("/") + 1 > self._budgets.max_depth
                ):
                    depth = active_directory.count("/")
                    bump(_REASON_SAFETY_DEPTH, active_directory)
                    note(
                        DiscoveryFindingKind.TRUNCATED,
                        active_directory,
                        _REASON_SAFETY_DEPTH,
                        None,
                        depth,
                    )
                    counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                    incomplete = DiscoveryIncompleteReason.SAFETY_DEPTH_LIMIT
                    refuse(incomplete)
                    status = DiscoveryStatus.PARTIAL_SUCCESS
                    break
                active_cursor = None
                seen_cursors = []
                # One *directory* is counted exactly once, when the walk first
                # enters it.  Every further page of that same directory is a
                # page fetch, not a new directory: counting pages here made a
                # single large directory look like a thousand directories and
                # stopped the walk at the directory bound.
                counters = replace(counters, visited_directories=counters.visited_directories + 1)
            directory = active_directory
            direct_parent = directory in direct_by_parent
            page, failure, cursor_problem = self._list_page(
                storage, library, directory, active_cursor
            )
            counters = replace(counters, page_fetches=counters.page_fetches + 1)
            if failure is not None or cursor_problem is not None:
                why = cursor_problem or _REASON_UNREADABLE
                bump(why, directory)
                note(DiscoveryFindingKind.ERROR, directory, why, None, 0)
                counters = replace(counters, error_entries=counters.error_entries + 1)
                if cursor_problem is not None:
                    incomplete = DiscoveryIncompleteReason.CURSOR_REPEATED
                    refuse(incomplete)
                elif not any(discovery_budget_limited(item) for item in refusals):
                    # An ordinary read failure is the *current* fact, but it
                    # must never overwrite an already durable material refusal
                    # (budget, safety depth, cyclic cursor or unsafe entry).
                    incomplete = DiscoveryIncompleteReason.READ_FAILURE
                status = DiscoveryStatus.PARTIAL_SUCCESS
                degraded = True
                if batch_scan:
                    if incomplete is DiscoveryIncompleteReason.READ_FAILURE:
                        status = DiscoveryStatus.FAILED
                    break
                active_directory = None
                active_cursor = None
                seen_cursors = []
                continue
            depth = directory.count("/") + 1 if directory else 0
            for raw in tuple(getattr(page, "entries", ())):
                counters = replace(counters, visited_entries=counters.visited_entries + 1)
                relative = self._admit_provider_entry(raw, directory, library)
                if relative is None:
                    # A provider entry whose path/name/type is not exactly one
                    # ordinary child of the requested directory is never
                    # normalized into authority, never stat-ed or traversed and
                    # never allowed to enlarge the manifest.  It is a material
                    # safety refusal: the walk is honestly incomplete and cannot
                    # be frozen as if it were a complete scope.
                    bump(_REASON_UNSAFE_ENTRY, directory)
                    unsafe_path = getattr(raw, "path", None)
                    note(
                        DiscoveryFindingKind.ERROR,
                        unsafe_path if isinstance(unsafe_path, str) else directory,
                        _REASON_UNSAFE_ENTRY,
                        raw if isinstance(raw, StorageEntry) else None,
                        depth,
                    )
                    counters = replace(counters, error_entries=counters.error_entries + 1)
                    incomplete = DiscoveryIncompleteReason.UNSAFE_ENTRY
                    refuse(incomplete)
                    status = DiscoveryStatus.PARTIAL_SUCCESS
                    degraded = True
                    continue
                if raw.entry_type is StorageEntryType.DIRECTORY:
                    if direct_parent:
                        continue
                    if not folder_policy.may_enter_directory(relative, raw):
                        # Only an automatic walk can answer False here; a
                        # deliberate folder expansion keeps the hard traversal
                        # and depth bounds below instead of a business veto.
                        reason = (
                            _REASON_EXCLUDED_RULE
                            if excluded_directory(library, relative, raw)
                            else _REASON_NOT_INCLUDED
                        )
                        bump(reason, relative)
                        note(DiscoveryFindingKind.EXCLUDED, relative, reason, raw, depth)
                        counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                        continue
                    if library.max_depth is not None and depth >= library.max_depth:
                        bump(_REASON_DEPTH, relative)
                        note(DiscoveryFindingKind.EXCLUDED, relative, _REASON_DEPTH, raw, depth)
                        counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                        continue
                    if not batch_scan and depth + 1 > self._budgets.max_depth:
                        # This is the Task's own safety budget, measured below
                        # each selected folder, not the configured library
                        # depth.  A subtree the safety bound cuts off was
                        # never reached, so the walk is honestly incomplete:
                        # it must never be published as a completed scope or
                        # finalize into a truncated prefix.  The configured
                        # library-root depth stays a separate, explainable
                        # exclusion above.
                        bump(_REASON_SAFETY_DEPTH, relative)
                        note(
                            DiscoveryFindingKind.TRUNCATED,
                            relative,
                            _REASON_SAFETY_DEPTH,
                            raw,
                            depth,
                        )
                        counters = replace(counters, excluded_entries=counters.excluded_entries + 1)
                        incomplete = DiscoveryIncompleteReason.SAFETY_DEPTH_LIMIT
                        refuse(incomplete)
                        status = DiscoveryStatus.PARTIAL_SUCCESS
                        stop = True
                        break
                    pending_directories.append(relative)
                    continue
                directory_entries.append((relative, depth, raw))
                if batch_scan:
                    continue
                observed_file_entries.setdefault(relative, (relative, depth, raw))
                # Every ordinary file is observed first.  A sidecar is only
                # *demoted* afterwards, and only when the production attachment
                # matcher proves it belongs to an admitted main file: a suffix
                # match with no admitted owner (an orphan trailer) or a policy
                # that does not classify it must keep its ordinary primary
                # identity instead of being silently dropped.  The primary bound
                # is therefore evaluated per completed directory, against the
                # true primary set, never against candidates the existing
                # association is about to demote.
                observe(relative, depth, raw)
            if stop:
                break
            next_cursor = getattr(page, "next_cursor", None)
            if next_cursor:
                if next_cursor in seen_cursors:
                    bump(_REASON_CURSOR, directory)
                    note(DiscoveryFindingKind.ERROR, directory, _REASON_CURSOR, None, depth)
                    counters = replace(counters, error_entries=counters.error_entries + 1)
                    incomplete = DiscoveryIncompleteReason.CURSOR_REPEATED
                    refuse(incomplete)
                    status = DiscoveryStatus.PARTIAL_SUCCESS
                    degraded = True
                    if batch_scan:
                        break
                    active_directory = None
                    active_cursor = None
                    seen_cursors = []
                    continue
                seen_cursors.append(next_cursor)
                active_cursor = next_cursor
                continue
            if batch_scan:
                if direct_parent:
                    for relative in direct_by_parent[directory]:
                        observe(relative, 0, None, direct=True)
                    if observation_degraded:
                        incomplete = DiscoveryIncompleteReason.READ_FAILURE
                        status = DiscoveryStatus.FAILED
                        break
                else:
                    for relative, entry_depth, entry in directory_entries:
                        observe(relative, entry_depth, entry)
                # Even when a main file is unstable or owned, an associated
                # sidecar is not another main file. Match only inside this
                # complete parent, using the existing pinned attachment policy.
                candidates = set(directory_candidates)
                self._demote_attachments(
                    runtime,
                    library,
                    directory_entries,
                    directory_candidates,
                    snapshot_id=discovery.snapshot_id,
                    snapshot_digest=discovery.snapshot_digest,
                )
                attachments = candidates - directory_candidates.keys()
                for relative in attachments:
                    sources.pop(relative, None)
                pass_unstable.difference_update(attachments)
                directory_candidates.clear()
                directory_entries.clear()
            active_directory = None
            active_cursor = None
            seen_cursors = []

        if not batch_scan:
            self._demote_attachments(
                runtime,
                library,
                directory_entries,
                sources,
                snapshot_id=discovery.snapshot_id,
                snapshot_digest=discovery.snapshot_digest,
            )
            self._demote_attachments(
                runtime,
                library,
                list(observed_file_entries.values()),
                sources,
                snapshot_id=discovery.snapshot_id,
                snapshot_digest=discovery.snapshot_digest,
            )
        if status is DiscoveryStatus.COMPLETED and not pending_files and not pending_directories:
            # A fully completed walk observed the whole admitted scope, so a
            # source that no longer appears (removed, renamed out of the media
            # extension set or otherwise no longer eligible) cannot survive in
            # the manifest merely because it was seen in an earlier pass.
            for stale in tuple(sources):
                if stale not in observed_candidates:
                    sources.pop(stale, None)
        if discovery.budgets.cap_primary_sources:
            if len(sources) > primary_bound:
                for path in tuple(sources)[primary_bound:]:
                    del sources[path]
                    bump(_REASON_PER_RUN_LIMIT, path)
        elif self._over_primary_limit(sources, primary_bound, bump, note):
            incomplete = DiscoveryIncompleteReason.PRIMARY_LIMIT
            refuse(incomplete)
            status = DiscoveryStatus.PARTIAL_SUCCESS

        counters = replace(
            counters,
            active_seconds=counters.active_seconds + (self._monotonic() - started),
            primary_sources=len(sources),
            unstable_entries=len(pass_unstable),
        )
        if status is DiscoveryStatus.COMPLETED:
            if discovery.cancel_requested:
                return self._progress.cancel(discovery, claim_token)
            if counters.unstable_entries and (
                not discovery.budgets.cap_primary_sources or len(sources) < primary_bound
            ):
                # Wait for stability only while the batch has room for more sources.
                status = DiscoveryStatus.WAITING_STABILITY
        if (
            status is DiscoveryStatus.PARTIAL_SUCCESS
            and incomplete is DiscoveryIncompleteReason.NONE
        ):
            incomplete = DiscoveryIncompleteReason.READ_FAILURE
        if (
            status is DiscoveryStatus.COMPLETED
            and observation_degraded
            and incomplete is DiscoveryIncompleteReason.NONE
        ):
            # A file the admitted scope named could not be observed.  That is a
            # real incomplete scope even though the traversal itself finished,
            # so the operator is never told the whole selection was discovered;
            # the known sources keep their legal explicit-subset Finalize path.
            incomplete = DiscoveryIncompleteReason.READ_FAILURE
            status = DiscoveryStatus.PARTIAL_SUCCESS
        if status is DiscoveryStatus.COMPLETED and not sources:
            # An empty and an all-excluded scope are different truthful outcomes;
            # neither is an incomplete traversal.
            phase = "empty_excluded" if counters.excluded_entries else "empty"
        elif status is DiscoveryStatus.FAILED:
            phase = "failed"
        elif status is DiscoveryStatus.WAITING_STABILITY:
            phase = "waiting_stability"
        else:
            phase = {
                DiscoveryStatus.COMPLETED: "completed",
                DiscoveryStatus.PARTIAL_SUCCESS: "partial",
            }.get(status, "running")
        # A waiting discovery becomes claimable again only when a later
        # observation could actually change the verdict.  The deadline is the
        # shortest real interval any still-waiting source needs, so waiting work
        # neither spins nor consumes the traversal budget while idle.
        next_observation_at: datetime | None = None
        if status is DiscoveryStatus.WAITING_STABILITY and wait_seconds:
            delay = min(seconds for path, seconds in wait_seconds if path in pass_unstable)
            next_observation_at = self._clock() + timedelta(seconds=max(0.0, delay))
        updated = replace(
            discovery,
            status=status,
            version=discovery.version + 1,
            sources=tuple(sources.values()),
            updated_at=self._clock(),
            error=incomplete.value if status is DiscoveryStatus.FAILED else None,
            next_observation_at=next_observation_at,
            progress=DiscoveryProgress(
                phase,
                progress.scope_entries,
                counters,
                incomplete,
                tuple(findings),
                tuple(reasons.values()),
                tuple(pending_files),
                tuple(pending_directories),
                active_directory,
                active_cursor,
                tuple(seen_cursors),
                (
                    "the organizing batch is full; discovery did not scan the remaining scope"
                    if _REASON_BATCH_FULL in reasons
                    else self._phase_message(status, incomplete)
                ),
                tuple(refusals),
                # Sources this walk found already owned by an unfinished organizing
                # work are kept as their own durable per-item refusals beside the
                # ones this request resolved at admission, so the outcome stays
                # complete and reopenable.
                canonical_refusals(tuple(progress.refused_entries) + tuple(retained)),
                progress.manual_selection,
            ),
        )
        # A finished observation is never frozen automatically.  Completing a
        # walk does not make an executable subset: the operator must explicitly
        # finalize the reviewed findings, and an incomplete walk especially must
        # never silently become an executable first-N prefix.
        try:
            persisted = self._progress.persist(
                updated,
                expected_version=discovery.version,
                claim_token=claim_token,
                observations=tuple(observations),
            )
        except DiscoveryConflict as conflict:
            reserved = reserved_refusals(conflict)
            if not reserved:
                raise
            # B46.3-04: another unfinished work proved, inside the publication's own
            # transaction, that it already owns one of the sources this pass
            # observed.  Two Workers of two different discoveries can each see one
            # source free before either commits; without this the same concrete
            # source would end up inside two unfinished organizing works.  The
            # conflicting sources become this work's own per-item refusals with the
            # exact owner, and the free siblings are republished as usual.
            return self._publish_without_reserved_sources(
                discovery,
                updated,
                reserved,
                claim_token=claim_token,
                observations=tuple(observations),
            )
        # A non-terminal step yields its claim so the resident Worker can
        # continue the same durable scope on its next pass.  The stage is zero
        # mutation and every publication is a version CAS fenced by this exact
        # claim, so a yielded claim can never duplicate a finding or a source.
        self._progress.release_claim(persisted.discovery_id, claim_token)
        if (
            discovery.auto_prepare
            and persisted.status in {DiscoveryStatus.COMPLETED, DiscoveryStatus.PARTIAL_SUCCESS}
            and persisted.sources
            and discovery_material_refusal(persisted.progress) is None
        ):
            # A full preparation freezes its reviewed sources internally and
            # moves into the analysis stage.  A budget/safety-refused walk is
            # deliberately not frozen: its recorded sources are a truncated
            # prefix, so the operator must narrow the scope instead.
            return self._begin_preparation_analysis(persisted)
        return persisted

    def _publish_without_reserved_sources(
        self,
        claim_owner: MediaDiscovery,
        updated: MediaDiscovery,
        reserved: tuple[tuple[str, str | None, Mapping[str, object]], ...],
        *,
        claim_token: str,
        observations: tuple[DiscoveryObservation, ...],
    ) -> MediaDiscovery:
        """Republish a walk without the sources another work really owns.

        The conflicting sources are dropped from the manifest *together with* their
        prepared identity, their findings, their counters and their stability
        observations, and one truthful per-item refusal with the exact existing
        work is recorded instead.  Nothing is silently lost: the operator sees the
        source, why it was not admitted and which work already holds it, while
        every eligible sibling still proceeds under the same claim and the same
        durable scope.

        Dropping the stability observation matters as much as dropping the manifest
        row.  An observation that outlived its source would be replayed into the
        next pass, and the content evidence it carries is exactly what the next
        reservation compares — a source this pass refused must not come back as
        "already observed".
        """

        current = self._progress.read(claim_owner.discovery_id) or claim_owner
        if current.claim_token != claim_token:
            # A successor owned the record while we reconciled: stop without writing.
            raise DiscoveryOwnershipLost(
                "this Worker no longer owns the discovery claim",
                details={"discoveryId": claim_owner.discovery_id},
            )
        stripped, removed = without_reserved_sources(updated, reserved)
        stop_reasons = {_REASON_BATCH_FULL, _REASON_PER_RUN_LIMIT}
        if (
            removed
            and updated.status is DiscoveryStatus.COMPLETED
            and updated.progress.manual_selection
            and updated.definition_origin is None
            and updated.budgets.cap_primary_sources
            and len(updated.sources) == updated.budgets.max_primary_sources
            and (
                updated.progress.counters.unstable_entries
                or any(reason.reason in stop_reasons for reason in updated.progress.reasons)
            )
        ):
            # The quota was provisional until the atomic ownership check.
            # Rewalk the admitted scope with the saved observations and existing
            # budgets so a racing owner does not take a slot in this batch.
            stripped = replace(
                stripped,
                status=DiscoveryStatus.RUNNING,
                progress=replace(
                    stripped.progress,
                    phase="running",
                    pending_files=(),
                    pending_directories=(),
                    reasons=tuple(
                        reason
                        for reason in stripped.progress.reasons
                        if reason.reason not in stop_reasons
                    ),
                    message="bounded discovery is running",
                ),
            )
        persisted = self._progress.persist(
            replace(stripped, version=current.version + 1),
            expected_version=current.version,
            claim_token=claim_token,
            observations=tuple(
                observation for observation in observations if observation.path not in removed
            ),
        )
        # The republished pass settles exactly like any other bounded step: the claim
        # is yielded so the resident Worker continues the same durable scope, and a
        # completed full preparation still enters its analysis.  A pass whose whole
        # manifest was reserved owns nothing to freeze, so it stops here with its
        # truthful per-item refusals.
        self._progress.release_claim(persisted.discovery_id, claim_token)
        if (
            claim_owner.auto_prepare
            and persisted.status in {DiscoveryStatus.COMPLETED, DiscoveryStatus.PARTIAL_SUCCESS}
            and persisted.sources
            and discovery_material_refusal(persisted.progress) is None
        ):
            return self._begin_preparation_analysis(persisted)
        return persisted

    @staticmethod
    def _over_primary_limit(sources, bound: int, bump, note) -> bool:
        """Trim the manifest to the discovery's own admitted primary bound.

        The bound is the *durable* bound persisted with this exact admission
        (never the service default), so a definition-bound Run once whose
        effective manifest bound is smaller than the manual default can never
        leave an over-limit manifest behind.  It is evaluated against the true
        primary set (after the production attachment association has demoted
        proven sidecars), so a directory that overshoots in one page is trimmed
        back to exactly that bound instead of silently becoming a first-N
        prefix.
        """

        if len(sources) <= bound:
            return False
        while len(sources) > bound:
            path = next(reversed(sources))
            sources.pop(path, None)
            bump(_REASON_UNSAFE_ENTRY, path)
            note(DiscoveryFindingKind.TRUNCATED, path, "primary_source_limit_exceeded", None, 0)
        return True

    def _attachment_policies_by_source(
        self,
        runtime,
        sources: Mapping[str, dict[str, object]],
        *,
        snapshot_id: str,
        snapshot_digest: str,
    ) -> dict[str, object]:
        """Resolve each source's actual default manual choice under its pin.

        Discovery is followed by an editable manual intent. A RecognitionRule
        result alone does not prove the choice that intent or its Preview will
        consume, so only the existing default-choice behavior may authorize
        source demotion here. If that choice cannot be proven, every source is
        kept as an independent primary for later operator review.
        """

        strategy = getattr(runtime, "strategy", None)
        resolver = getattr(self._intent_service, "default_choice_for_runtime_source", None)
        if strategy is None or not callable(resolver):
            return {}
        type_policies = {
            policy.recognition_type_id: policy
            for policy in strategy.recognition_type_policies
            if policy.enabled and policy.recognition_type.enabled
        }
        resolved: dict[str, object] = {}
        for relative in sorted(sources):
            try:
                source = ManualSourceIdentity.from_document(sources[relative])
                choice = resolver(
                    source,
                    runtime,
                    snapshot_id=snapshot_id,
                    snapshot_digest=snapshot_digest,
                )
            except (ManualIntentError, ValueError):
                continue
            type_policy = type_policies.get(choice.recognition_type_id)
            if type_policy is None:
                continue
            attachments = getattr(type_policy.organize_policy, "attachments", None)
            if attachments is None or not getattr(attachments, "enabled", False):
                continue
            resolved[relative] = attachments
        return resolved

    @staticmethod
    def _stem_related(name: str, owner_name: str) -> bool:
        """A *necessary* stem relation of the production attachment matcher.

        ``AttachmentDiscovery._classify`` only relates a sidecar to a primary
        when the sidecar stem equals, or extends, the primary stem across a
        ``.``/``-`` boundary (case-insensitively).  This cheap predicate only
        narrows which entries the real matcher is asked about; it never decides
        the association itself, so it cannot become a second matching language.
        """

        stem, dot, _extension = name.rpartition(".")
        owner_stem, owner_dot, _owner_extension = owner_name.rpartition(".")
        if not dot or not owner_dot:
            return False
        folded = stem.casefold()
        owner_folded = owner_stem.casefold()
        if folded == owner_folded:
            return True
        return (
            folded.startswith(owner_folded)
            and len(stem) > len(owner_stem)
            and stem[len(owner_stem)] in ".-"
        )

    def _attachment_owners(
        self,
        library,
        relative: str,
        entry: StorageEntry,
        entries: list[tuple[str, int, StorageEntry]],
        admitted: dict[str, dict[str, object]],
        attachment_policies: Mapping[str, object],
    ) -> tuple[str, ...]:
        """Every admitted main file this entry attaches to, in stable order.

        The authoritative association is the production ``AttachmentDiscovery``
        itself, invoked with the *same* policy the exact Preview will consume and
        over the real same-directory entry set.  An entry is an attachment
        exactly when that discovery classifies it as one for an already admitted
        primary, so it never becomes an independent primary of its own.  Nothing
        is fabricated: a video with no admitted main file is not an attachment
        and keeps its ordinary primary identity.

        The *whole* association set is returned, not just its first member: the
        demotion below re-evaluates which association still applies as other
        members are demoted, and the relation itself never changes because the
        matcher always sees the real directory.  Computing it once keeps the
        resolution bounded instead of re-running the matcher per round.
        """

        if entry is None or not admitted:
            return ()
        directory = relative.rsplit("/", 1)[0] if "/" in relative else ""
        same_directory = [
            candidate_entry
            for candidate_relative, _depth, candidate_entry in entries
            if (candidate_relative.rsplit("/", 1)[0] if "/" in candidate_relative else "")
            == directory
        ]
        # Candidates are visited in a stable order so the *same* directory
        # content always yields the same association however the provider paged
        # or ordered it.  Without that, a mutual same-stem group could resolve to
        # a different retained primary on a different page order.
        owners: list[str] = []
        for owner_relative in sorted(admitted):
            if (owner_relative.rsplit("/", 1)[0] if "/" in owner_relative else "") != directory:
                continue
            owner_entry = next(
                (
                    candidate_entry
                    for candidate_relative, _depth, candidate_entry in entries
                    if candidate_relative == owner_relative
                ),
                None,
            )
            if owner_entry is None:
                continue
            # Attachment rules belong to the retained primary's RecognitionType.
            # Another type's settings can never absorb this source.
            policy = attachment_policies.get(owner_relative)
            if policy is None:
                continue
            if not self._stem_related(entry.name, owner_entry.name):
                # The production matcher can only relate same-stem sidecars, so
                # this cheap necessary condition skips the expensive real
                # association for every unrelated pair without deciding it.
                continue
            primary = StorageLocation(library.storage_id, owner_entry.path)
            discovered = AttachmentDiscovery().discover(
                _ObservedDirectoryStorage(library.storage_id, tuple(same_directory)),
                primary,
                policy,
            )
            if any(attachment.source.path == entry.path for attachment in discovered.attachments):
                owners.append(owner_relative)
        return tuple(owners)

    def _demote_attachments(
        self,
        runtime,
        library,
        entries: list[tuple[str, int, StorageEntry]],
        sources: dict[str, dict[str, object]],
        *,
        snapshot_id: str,
        snapshot_digest: str,
    ) -> None:
        """Drop every observed video that is an attachment of a *retained* primary.

        This runs after the walk has established the real primary set, so the
        association is evaluated once per distinct policy against the actual
        admitted main files.  It is the folder-discovery equivalent of the exact
        Preview's own attachment step, not a second matcher: a classified
        attachment is not an independent primary and therefore cannot inflate the
        primary count or trip the 100-primary gate.

        An attachment is only demoted while the admitted primary it attaches to
        *remains* admitted.  The production matcher is symmetric for a same-stem
        video group (``otherSameStem`` classifies ``Film.2001.mkv`` and
        ``Film.2001.mp4`` as each other's attachment), so demoting against the
        pre-demotion source set removed every mutual owner and published a
        completed discovery with an empty manifest.

        The resolution therefore iterates to a fixpoint over the *currently*
        admitted set, and is deterministic and page-order independent:

        * a source the matcher cannot attach to any admitted primary is retained
          unconditionally -- it is nobody's sidecar;
        * every other source is demoted only when its association target is
          itself retained, so a mutual group keeps exactly one admitted primary
          and no eligible media silently disappears;
        * a source whose association target is demoted is re-evaluated against
          the reduced set in the next round, so a sidecar of a demoted member
          (for example a Trailer beside a mutual same-stem group, or a longer
          stem chain) is demoted too instead of being promoted to an independent
          primary.

        Each round demotes at least one source or stops, so this terminates in at
        most one round per admitted source, and the expensive association is
        computed only once.
        """

        if not entries or not sources:
            return
        # Resolve each potential owner's policy once from the exact default
        # manual choice under the pinned runtime. The association relation is
        # then a property of the real directory and the same policy Preview
        # consumes when the operator leaves that editable choice unchanged.
        attachment_policies = self._attachment_policies_by_source(
            runtime,
            sources,
            snapshot_id=snapshot_id,
            snapshot_digest=snapshot_digest,
        )
        candidates = {
            relative: self._attachment_owners(
                library, relative, entry, entries, sources, attachment_policies
            )
            for relative, _depth, entry in entries
            if relative in sources
        }
        admitted = set(sources)
        while True:
            # The owner of a source is its first *still admitted* association,
            # in the same stable order the matcher reports.
            owner_of = {
                relative: next(
                    (owner for owner in candidates.get(relative, ()) if owner in admitted),
                    None,
                )
                for relative in admitted
            }
            # A source nobody admits as an attachment is retained unconditionally.
            retained = {relative for relative in admitted if owner_of[relative] is None}
            demoted: list[str] = []
            for relative in sorted(admitted):
                owner = owner_of[relative]
                if owner is None:
                    continue
                if owner in retained:
                    demoted.append(relative)
                    continue
                # The only primary this entry attaches to is itself being
                # demoted, so demoting this entry too would leave the group with
                # no admitted source at all.  Keep it as the group's retained
                # primary; the next round re-evaluates it against the reduced set.
                retained.add(relative)
            if not demoted:
                return
            for relative in demoted:
                admitted.discard(relative)
                sources.pop(relative, None)

    def _admit_provider_entry(self, raw, directory: str, library) -> str | None:
        """The admitted ResourceLibrary-relative path of one provider entry.

        Returns ``None`` when the entry is not exactly one ordinary child of the
        requested directory inside the ResourceLibrary root.  A provider entry
        is never normalized into authority: sibling, ancestor, absolute,
        traversal, path/name-mismatched or non-entry values are refused before
        any source construction, ``stat`` or traversal scheduling.  Legitimate
        adapter conventions (root prefixes and exact whitespace names) are
        preserved because the check compares the *exact* path the adapter
        published for the requested directory.
        """

        if not isinstance(raw, StorageEntry):
            return None
        path = raw.path
        if not isinstance(path, str) or not path or "\x00" in path or "\\" in path:
            return None
        root_value = (library.root_path or "").strip("/")
        directory_value = directory.strip("/")
        expected_parent = f"{root_value}/{directory_value}" if root_value else directory_value
        expected_parent = expected_parent.strip("/")
        if path.startswith("/"):
            return None
        parts = path.split("/")
        if any(part in {"", ".", ".."} for part in parts):
            return None
        parent = "/".join(parts[:-1])
        if parent != expected_parent:
            return None
        relative = self._relative(path, library.root_path)
        if relative is None:
            return None
        if relative != "/".join(filter(None, (directory_value, parts[-1]))):
            return None
        if raw.entry_type not in {
            StorageEntryType.FILE,
            StorageEntryType.DIRECTORY,
            StorageEntryType.SYMLINK,
            StorageEntryType.OTHER,
        }:
            return None
        if raw.name != parts[-1]:
            return None
        return relative

    def _admit_stat_entry(self, entry, relative: str, library) -> str | None:
        """Whether a provider ``stat`` answer is exactly the requested source.

        An explicit file scope is observed directly, so its ``stat`` result must
        still describe the requested ResourceLibrary-relative path.  A provider
        that answers for a sibling, ancestor, absolute or traversal path is
        refused before source construction.
        """

        if not isinstance(entry, StorageEntry):
            return None
        path = entry.path
        if not isinstance(path, str) or not path or "\x00" in path or "\\" in path:
            return None
        root_value = (library.root_path or "").strip("/")
        expected = f"{root_value}/{relative}".strip("/") if root_value else relative
        if path.startswith("/") or path != expected:
            return None
        parts = path.split("/")
        if any(part in {"", ".", ".."} for part in parts):
            return None
        if entry.name != parts[-1]:
            return None
        return relative

    def _load_observations(self, discovery_id: str) -> dict[str, ObservedSource]:
        reader = getattr(self._repository, "list_media_discovery_observations", None)
        if not callable(reader):
            return {}
        values = reader(discovery_id, limit=500)
        return {
            value.path: ObservedSource(
                value.path,
                value.size,
                value.modified_at,
                value.fingerprint,
                value.observed_at,
                value.stable_since,
            )
            for value in values
        }

    def _list_page(self, storage: Storage, library, directory: str, cursor: str | None):
        path = join_source_path(library.root_path, directory)
        try:
            page = storage.list_page(path, limit=self._budgets.page_limit, cursor=cursor)
        except StorageError:
            return None, "storage_error", None
        except (OSError, ValueError, KeyError):
            return None, "storage_error", None
        if page is None:
            return None, "storage_error", None
        next_cursor = getattr(page, "next_cursor", None)
        if next_cursor is not None:
            if not isinstance(next_cursor, str) or not next_cursor:
                return None, None, _REASON_CURSOR
            if len(next_cursor.encode("utf-8")) > self._budgets.max_cursor_bytes:
                return None, None, _REASON_CURSOR
        return page, None, None

    def _remaining_active(self, counters: DiscoveryCounters) -> float:
        return max(0.0, self._budgets.max_active_seconds - counters.active_seconds)

    def _source_identity(self, library, entry: StorageEntry, relative: str, observed, now):
        storage_path = entry.path or join_source_path(library.root_path, relative)
        filename = entry.name or storage_path.rsplit("/", 1)[-1]
        extension = entry_extension(entry) or "media"
        occurrence = occurrence_id_for(
            library.storage_id, library.library_id, storage_path, observed.value
        )
        identity = ManualSourceIdentity(
            source_id=occurrence,
            storage_id=library.storage_id,
            resource_library_id=library.library_id,
            path=storage_path,
            filename=filename,
            extension=extension,
            size=entry.size,
            modified_at=entry.modified_at,
            observed_at=now,
            stable_since=None,
            occurrence_id=occurrence,
            fingerprint=observed.value,
            fingerprint_algorithm=observed.algorithm,
            fingerprint_evidence=observed.evidence,
            occurrence_state=observed.state.value,
        )
        return identity.document()

    @staticmethod
    def _relative(path: str, root: str) -> str | None:
        """The ResourceLibrary-relative path, or None when the entry escaped."""

        value = (path or "").strip("/")
        root_value = (root or "").strip("/")
        if not root_value:
            return value
        if value == root_value:
            return ""
        if value.startswith(root_value + "/"):
            return value[len(root_value) + 1 :]
        return None

    @staticmethod
    def _phase_message(status: DiscoveryStatus, incomplete: DiscoveryIncompleteReason) -> str:
        if status is DiscoveryStatus.COMPLETED:
            return "bounded discovery completed the whole admitted scope"
        if status is DiscoveryStatus.WAITING_STABILITY:
            return (
                "the whole scope was visited, but some sources are not yet proven stable; "
                "continue the same discovery once their size/time has stopped changing"
            )
        if status is DiscoveryStatus.FAILED:
            return "a source could not be read; no organizing plan was prepared"
        if status is DiscoveryStatus.PARTIAL_SUCCESS:
            return f"bounded discovery stopped at a limit: {incomplete.value}"
        return "bounded discovery is running"


class DiscoveryReadOnlyStorage:
    """Delegate Storage reads and reject every mutation before it can reach an adapter."""

    def __init__(self, storage: Storage) -> None:
        self._storage = storage

    @property
    def storage_id(self) -> str:
        return self._storage.storage_id

    @property
    def name(self) -> str:
        return self._storage.name

    @property
    def read_only(self) -> bool:
        return True

    @property
    def capabilities(self):
        from mediaflow.domain.storage import StorageCapabilities

        return StorageCapabilities()

    def list(self, path: str):
        return self._storage.list(path)

    def list_page(self, path: str, *, limit: int, cursor: str | None = None):
        return self._storage.list_page(path, limit=limit, cursor=cursor)

    def stat(self, path: str):
        return self._storage.stat(path)

    def exists(self, path: str) -> bool:
        return self._storage.exists(path)

    def read(self, path: str):
        raise _DiscoveryMutationError("discovery is metadata-only and never reads content")

    def write(self, path: str, data, *, overwrite: bool = False) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def create_directory(self, path: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def move(self, source: str, target: str, *, overwrite: bool = False) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def copy(self, source: str, target: str, *, overwrite: bool = False) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def delete(self, path: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def hard_link(self, source: str, target: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def soft_link(self, source: str, target: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")


class _DiscoveryMutationError(RuntimeError):
    """Raised before a discovery-stage Storage mutation can reach an adapter."""


class _ObservedDirectoryStorage:
    """A read-only view of one already-observed directory's entries.

    The authoritative attachment association must be evaluated over the exact
    same-directory entry set the production ``AttachmentDiscovery`` expects.
    This adapter publishes only the entries the walk already observed from live
    Storage and refuses every mutation, so reuse of the production matcher adds
    no new Storage read and no mutation capability.
    """

    def __init__(self, storage_id: str, entries: tuple[StorageEntry, ...]) -> None:
        self.storage_id = storage_id
        self._entries = tuple(entries)

    @property
    def name(self) -> str:
        return "discovery-observed-directory"

    @property
    def read_only(self) -> bool:
        return True

    def list(self, path: str):
        return self._entries

    def list_page(self, path: str, *, limit: int, cursor: str | None = None):
        from mediaflow.domain.storage import StoragePage

        return StoragePage(self._entries[:limit], None)

    def stat(self, path: str):
        for entry in self._entries:
            if entry.path == path:
                return entry
        raise _DiscoveryMutationError("the observed directory has no such entry")

    def exists(self, path: str) -> bool:
        return any(entry.path == path for entry in self._entries)

    def read(self, path: str):
        raise _DiscoveryMutationError("discovery is metadata-only and never reads content")

    def write(self, path: str, data, *, overwrite: bool = False) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def create_directory(self, path: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def move(self, source: str, target: str, *, overwrite: bool = False) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def copy(self, source: str, target: str, *, overwrite: bool = False) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def delete(self, path: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def hard_link(self, source: str, target: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")

    def soft_link(self, source: str, target: str) -> None:
        raise _DiscoveryMutationError("discovery never mutates Storage")
