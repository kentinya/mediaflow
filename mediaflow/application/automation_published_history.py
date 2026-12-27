"""Read the exact published Automation definition from durable history and pins."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.automation import AutomationTaskDefinition
from mediaflow.domain.configuration_management import ManagedConfigurationStatus

#: Rows read per page when walking the durable activation ledger for one
#: definition's retained published history. This is a *page* size, not a window:
#: the walk continues from
#: the ledger's own monotonic ``sequence`` cursor until a short page proves it
#: reached the end, so a publication is still located after any number of later
#: ordinary publications. It is deliberately no larger than the smallest reader
#: bound the repository offers, so a full page is always detectable as a
#: possibly-truncated read rather than silently mistaken for the end.
ACTIVATION_TRAIL_PAGE_SIZE = 200


@dataclass(frozen=True)
class _PublishedHistory:
    """One removed definition's resolved published revision, or why it is unknown.

    ``revision`` is the exact published revision whose document still contains
    the definition, and ``item`` is that revision's definition read from the
    same evidence, or ``None`` when the durable activation ledger was read
    completely and provably never published it. ``available`` is ``False`` when
    the evidence could not be read completely; the caller must then report
    bounded unavailability instead of presenting absence as a proven
    non-publication.
    """

    revision: object | None
    available: bool
    item: dict[str, object] | None = None


@dataclass(frozen=True)
class _DefinitionRead:
    """One published revision's definition section, or why it proves nothing.

    ``readable`` is ``False`` when the revision's definition section is
    structurally corrupt — the document or that section is not the shape the
    managed contract requires. Absence from an unreadable section is *not*
    evidence that the revision did not carry the definition, so a caller must
    report unavailable evidence instead of a proven non-publication.
    """

    readable: bool
    item: dict[str, object] | None


class _ActivationLedgerUnavailable(RuntimeError):
    """The activation ledger could not be read completely and in order."""


def occurrence_pin(occurrence: object) -> dict[str, object]:
    """The exact published-revision pin a durable occurrence recorded.

    An occurrence row pins the configuration revision its run consumed by
    identity, version and digest, plus the definition fingerprint. Those four
    values are the durable proof of the exact published run context, and they
    are read here in one place so every historical reader pins identically.
    """

    row = getattr(occurrence, "document", lambda: None)() if occurrence else None
    if not isinstance(row, dict):
        return {}
    pin: dict[str, object] = {}
    revision_id = row.get("configurationRevisionId")
    if isinstance(revision_id, str) and revision_id:
        pin["pinned_revision_id"] = revision_id
    version = row.get("configurationRevisionVersion")
    if version is not None:
        pin["pinned_revision_version"] = version
    digest = row.get("configurationRevisionDigest")
    if isinstance(digest, str) and digest:
        pin["pinned_revision_digest"] = digest
    fingerprint = row.get("definitionFingerprint")
    if isinstance(fingerprint, str) and fingerprint:
        pin["pinned_fingerprint"] = fingerprint
    return pin


def definition_fingerprint(item: dict[str, object]) -> str | None:
    """The exact definition identity fingerprint, when the domain can compute it."""

    try:
        return AutomationTaskDefinition.from_document(item).definition_fingerprint
    except (TypeError, ValueError, KeyError):
        return None


class AutomationPublishedHistory:
    def __init__(
        self,
        managed: ManagedConfigurationService,
        definition_objects: Callable[[Mapping[str, object]], list[dict[str, object]]],
    ) -> None:
        self._managed = managed
        self._repository = managed.repository
        self._definition_objects = definition_objects

    def resolve(
        self,
        definition_id: str,
        *,
        pinned_revision_id: str | None = None,
        pinned_revision_version: object = None,
        pinned_revision_digest: str | None = None,
        pinned_fingerprint: str | None = None,
    ) -> _PublishedHistory:
        """The newest published revision containing the definition, exactly read.

        The pinned occurrence's revision is read by its own identity, which is
        the strongest durable proof and involves no window at all: the retained
        occurrence row exists only because that exact published revision ran.
        A missing or contradictory pinned revision is unavailable; it must not
        fall back to a different published revision. Only when no revision ID
        pin exists is the activation ledger walked with a real ``sequence``
        cursor, so a publication is still located after any number of later
        ordinary publications. ``available`` is ``False`` whenever the read
        could not be completed: absence from an incomplete read is not evidence
        that nothing was ever published.

        A published revision is trusted only after its own integrity checks
        pass. A structurally corrupt document or definition section, or a
        document that no longer matches its persisted digest, is *unreadable*
        evidence: it can neither prove that the revision did not carry the
        definition nor be skipped in favour of older context, so the whole read
        is unavailable. When an activation's own bounded evidence positively
        names the definition but that revision's verified document does not
        carry it, the two durable records contradict each other and the read is
        likewise unavailable instead of resolving a different, older revision.
        """

        if pinned_revision_id is not None:
            try:
                revision = self._repository.get_revision(pinned_revision_id)
            except Exception:
                return _PublishedHistory(None, False)
            if revision is None or not self._pin_matches(
                revision, pinned_revision_version, pinned_revision_digest
            ):
                # A missing revision or contradictory pin is unavailable. Do
                # not resolve a different publication by fingerprint or recency.
                return _PublishedHistory(None, False)
            if revision.status is not ManagedConfigurationStatus.SUPERSEDED:
                # A removed definition's run context must be a published
                # historical revision, never an Active or unpublished Draft.
                return _PublishedHistory(None, False)
            read = self._definition_read(revision, definition_id)
            if not read.readable or read.item is None:
                # A corrupt pinned revision, or a pin naming a revision whose
                # verified document does not carry the definition, is
                # unavailable rather than proof of a different publication.
                return _PublishedHistory(None, False)
            if pinned_fingerprint is not None and definition_fingerprint(read.item) != (
                pinned_fingerprint
            ):
                return _PublishedHistory(None, False)
            return _PublishedHistory(revision, True, read.item)
        revision_pin_present = (
            pinned_revision_digest is not None or pinned_revision_version is not None
        )
        fingerprint_pin_present = pinned_fingerprint is not None
        any_pin_present = revision_pin_present or fingerprint_pin_present
        try:
            for revision_id, audit in self._activation_ledger():
                named = self._activation_names_definition(audit, definition_id)
                if named is False:
                    # The activation's own complete evidence proves this
                    # revision did not carry the definition, so its document
                    # need not be read at all.
                    continue
                try:
                    revision = self._repository.get_revision(revision_id)
                except Exception:
                    return _PublishedHistory(None, False)
                if revision is None:
                    # An activation names a revision durable authority no
                    # longer holds. Absence from the unreadable revision is
                    # unavailable, never a proven non-publication.
                    return _PublishedHistory(None, False)
                if revision.status is ManagedConfigurationStatus.ACTIVE:
                    continue
                if revision.status is not ManagedConfigurationStatus.SUPERSEDED:
                    return _PublishedHistory(None, False)
                read = self._definition_read(revision, definition_id)
                if not read.readable:
                    # The activation names this revision, but its document or
                    # definition section is structurally corrupt or no longer
                    # matches its digest. Absence from unreadable evidence
                    # proves nothing: report unavailable rather than skipping
                    # to older context or declaring the definition unpublished.
                    return _PublishedHistory(None, False)
                item = read.item
                matches_revision_pin = revision_pin_present and self._pin_matches(
                    revision, pinned_revision_version, pinned_revision_digest
                )
                if matches_revision_pin:
                    if item is None:
                        return _PublishedHistory(None, False)
                    if fingerprint_pin_present and definition_fingerprint(item) != (
                        pinned_fingerprint
                    ):
                        return _PublishedHistory(None, False)
                    return _PublishedHistory(revision, True, item)
                if item is None:
                    if named is True:
                        # The activation's own bounded evidence positively
                        # carried the definition while the verified document no
                        # longer does. The durable records contradict each
                        # other, so no revision may be substituted for it.
                        return _PublishedHistory(None, False)
                    continue
                if fingerprint_pin_present:
                    if definition_fingerprint(item) == pinned_fingerprint:
                        return _PublishedHistory(revision, True, item)
                    continue
                if not any_pin_present:
                    # Pages are newest-first. The first matching activated
                    # revision is therefore the desired historical context.
                    return _PublishedHistory(revision, True, item)
        except _ActivationLedgerUnavailable:
            return _PublishedHistory(None, False)
        return _PublishedHistory(None, not any_pin_present)

    @staticmethod
    def _pin_matches(
        revision, pinned_revision_version: object, pinned_revision_digest: str | None
    ) -> bool:
        """Whether a revision is consistent with an occurrence's recorded pin.

        A pin that records no digest/version cannot contradict anything. A pin
        that records them must match exactly: a mismatch means the durable
        evidence disagrees with itself, so the read is unavailable rather than
        silently resolving a different revision's identity.
        """

        if pinned_revision_digest is not None and str(revision.digest) != pinned_revision_digest:
            return False
        if pinned_revision_version is not None and str(revision.version) != str(
            pinned_revision_version
        ):
            return False
        return True

    def _activation_ledger(self) -> Iterator[tuple[str, object]]:
        """Yield durable activations newest-first through bounded cursor pages.

        Paging uses the ledger's own strictly monotonic ``sequence`` as a real
        cursor, so the walk is not a window: it reaches activations older than
        any number of later ordinary publications. Each page is validated
        before it is yielded; a short page proves the end, while a missing,
        repeated, unordered or out-of-range cursor makes the evidence
        unavailable rather than silently hiding an activation. Only one page
        is held at a time.
        """

        repository = self._managed.repository
        targeted = getattr(repository, "list_command_audits_before", None)
        latest = getattr(repository, "latest_command_audit_sequence", None)
        if not callable(targeted) or not callable(latest):
            raise _ActivationLedgerUnavailable("activation ledger cursor readers are unavailable")
        page_size = ACTIVATION_TRAIL_PAGE_SIZE
        try:
            latest_sequence = latest()
            if (
                isinstance(latest_sequence, bool)
                or not isinstance(latest_sequence, int)
                or latest_sequence < 0
            ):
                raise _ActivationLedgerUnavailable("activation ledger high-water mark is invalid")
            marker = latest_sequence + 1
            while True:
                page = targeted(("activate",), before_sequence=marker, limit=page_size)
                if not page:
                    return
                sequences = []
                for audit in page:
                    sequence = getattr(audit, "sequence", None)
                    if (
                        isinstance(sequence, bool)
                        or not isinstance(sequence, int)
                        or sequence <= 0
                        or sequence >= marker
                    ):
                        raise _ActivationLedgerUnavailable("activation audit cursor is invalid")
                    sequences.append(sequence)
                if any(newer <= older for newer, older in zip(sequences, sequences[1:])):
                    raise _ActivationLedgerUnavailable("activation audit cursors are unordered")
                for audit in page:
                    revision_id = audit.after.get("revisionId")
                    if not isinstance(revision_id, str) or not revision_id:
                        revision_id = str(audit.object_id)
                    yield revision_id, audit
                if len(page) < page_size:
                    return
                marker = sequences[-1]
        except _ActivationLedgerUnavailable:
            raise
        except Exception as error:
            raise _ActivationLedgerUnavailable from error

    @staticmethod
    def _activation_names_definition(audit: object, definition_id: str) -> bool | None:
        """Whether one activation's own bounded evidence names the definition.

        ``True`` means the activation positively carried it. ``False`` means the
        activation's evidence is positively complete — explicitly not truncated
        and covering exactly the recorded total — so absence proves this
        revision did not carry it. ``None`` means completeness cannot be proven,
        so absence proves nothing and the revision document must be read.
        """

        definitions = audit.after.get("automationTaskDefinitions")
        if not isinstance(definitions, dict):
            return None
        items = definitions.get("items")
        if not isinstance(items, list):
            return None
        if any(isinstance(item, dict) and str(item.get("id")) == definition_id for item in items):
            return True
        total = definitions.get("total")
        if definitions.get("truncated") is not False:
            return None
        if not isinstance(total, int) or isinstance(total, bool) or total != len(items):
            return None
        return False

    def _definition_read(self, revision, definition_id: str) -> _DefinitionRead:
        """One published revision's definition, or proof that it cannot be read.

        The persisted revision is trusted only when its own integrity checks
        pass — supported document schema and a document that still matches its
        persisted digest — and its definition section is the array of bounded
        objects the managed contract requires. ``readable`` is ``False`` for a
        corrupt document or section: absence from such evidence proves nothing,
        so a caller must report unavailable evidence instead of a false absence
        that would release an unpublished Draft candidate or 404 a removed
        definition's real history.
        """

        try:
            self._managed.verify_integrity(revision)
        except Exception:
            return _DefinitionRead(False, None)
        try:
            values = self._definition_objects(revision.document)
        except (ValueError, KeyError, TypeError):
            return _DefinitionRead(False, None)
        return _DefinitionRead(
            True,
            next((entry for entry in values if str(entry.get("id")) == definition_id), None),
        )
