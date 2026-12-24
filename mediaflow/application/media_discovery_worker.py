"""Worker discovery passes, stable-source analysis and fenced plan publication."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import replace

from mediaflow.domain.media_discovery import (
    DiscoveryConflict,
    DiscoveryError,
    DiscoveryIncompleteReason,
    DiscoveryOwnershipLost,
    DiscoveryStatus,
    DiscoveryUnavailable,
    MediaDiscovery,
    discovery_material_refusal,
    discovery_scope_signature,
    is_settlement_status,
)
from mediaflow.domain.task_persistence import (
    SETTLED_ITEM_STATUSES,
)

_CONTROL_RECONCILE_ATTEMPTS = 4


class MediaDiscoveryWorkerMixin:
    """Worker discovery passes, stable-source analysis and fenced plan publication."""

    def run_claimed(
        self,
        discovery_id: str,
        *,
        worker_id: str,
        claim_token: str,
        heartbeat: Callable[[], bool] | None = None,
        parent_heartbeat: Callable[[], bool] | None = None,
        analysis_checkpoint: Callable[[str, int, int, int], None] | None = None,
    ) -> MediaDiscovery:
        """Advance one claimed discovery until a budget, pause or completion boundary.

        A lease keeper renews the discovery claim (``heartbeat``) and the
        containing Task/Worker liveness (``parent_heartbeat``) for the whole
        invocation, so a single individually slow Provider or Storage call can
        never outlive this Worker's own ownership signal.  ``analysis_checkpoint``
        is forwarded to the shared zero-mutation Preview so a whole batch
        analysis also renews the containing Task claim at every item and Provider
        phase boundary, not only while a single call is blocked.
        """

        keeper = self._start_lease_keeper(discovery_id, heartbeat, parent_heartbeat)
        try:
            return self._run_claimed_pass(
                discovery_id,
                worker_id=worker_id,
                claim_token=claim_token,
                heartbeat=heartbeat,
                analysis_checkpoint=analysis_checkpoint,
            )
        finally:
            if keeper is not None:
                keeper.stop()

    def _start_lease_keeper(
        self,
        discovery_id: str,
        heartbeat: Callable[[], bool] | None,
        parent_heartbeat: Callable[[], bool] | None,
    ):
        """Keep one claim and its parent liveness live for the whole invocation.

        The keeper heartbeats at a fraction of the lease interval in its own
        thread, so a blocked or slow Provider/Storage call cannot let the lease
        expire while this Worker still owns it.  A renewal fault stops the
        keeper; the in-loop boundary heartbeat still reports true ownership
        honestly, and the durable claim fence remains the data-integrity
        boundary that refuses any stale publication.  Returns ``None`` when the
        caller supplied no liveness signal at all.
        """

        if heartbeat is None and parent_heartbeat is None:
            return None
        interval = max(0.05, min(5.0, self._lease_seconds / 3.0))
        stopped = threading.Event()

        def keep_alive() -> None:
            while not stopped.wait(interval):
                try:
                    if heartbeat is not None:
                        heartbeat()
                    if parent_heartbeat is not None:
                        try:
                            parent_heartbeat()
                        except Exception:
                            pass
                except Exception:
                    # A claim-renewal fault stops the keeper; the next in-loop
                    # boundary heartbeat still reports true ownership honestly.
                    return

        keeper = threading.Thread(
            target=keep_alive,
            name=f"media-discovery-lease-{discovery_id[:12]}",
            daemon=True,
        )
        keeper.start()

        class _LeaseKeeper:
            def stop(self) -> None:
                stopped.set()
                keeper.join(timeout=interval + 1.0)

        return _LeaseKeeper()

    def _run_claimed_pass(
        self,
        discovery_id: str,
        *,
        worker_id: str,
        claim_token: str,
        heartbeat: Callable[[], bool] | None = None,
        analysis_checkpoint: Callable[[str, int, int, int], None] | None = None,
    ) -> MediaDiscovery:
        """One bounded claim advance under the caller's live lease keeper."""

        discovery = self._progress.read(discovery_id)
        if discovery is None:
            raise DiscoveryUnavailable("the claimed discovery is no longer readable")
        if discovery.terminal:
            # Already settled by an operator control or a successor Worker: there
            # is nothing this claim may still change, so it stops without writing.
            return discovery
        if discovery.claim_token != claim_token:
            raise DiscoveryOwnershipLost(
                "this Worker no longer owns the discovery claim",
                details={"discoveryId": discovery_id},
            )
        if discovery.cancel_requested:
            return self._progress.cancel(discovery, claim_token)
        if discovery.status is DiscoveryStatus.ANALYZING and discovery.intent_id is not None:
            # A frozen manifest (a full preparation or a definition-bound Run
            # once) already linked its durable intent.  The Worker now runs the
            # complete production analysis chain through the existing
            # zero-mutation Preview authority and links the exact read-only plan
            # summary.  No execution authority is created.
            try:
                return self._analyze(
                    discovery,
                    claim_token,
                    analysis_checkpoint=analysis_checkpoint,
                )
            except (DiscoveryConflict, DiscoveryOwnershipLost) as error:
                # The analysis is a publication like any other bounded step: an
                # operator control (pause/cancel/resume) or a successor Worker
                # can win the record while the Provider call is in flight.  A
                # refused analysis is settled by the *fresh* durable state at
                # this safe boundary instead of escaping the Worker loop (which
                # would strand an accepted pause) or writing over ownership.
                return self._settle_after_conflict(discovery_id, claim_token, error)
        try:
            runtime = self._load_runtime(discovery.snapshot_id, discovery.snapshot_digest)
            library = self._runtime_library(runtime, discovery.resource_library_id)
            storage = self._guarded_storage(runtime, library.storage_id)
        except DiscoveryError as error:
            return self._fail(discovery, claim_token, error.code)
        try:
            return self._walk.advance(discovery, claim_token, storage, library, runtime, heartbeat)
        except (DiscoveryConflict, DiscoveryOwnershipLost) as error:
            # Either an operator control (pause/cancel/resume) changed the record
            # while this Worker was walking, or its lease was taken over.  React
            # to the *fresh* durable state at this safe boundary instead of
            # stranding the record, discarding the accepted control, or writing
            # over a successor's ownership.
            #
            # A refused publication carries the bounded work this pass already
            # completed.  A same-owner control change (pause/cancel/resume) is
            # reconciled *with* that work, so an accepted control can never
            # discard the observations, counters and material refusals the live
            # owner had already established.  A lost claim keeps nothing: the
            # successor owns every durable field now.
            return self._settle_after_conflict(discovery_id, claim_token, error)

    def _settle_after_conflict(
        self,
        discovery_id: str,
        claim_token: str,
        refusal: DiscoveryConflict | DiscoveryOwnershipLost,
    ) -> MediaDiscovery:
        """React to a refused stale publication at a safe boundary.

        Ownership loss is deliberately distinguished from a lease lapse or an
        operator version change.  A different persisted claim means another
        Worker owns the walk now, so this owner stops without writing anything.
        A record the operator already settled is returned as-is: that terminal
        outcome is the operator's, and this Worker has nothing left to change.
        Otherwise the claim is still this Worker's, so an accepted pause or
        cancellation is acknowledged *together with* this pass's bounded work,
        and a lapsed lease or a cleared pause simply yields the claim so the
        very next Worker pass continues the same durable scope.

        ``refusal`` carries the fenced projection whose version CAS lost the
        race, and the stability observations written with it.  That work is
        reconciled with the fresh operator-owned record under the exact persisted
        claim: the operator's control flags and lifecycle win, while the same
        owner's counters, findings, manifest, pending traversal, stability
        observations and monotonic material refusals are preserved.  Discarding
        them would reset consumed budgets and let a later continuation silently
        re-walk a scope the operator never narrowed.

        A concurrent control may itself race this reconciliation.  Each retry
        re-reads the fresh record and re-applies the same rule; the bounded loop
        ends by yielding the claim, which leaves the operator's control durable
        and lets the next pass continue instead of stranding the record.

        A settlement projection is never replayed as traversal work.  The latest
        accepted control decides the lifecycle: a pause acknowledgement that lost
        its own CAS to a newer control contributes its bounded counters,
        findings, manifest and refusals, but not its superseded ``paused``
        status.
        """

        attempted = refusal.attempted if isinstance(refusal, DiscoveryConflict) else None
        observations = (
            refusal.attempted_observations if isinstance(refusal, DiscoveryConflict) else ()
        )
        fresh: MediaDiscovery | None = None
        for _ in range(_CONTROL_RECONCILE_ATTEMPTS):
            fresh = self._progress.read(discovery_id)
            if fresh is None:
                raise DiscoveryUnavailable("the claimed discovery is no longer readable")
            if fresh.claim_token != claim_token:
                if fresh.terminal or fresh.cancel_requested:
                    return fresh
                raise DiscoveryOwnershipLost(
                    "this Worker no longer owns the discovery claim",
                    details={"discoveryId": discovery_id},
                )
            if fresh.terminal:
                return fresh
            # The operator owns the control flags and the lifecycle transition;
            # this pass only contributes the bounded work it actually completed,
            # and only when that work belongs to the same immutable scope/pin.
            carried = self._merge_attempted_work(fresh, attempted)
            try:
                if fresh.cancel_requested:
                    return self._progress.cancel(carried, claim_token, observations=observations)
                if self._publication_differs(fresh, carried):
                    # Our lease lapsed while this pass completed bounded work
                    # that is not durable yet.  Publish it under the live claim
                    # in the same transaction that releases that claim.
                    return self._progress.settle_control(
                        replace(carried, version=fresh.version + 1),
                        expected_version=fresh.version,
                        claim_token=claim_token,
                        observations=observations,
                    )
            except (DiscoveryConflict, DiscoveryOwnershipLost) as retry:
                # The control state moved again while we reconciled.  Re-read and
                # re-apply the same rule; the attempted work stays with us unless
                # the claim itself was taken over.
                attempted = retry.attempted if isinstance(retry, DiscoveryConflict) else None
                if isinstance(retry, DiscoveryConflict) and retry.attempted_observations:
                    observations = retry.attempted_observations
                continue
            # The claim is still ours but there is nothing new to publish: yield
            # it so the next pickup continues the same durable scope immediately.
            self._progress.release_claim(discovery_id, claim_token)
            return self._progress.read(discovery_id) or fresh
        # The control state kept moving; the operator's own request is durable,
        # so yield the claim and let the next pass continue safely.
        self._progress.release_claim(discovery_id, claim_token)
        return self._progress.read(discovery_id) or fresh

    @staticmethod
    def _merge_attempted_work(
        fresh: MediaDiscovery, attempted: MediaDiscovery | None
    ) -> MediaDiscovery:
        """Keep the live owner's bounded work while the operator keeps control.

        Only progress that belongs to the *same* immutable admitted scope and
        pinned configuration is carried across a refused publication.  Anything
        else (a different pin, a different scope, a stale attempt from another
        owner's record) is discarded, so a control can never be reconciled with
        work that was never admitted for this discovery.

        The operator owns the lifecycle.  A refused *walk* publication carries a
        truthful traversal outcome -- completed, partial success or waiting for
        stability -- so that outcome is preserved together with the counters,
        findings, manifest, pending traversal, observations and monotonic
        material refusals of the same pass.  A refused *control settlement*
        (paused, cancelled or failed) is the previous control's own projection:
        it is never replayed as this pass's traversal outcome, so the latest
        accepted control keeps deciding the lifecycle.  Its bounded work is
        still kept.
        """

        if attempted is None or attempted.discovery_id != fresh.discovery_id:
            return fresh
        if attempted.snapshot_id != fresh.snapshot_id:
            return fresh
        if attempted.snapshot_digest != fresh.snapshot_digest:
            return fresh
        if attempted.resource_library_id != fresh.resource_library_id:
            return fresh
        if attempted.storage_id != fresh.storage_id:
            return fresh
        if discovery_scope_signature(attempted.progress.scope_entries) != (
            discovery_scope_signature(fresh.progress.scope_entries)
        ):
            return fresh
        if is_settlement_status(attempted.status):
            # The latest accepted control decides the lifecycle and its own
            # phase/message; this pass only contributes the work it completed.
            return replace(
                fresh,
                progress=replace(
                    attempted.progress,
                    phase=fresh.progress.phase,
                    message=fresh.progress.message,
                ),
                sources=attempted.sources,
            )
        return replace(
            fresh,
            status=attempted.status,
            progress=attempted.progress,
            sources=attempted.sources,
        )

    @staticmethod
    def _publication_differs(fresh: MediaDiscovery, carried: MediaDiscovery) -> bool:
        """Whether the reconciled work adds anything the durable record lacks."""

        return (
            carried.status is not fresh.status
            or carried.progress != fresh.progress
            or carried.sources != fresh.sources
        )

    def _begin_preparation_analysis(self, discovery: MediaDiscovery) -> MediaDiscovery:
        """Freeze a completed preparation's sources and enter analysis.

        This reuses the exact same durable linkage (one discovery, one linked
        intent) as the explicit Finalize path, then advances the record to the
        ``analyzing`` stage.  A repository that cannot offer the atomic linkage
        fails the preparation closed instead of leaving an orphan intent.

        """

        try:
            frozen = self._finalize(discovery, None)
        except DiscoveryError as error:
            return self._fail(discovery, None, error.code)
        except Exception as error:  # noqa: BLE001 - a Worker must not crash the loop
            return self._fail(discovery, None, type(error).__name__)
        if frozen.intent_id is None or not frozen.frozen:
            # ``_finalize`` recorded a bounded failure; leave that truthful
            # outcome instead of inventing an analysis stage.
            return frozen
        now = self._clock()
        analyzing = replace(
            frozen,
            status=DiscoveryStatus.ANALYZING,
            version=frozen.version + 1,
            updated_at=now,
            error=None,
            progress=replace(
                frozen.progress,
                phase="analyzing",
                message=(
                    "the reviewed source list is frozen; the resident Worker is running the "
                    "complete zero-mutation analysis to build the plan summary"
                ),
            ),
        )
        try:
            return self._progress.persist(analyzing, expected_version=frozen.version)
        except DiscoveryError:
            # The linkage is already durable; a refused stage publication is
            # not a preparation failure, so re-read the truthful record.
            return self._progress.read(discovery.discovery_id) or frozen

    def _analyze(
        self,
        discovery: MediaDiscovery,
        claim_token: str,
        *,
        analysis_checkpoint: Callable[[str, int, int, int], None] | None = None,
    ) -> MediaDiscovery:
        """Run the complete production analysis for a frozen preparation.

        The analysis is the existing zero-mutation Preview authority: it uses
        the same RecognitionTypePolicy, Metadata Provider, Naming,
        Classification and plan calculation as the ordinary journey.  The
        resulting exact Preview is linked as read-only evidence; it grants no
        execution authority and mutates nothing.
        """

        service = self._preview_service
        creator = getattr(service, "create", None)
        if service is None or not callable(creator):
            return self._fail(discovery, claim_token, "preview_unavailable")
        if discovery.intent_id is None:
            return self._fail(discovery, claim_token, "intent_unavailable")
        try:
            intent = self._intent_service.get(discovery.intent_id)
        except Exception:  # noqa: BLE001 - a missing intent is a truthful failure
            return self._fail(discovery, claim_token, "intent_unavailable")
        remaining = self._exclude_settled_intent_items(
            discovery, intent, self._remaining_intent_item_ids(intent)
        )
        # RO-2/AC-15: a native decision the operator saved on this Task's own item is
        # the decision for that exact source.  It is applied to the linked intent
        # item through the ordinary optimistic choice save, which records the pinned
        # policy mapping and its audit — so the re-analysis plans the type the
        # operator actually chose instead of publishing the same problem again.
        # Nothing is applied for a source whose decision is still pending, and a
        # decision that cannot be applied leaves its item undecided (and therefore
        # still one of the four native problems) rather than being forced.
        if remaining and discovery.organize_task_id is not None:
            intent, remaining = self._apply_native_decisions(discovery, intent, remaining)
        if not remaining:
            # Every item of this preparation already recorded its own durable
            # outcome (admitted to an execution, ignored, or failed).  Re-running
            # the analysis would only re-review work the operator already decided,
            # so the preparation settles truthfully at "nothing left to prepare"
            # instead of re-creating a summary.
            now = self._clock()
            settled = replace(
                discovery,
                status=DiscoveryStatus.COMPLETED,
                version=discovery.version + 1,
                preview_id=None,
                updated_at=now,
                error=None,
                progress=replace(
                    discovery.progress,
                    phase="prepared",
                    message=(
                        "every source of this preparation already has a durable outcome; "
                        "there is no remaining scope to prepare"
                    ),
                ),
            )
            persisted = self._progress.persist(
                settled, expected_version=discovery.version, claim_token=claim_token
            )
            self._progress.release_claim(persisted.discovery_id, claim_token)
            return persisted
        try:
            preview = creator(
                discovery.intent_id,
                list(remaining),
                expected_version=intent.version,
                actor=discovery.actor,
                tolerate_unready_sources=True,
                # RO-2/AC-16: give the admitted organizing Task its real per-item
                # four-type problems.  The ordinary Preview path passes nothing, so
                # only a Files-admitted run publishes native reviews here.
                problem_task_id=discovery.organize_task_id,
                # RO-3: a decision the operator saved on this admitted Task's own
                # item is consumed by its next analysis, so the four-type problem
                # is planned instead of re-published on the same Task.
                review_decisions=self._native_review_decisions(discovery),
                persist=False,
                # RO-1/M5: the shared Preview calls this at every discovery,
                # item and Provider phase boundary, so the containing Task's
                # owner renews its own claim across a whole batch analysis
                # instead of silently expiring after the default lease.
                analysis_checkpoint=analysis_checkpoint,
            )
        except Exception as error:  # noqa: BLE001 - report one bounded failure
            code = getattr(error, "code", None)
            return self._fail(
                discovery,
                claim_token,
                code if isinstance(code, str) and code else "preview_unavailable",
            )
        preview_id = getattr(preview, "preview_id", None)
        if not isinstance(preview_id, str) or not preview_id:
            return self._fail(discovery, claim_token, "preview_unavailable")
        # RO-2/AC-16: the admitted organizing Task must carry the *real* per-item
        # organizing problems its own analysis found.  A source whose
        # RecognitionType, Metadata identity, Classification or destination
        # conflict genuinely blocked becomes a native review on that Task, so the
        # operator resolves it through the existing four-type forms instead of
        # being handed a summary they can never make ready.

        # A completed analysis always yields one complete plan, whether the
        # *walk* proved every admitted source or only a known, explicitly
        # reviewable subset.  Completeness decides the run status and which
        # items are ready for confirmation; it must never decide whether the
        # plan itself is persisted.  Publishing a link without its rows would
        # hand the operator a "summary ready" state and a plan identity that
        # resolves to nothing, so the plan rows and the link always travel
        # together through the same atomic publication.
        # The plan was computed against the frozen intent while the Provider
        # call was in flight, so the run record may since have been paused,
        # resumed, cancelled or taken over.  The *publication* of that plan is
        # therefore one atomic commit: the plan rows, the settled projection,
        # the exact plan link and the claim release are written under the
        # current claim and version, so a control that won the race keeps
        # deciding the lifecycle and an accepted pause/cancel can never be
        # followed by a freshly confirmable plan.  When the atomic boundary is
        # available the plan never touches the database before the fence: a
        # lost race leaves *no* plan row at all.  Nothing here waits on Storage
        # or a Provider inside the transaction.
        now = self._clock()
        complete = (
            discovery.progress.incomplete_reason is DiscoveryIncompleteReason.NONE
            and discovery_material_refusal(discovery.progress) is None
        )
        updated = replace(
            discovery,
            status=(DiscoveryStatus.COMPLETED if complete else DiscoveryStatus.PARTIAL_SUCCESS),
            version=discovery.version + 1,
            preview_id=preview_id,
            updated_at=now,
            error=None,
            claim_worker_id=None,
            claim_token=None,
            claim_expires_at=None,
            progress=replace(
                discovery.progress,
                phase="prepared",
                message=(
                    "the exact zero-mutation plan summary is ready; review it and explicitly "
                    "confirm the ready subset to organize"
                ),
            ),
        )
        try:
            return self._publish_prepared_plan(
                updated,
                plan=preview,
                expected_version=discovery.version,
                claim_token=claim_token,
            )
        except (DiscoveryConflict, DiscoveryOwnershipLost):
            # The plan this pass analyzed is unpublished work of a control that
            # already lost.  The atomic boundary leaves no plan row at all; the
            # degraded legacy path (a repository without the atomic boundary)
            # retires the plan before reporting the refusal, so it is neither
            # readable as the intent's current summary nor enterable for a
            # paused or cancelled run.  It was never linked or confirmed.
            self._discard_uncommitted_plan(discovery.intent_id, preview_id)
            raise

    def _publish_prepared_plan(
        self,
        discovery: MediaDiscovery,
        *,
        plan: object,
        expected_version: int,
        claim_token: str,
    ) -> MediaDiscovery:
        """Publish one analyzed plan and release its claim as one fenced write.

        With the atomic repository boundary the plan rows and the discovery
        publication are the *same* transaction: the plan identity, status, the
        exact plan link and the claim release commit together, guarded by the
        version CAS *and* the exact live claim.  A control or a successor that
        won either fence leaves the prepared plan entirely unwritten.  A
        repository without that boundary (a bounded test double) degrades to
        the legacy write plus compensating retirement, which never deletes
        evidence and never leaves a confirmable current plan behind.

        The plan is mandatory: every analyzed pass produced one, and a link
        published without its rows would be a summary the operator could never
        read.  A pass that somehow has no plan fails closed instead of
        publishing a dangling identity.
        """

        if plan is None:  # pragma: no cover - a programming boundary, not an operator path
            raise DiscoveryUnavailable("an analyzed plan must be published with its run link")
        prepared_plan = replace(plan, updated_at=discovery.updated_at)
        publisher = getattr(self._repository, "publish_media_discovery_plan_with_plan", None)
        if callable(publisher):
            _published_discovery, _published_plan = publisher(
                discovery,
                prepared_plan,
                expected_version=expected_version,
                claim_token=claim_token,
            )
            return _published_discovery
        legacy_publisher = getattr(self._repository, "publish_media_discovery_plan", None)
        if callable(legacy_publisher):
            persister = getattr(self._preview_service, "_persist_create", None)
            if callable(persister):
                persister(prepared_plan)
            return legacy_publisher(
                discovery,
                expected_version=expected_version,
                claim_token=claim_token,
            )
        persisted = self._progress.persist(
            discovery, expected_version=expected_version, claim_token=claim_token
        )
        self._progress.release_claim(persisted.discovery_id, claim_token)
        return persisted

    def _discard_uncommitted_plan(self, intent_id: str | None, preview_id: str) -> None:
        """Retire one analyzed plan whose run lost the publication race.

        The plan was produced by this Worker under the run's pinned scope and
        configuration but never published, linked to the run or confirmed.  It
        is marked stale (not deleted) so it stays truthful, non-current history
        and can never be selected by the plan admission.
        """

        if not intent_id:
            return
        service = self._preview_service
        discarder = getattr(service, "discard_uncommitted", None)
        if not callable(discarder):
            return
        try:
            discarder(intent_id, preview_id)
        except Exception:  # noqa: BLE001 - retiring a never-published plan is best effort
            return

    def _apply_native_decisions(
        self, discovery: MediaDiscovery, intent, remaining: tuple[str, ...]
    ) -> tuple[object, tuple[str, ...]]:
        """Fold resolved native decisions on this Task into its linked intent.

        Only a *resolved* Recognition/Classification review or a resolved Metadata
        candidate/correction is applied, and only when it belongs to a TaskItem of
        this exact organizing Task and its exact source.  Recognition additionally
        requires this item to be undecided: a rule-resolved or operator-saved type is
        never overwritten by a review of another attempt.

        The application goes through the ordinary ``update_choice`` optimistic save,
        so it persists the pinned policy mapping with its own audit and version.  A
        decision that cannot be applied (a stale version, a removed policy) is left
        alone: the item stays a real native problem instead of being forced ready.
        """

        updates: list[tuple[str, dict[str, object]]] = []
        item_ids = self._organize_task_item_ids(discovery.organize_task_id)
        for intent_item in intent.items:
            if intent_item.item_id not in remaining:
                continue
            linked = self._native_decision_for(intent_item, item_ids)
            if linked is None:
                continue
            updates.append((intent_item.item_id, linked))
        if not updates:
            return intent, remaining
        current = intent
        for item_id, patch in updates:
            item = next((value for value in current.items if value.item_id == item_id), None)
            if item is None:
                continue
            try:
                current = self._intent_service.update_choice(
                    current.intent_id,
                    item_id,
                    patch,
                    expected_version=current.version,
                    actor=discovery.actor,
                    expected_item_version=item.version,
                )
            except Exception:  # noqa: BLE001 - an unapplied decision stays a real problem
                continue
        still_remaining = tuple(
            value.item_id for value in current.items if value.item_id in set(remaining)
        )
        return current, still_remaining

    def _organize_task_item_ids(self, task_id: str | None) -> tuple[str, ...]:
        reader = getattr(self._repository, "list_items", None)
        if task_id is None or not callable(reader):
            return ()
        try:
            return tuple(value.item_id for value in reader(task_id))
        except Exception:  # noqa: BLE001 - an unreadable Task holds no decision authority
            return ()

    def _native_decision_for(self, intent_item, item_ids: tuple[str, ...]) -> dict[str, object]:
        """The one bounded choice patch this item's own resolved review justifies.

        Only a *type* decision can make an undecided item decidable.  Metadata,
        Classification and Conflict reviews are only reachable once a type exists,
        so they are never a substitute for one and are handled by the analysis that
        runs after this decision (and by the existing recovery continuation).
        """

        if intent_item.choice.decided:
            # A rule-resolved or operator-saved type is a real decision; a review of
            # another attempt must never overwrite it.
            return None
        for item_id in item_ids:
            review = self._safe_call("get_recognition_review_for_item", item_id)
            if review is None:
                continue
            if getattr(review, "source_path", None) != intent_item.source.path:
                continue
            if getattr(getattr(review, "status", None), "value", None) != "resolved":
                continue
            selected = getattr(review, "selected_recognition_type", None)
            if isinstance(selected, str) and selected:
                return {"recognitionTypeId": selected}
        return None

    def _safe_call(self, name: str, *arguments):
        reader = getattr(self._repository, name, None)
        if not callable(reader):
            return None
        try:
            return reader(*arguments)
        except Exception:  # noqa: BLE001 - one bounded read, never a media fault
            return None

    def _native_review_decisions(self, discovery: MediaDiscovery):
        """Resolved four-type decisions this admitted Task already owns.

        The same manual Task is the single durable subject for its own
        re-analysis, so a decision the operator saved on one of its items must be
        consumed by the next analysis of that exact source instead of
        re-publishing the same problem (which the review tables, keyed on
        ``item_id``, could never store twice).  Only RESOLVED records reach the
        Preview and each is rebound to the pinned policy there; every read is
        bounded and never contacts a Provider.
        """

        task_id = discovery.organize_task_id
        reader = getattr(self._repository, "list_items", None)
        if task_id is None or not callable(reader):
            return None
        try:
            items = tuple(reader(task_id))
        except Exception:  # noqa: BLE001 - an unreadable Task holds no decisions
            return None
        if not items:
            return None
        from mediaflow.application.recovery_decisions import (
            ResolvedContinuationDecisions,
            keep_newest_metadata_decisions,
        )
        from mediaflow.domain.classification_review import ClassificationReviewStatus
        from mediaflow.domain.metadata_correction import MetadataCorrectionStatus
        from mediaflow.domain.metadata_review import MetadataReviewStatus
        from mediaflow.domain.recognition_review import RecognitionReviewStatus
        from mediaflow.domain.task_persistence import ConfirmationStatus

        keys = {(item.storage_id, item.source_path) for item in items}
        item_ids = {item.item_id for item in items}
        confirmations: dict[tuple[str, str], object] = {}
        metadata_reviews: dict[tuple[str, str], object] = {}
        metadata_corrections: dict[tuple[str, str], object] = {}
        classification_reviews: dict[tuple[str, str], object] = {}
        recognition_reviews: dict[tuple[str, str], object] = {}
        for item in items:
            key = (item.storage_id, item.source_path)
            review = self._safe_call("get_recognition_review_for_item", item.item_id)
            if (
                review is not None
                and review.status is RecognitionReviewStatus.RESOLVED
                and review.selected_recognition_type
            ):
                recognition_reviews[key] = review
            review = self._safe_call("get_metadata_review_for_item", item.item_id)
            if (
                review is not None
                and review.status is MetadataReviewStatus.RESOLVED
                and review.selected_provider
                and review.selected_provider_id
                and review.selected_media_type
            ):
                metadata_reviews[key] = review
            review = self._safe_call("get_metadata_correction_for_item", item.item_id)
            if (
                review is not None
                and review.status is MetadataCorrectionStatus.RESOLVED
                and review.corrected_media_type
            ):
                metadata_corrections[key] = review
            review = self._safe_call("get_classification_review_for_item", item.item_id)
            if (
                review is not None
                and review.status is ClassificationReviewStatus.RESOLVED
                and review.selected_rule_id
                and review.selected_media_library_id
                and review.selected_relative_path
            ):
                classification_reviews[key] = review
        lister = getattr(self._repository, "list_confirmations", None)
        if callable(lister):
            try:
                resolved = tuple(lister(status=ConfirmationStatus.RESOLVED))
            except TypeError:
                resolved = tuple(lister(status=ConfirmationStatus.RESOLVED.value))
            for confirmation in resolved:
                # A conflict decision belongs to one exact Task and item.  A new
                # request for the same unchanged source is deliberately a new
                # Task, so a RESOLVED confirmation of a different (for example
                # cancelled) Task must never be re-applied merely because the
                # Storage path matches.  Only this Task's own item decisions are
                # consumed; different Tasks cannot inherit each other's choices.
                if confirmation.task_id != task_id or confirmation.item_id not in item_ids:
                    continue
                key = (confirmation.source_storage_id, confirmation.source_path)
                if key in keys:
                    confirmations[key] = confirmation
        keep_newest_metadata_decisions(metadata_reviews, metadata_corrections)
        if not (
            confirmations
            or metadata_reviews
            or metadata_corrections
            or classification_reviews
            or recognition_reviews
        ):
            return None
        return ResolvedContinuationDecisions(
            confirmations=confirmations,
            metadata_reviews=metadata_reviews,
            metadata_corrections=metadata_corrections,
            classification_reviews=classification_reviews,
            recognition_reviews=recognition_reviews,
        )

    def _remaining_intent_item_ids(self, intent) -> tuple[str, ...]:
        """The intent items a fresh preparation analysis may still review.

        An item that any durable execution of this intent already admitted is
        permanently excluded: a completed, failed, ignored or uncertain sibling
        must never be folded back into a new plan summary.  The set comes from
        the persisted ``manual_execution_items`` authority, not from whether a
        source file still exists or from a truncated recent-execution list, so
        the decision is exact and durable across restarts.
        """

        reader = getattr(self._repository, "list_manual_execution_item_ids_for_intent", None)
        admitted: frozenset[str] = frozenset()
        if callable(reader):
            try:
                admitted = frozenset(reader(intent.intent_id))
            except Exception:  # noqa: BLE001 - a missing reader keeps every item eligible
                admitted = frozenset()
        return tuple(item.item_id for item in intent.items if item.item_id not in admitted)

    def _exclude_settled_intent_items(
        self, discovery: MediaDiscovery, intent, remaining: tuple[str, ...]
    ) -> tuple[str, ...]:
        """Drop intent items this exact Task already settled.

        The admitted Task's own durable TaskItem is the disposition authority for
        its re-analysis.  A source the operator ignored, a source already executed
        and a technical analysis failure already recorded must not be folded back
        into a fresh summary merely because a later planning pass now succeeds:
        re-offering it would re-authorize and execute the same source a second time
        under one work.  A source still waiting for its own recognition/metadata/
        classification decision or its initial confirmation stays eligible, so a
        legal sibling keeps proceeding.  A *deliberate new* organizing request is a
        new Task, which this exact-Task rule never touches.
        """

        task_id = discovery.organize_task_id
        if task_id is None or not remaining:
            return remaining
        reader = getattr(self._repository, "list_items", None)
        if not callable(reader):
            return remaining
        try:
            items = tuple(reader(task_id))
        except Exception:  # noqa: BLE001 - an unreadable Task keeps the prior eligibility
            return remaining
        settled = {
            (item.storage_id, item.source_path)
            for item in items
            if item.status in SETTLED_ITEM_STATUSES
        }
        if not settled:
            return remaining
        eligible = set(remaining)
        return tuple(
            item.item_id
            for item in intent.items
            if item.item_id in eligible
            and (item.source.storage_id, item.source.path) not in settled
        )
