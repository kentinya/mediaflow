"""Focused Automation Task Definition publication (Slice 43, Task 43.1).

This module owns the narrow command and projection boundary the native V2
Automation workspace needs to maintain one Automation Task Definition without
orchestrating Draft/Validate/Activate as separate operator steps.

It deliberately composes the existing authorities instead of duplicating them:

* normalization, reference checks, whole-document validation, audit and
  optimistic concurrency stay in :class:`ConfigurationObjectService` /
  :class:`ManagedConfigurationService`, so a V2 Save can never accept, reject or
  normalize a field differently from V1, the API, the CLI or the runtime;
* publication is one checked atomic activation of an exact focused successor
  composed from the observed immutable Active.  The successor changes only the
  selected definition — every other configuration section and every sibling
  definition stays byte-identical — so publication cannot carry unrelated Draft
  edits, and the previously reviewed Storage/strategy/destination semantics of
  the Active snapshot are preserved unchanged;
* removal publishes the removal successor as the durable live stop: the
  published Enabled definition is what gates future scheduling, so removing it
  stops every future scheduled effect while occurrences, Jobs/Tasks/Results,
  audits and admitted pins are never erased.

Reads (form opening, projections, schedule calculation) create no Draft, call no
Provider, start no scan/Job/Task/occurrence and mutate no Storage, and no
projection returns a secret value.
"""

from __future__ import annotations

import copy
import re
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import NAMESPACE_URL, uuid5
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_values import (
    canonical_objects,
)
from mediaflow.domain.automation import AutomationTaskDefinition, AutomationTaskRunMode
from mediaflow.domain.automation_settings import maximum_files_per_run
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationActivationConflict,
    ConfigurationChangeAudit,
    ConfigurationObjectKind,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.cron import CronExpression
from mediaflow.domain.organizer import ConflictStrategy
from mediaflow.domain.security import ApiPermission
from mediaflow.infrastructure.strategy_user_configuration import parse_organize_policy

AUTOMATION_DEFINITION_CAP = 10_000
MAX_DEFINITION_ID_LENGTH = 64
MAX_DEFINITION_NAME_LENGTH = 120
MAX_DEFINITION_SCOPE_LENGTH = AutomationTaskDefinition.MAX_SCOPE_LENGTH
MAX_DEFINITION_TIMEZONE_LENGTH = AutomationTaskDefinition.MAX_TIMEZONE_LENGTH
MAX_DEFINITION_ITEM_LIMIT = AutomationTaskDefinition.MAX_ITEM_LIMIT
MAX_DEFINITION_INTERVAL_SECONDS = AutomationTaskDefinition.MAX_INTERVAL_SECONDS
UPCOMING_RUN_LIMIT = 5

#: Rows read per page when walking the durable activation ledger for one
#: definition's retained published history. Like ``COMMAND_TRAIL_PAGE_SIZE``
#: this is a *page* size, not a window on the answer: the walk continues from
#: the ledger's own monotonic ``sequence`` cursor until a short page proves it
#: reached the end, so a publication is still located after any number of later
#: ordinary publications. It is deliberately no larger than the smallest reader
#: bound the repository offers, so a full page is always detectable as a
#: possibly-truncated read rather than silently mistaken for the end.
ACTIVATION_TRAIL_PAGE_SIZE = 200

#: Rows read per page when walking a definition's durable command trail. This
#: is a *page* size, not a window on the answer: the walk continues with a real
#: monotonic cursor until a short page proves the trail ended, so the bound
#: limits one query, never the amount of evidence that can be reconciled. It is
#: deliberately no larger than the smallest reader bound the repository offers,
#: so an incomplete read is always detectable rather than silently mistaken for
#: the end of the trail.
COMMAND_TRAIL_PAGE_SIZE = 200

AUTOMATION_DEFINITION_SECTION = "automationTaskDefinitions"

#: The exact typed-form surface one focused Automation definition command owns.
#: Aliases the legacy whole-document surface tolerates (``runMode``, ``limit``,
#: ``schedule``) are intentionally absent: the typed form owns canonical fields
#: only, so a browser request can never publish a second spelling of the same
#: concept.
AUTOMATION_DEFINITION_FORM_FIELDS: frozenset[str] = frozenset(
    {
        "id",
        "name",
        "enabled",
        "resourceLibraryId",
        "sourceScope",
        "mode",
        "itemLimit",
        "intervalSeconds",
        "cron",
        "timezone",
    }
)

#: Display defaults that mirror the real domain defaults for an omitted field.
AUTOMATION_DEFINITION_FORM_DEFAULTS: dict[str, object] = {
    "name": "",
    "enabled": False,
    "resourceLibraryId": "",
    "sourceScope": None,
    "mode": AutomationTaskRunMode.AUTOMATIC_ORGANIZATION.value,
    "itemLimit": 100,
    "intervalSeconds": 3600.0,
    "cron": None,
    "timezone": None,
}

_SAFE_DEFINITION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,63}$")


@dataclass(frozen=True)
class _DefinitionCommandAudit:
    """One durable Automation definition command's bounded audit evidence.

    ``revision_id`` is the Draft revision the command was edited into (the
    audit row's own ``object_id``); its publication is proven separately from
    that revision's activation evidence, never from today's Active pointer.
    """

    audit_id: str
    revision_id: str
    action: str
    occurred_at: str
    context: dict[str, object]
    actor: str


@dataclass(frozen=True)
class _DefinitionCommandEvidence:
    """The result of reading one definition's durable command trail.

    ``complete`` is the truthfulness gate: it is ``True`` only when the whole
    trail was walked to its end *and* every located command's publication proof
    was readable.  An incomplete read can never be reported as "no command was
    ever submitted", because absence of evidence is not evidence of absence.
    """

    commands: tuple[_DefinitionCommandAudit, ...]
    complete: bool


@dataclass(frozen=True)
class _PublicationProof:
    """Whether one command's own revision provably published its candidate.

    ``revision_id`` names the publishing revision when publication is proven.
    ``available`` is ``False`` when the durable proof could not be read at all
    (a repository failure); the outcome is then *unknown*, and must never be
    presented as a proven non-publication.
    """

    revision_id: str | None
    available: bool

    @property
    def published(self) -> bool:
        return self.revision_id is not None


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
class _StoredDefinition:
    """One definition's stored value together with its truthful lifecycle state.

    ``state`` is ``"active"``, ``"historical"``, ``"draft-only"`` or
    ``"absent"``, derived from the same single evidence read that produced
    ``item`` so no second lookup can label it differently.
    """

    item: dict[str, object] | None
    state: str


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


def _bounded(value: object, maximum: int) -> str | None:
    if not isinstance(value, str):
        return None
    return value[:maximum]


def _occurrence_pin(occurrence: object) -> dict[str, object]:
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


class AutomationWorkspaceCommandService:
    """One checked Save or lifecycle command per intended definition change."""

    def __init__(self, objects: ConfigurationObjectService) -> None:
        self._objects = objects
        self._managed = objects._managed
        self._repository = objects._repository
        # Bound by the API layer: a zero-argument reader that returns the
        # definition's newest durable occurrence (or None).  It is used only
        # for read-only historical resolution, never for authority.
        self._occurrence_store = None

    def bind_occurrence_store(self, reader) -> None:
        """Bind the durable-occurrence reader used for historical resolution."""

        self._occurrence_store = reader

    # ------------------------------------------------------------------
    # Reads (zero configuration, Provider, Task/Job or Storage side effects)
    # ------------------------------------------------------------------

    def authority(self) -> dict[str, object]:
        """The exact Active identity a page binds its next Save to."""

        active = self._require_active_read("authority")
        return {"active": self._safe_active(active), "sideEffects": "none"}

    def form_authority(self, *, permissions=None) -> dict[str, object]:
        """The bounded typed-form authority derived from the actual domain.

        The projection answers "which fields, references and bounds exist here"
        from the same domain constants, configured ResourceLibraries and run
        modes the backend already uses.  It never invents a mode or schedule
        form, and it starts no work.

        When the caller supplies the connected principal's permissions, the
        projection also answers which commands this principal may actually
        publish: configuration commands need the configuration management and
        activation permissions, and publishing an *enabled* definition — at
        create time or later — additionally needs the scheduled execution
        permission the shared activation boundary enforces.  The reasons are
        bounded, operator-facing and secret-free; the backend command paths
        remain the only authority.
        """

        active = self._require_active_read("form authority")
        resource_libraries = [
            {
                "id": _bounded(item.get("id"), MAX_DEFINITION_ID_LENGTH),
                "name": _bounded(item.get("name"), MAX_DEFINITION_NAME_LENGTH),
                "enabled": item.get("enabled", True) is not False,
                "storageId": _bounded(item.get("storageId"), MAX_DEFINITION_ID_LENGTH),
                "storagePath": _bounded(item.get("storagePath"), MAX_DEFINITION_SCOPE_LENGTH),
            }
            for item in canonical_objects(active.document, "resourceLibraries")
        ]
        if permissions is None:
            # Direct service use (tests, internal callers) keeps the historic
            # permissive projection; the API layer always passes the connected
            # principal's permissions, so the served document never guesses.
            actions: dict[str, object] = {
                "create": True,
                "edit": True,
                "copy": True,
                "toggle": True,
                "remove": True,
                "enable": True,
                "createEnabled": True,
            }
            action_reasons: dict[str, object] = {
                "enable": None,
                "createEnabled": None,
            }
        else:
            granted = set(permissions)
            manage = ApiPermission.MANAGE_CONFIGURATION in granted
            activate = ApiPermission.ACTIVATE_CONFIGURATION in granted
            scheduled = ApiPermission.GRANT_UNATTENDED_EXECUTION in granted
            configuration = manage and activate
            actions = {
                "create": configuration,
                "edit": configuration,
                "copy": configuration,
                "toggle": configuration,
                "remove": configuration,
                "enable": configuration and scheduled,
                "createEnabled": configuration and scheduled,
            }

            def _enable_reason() -> str:
                missing = []
                if not manage:
                    missing.append("配置管理")
                if not activate:
                    missing.append("配置激活")
                if not scheduled:
                    missing.append("定时执行")
                detail = "、".join(missing)
                return f"当前身份缺少{detail}权限，不能启用定时计划。"

            action_reasons = {
                "enable": None if actions["enable"] else _enable_reason(),
                "createEnabled": (None if actions["createEnabled"] else _enable_reason()),
            }
        return {
            "active": self._safe_active(active),
            "sideEffects": "none",
            "fields": sorted(AUTOMATION_DEFINITION_FORM_FIELDS),
            "defaults": copy.deepcopy(AUTOMATION_DEFINITION_FORM_DEFAULTS),
            "resourceLibraries": resource_libraries,
            "maximumFilesPerRun": maximum_files_per_run(active.document.get("automation", {})),
            "executionEffects": {
                # Managed Rules saves use domain spellings (e.g. `move`), while
                # imports may retain aliases/casing. Project distinct runtime
                # operations in the Web contract's uppercase vocabulary.
                "operations": sorted(
                    {
                        parse_organize_policy(value).operation.value.upper()
                        for value in active.document.get("organizePolicies", [])
                    }
                ),
                "overwrite": any(
                    parse_organize_policy(value).conflict_strategy is ConflictStrategy.OVERWRITE
                    for value in active.document.get("organizePolicies", [])
                ),
                "sourceCleanup": any(
                    value.get("sourceDirectoryCleanup", {}).get("mode", "none") != "none"
                    for value in active.document.get("organizePolicies", [])
                ),
            },
            "enums": {
                # The single retained mode.  A removed mode or alias is not
                # advertised, so a form can never offer one as a legal choice.
                "modes": [item.value for item in AutomationTaskRunMode.runnable_modes()],
                "scheduleTypes": ["interval", "cron"],
            },
            "limits": {
                "id": MAX_DEFINITION_ID_LENGTH,
                "name": MAX_DEFINITION_NAME_LENGTH,
                "sourceScope": MAX_DEFINITION_SCOPE_LENGTH,
                "timezone": MAX_DEFINITION_TIMEZONE_LENGTH,
                "itemLimit": {"minimum": 1, "maximum": MAX_DEFINITION_ITEM_LIMIT},
                "intervalSeconds": {
                    # The domain accepts any finite value greater than zero:
                    # fractional seconds such as 1.5 are supported values, so
                    # the bound is an exclusive minimum, not an integer floor.
                    "minimum": 0,
                    "exclusiveMinimum": True,
                    "maximum": MAX_DEFINITION_INTERVAL_SECONDS,
                },
            },
            "actions": actions,
            "actionReasons": action_reasons,
        }

    def edit_projection(self, definition_id: str) -> dict[str, object]:
        """Typed edit prefill for one exact published definition."""

        self._identifier(definition_id, "edit")
        active = self._require_active_read("definition edit")
        stored, definition_state = self._resolve_source(active, definition_id, "edit")
        return {
            "definition": self._form_projection(stored),
            "active": self._safe_active(active),
            "definitionState": definition_state,
            # The exact published definition fingerprint this projection
            # observed. It is the definition half of the Run-once admission
            # fence, so a new admission refuses a definition that changed after
            # this page rendered. It is an immutable identity, not secret
            # evidence, and is absent when the domain cannot compute one.
            "definitionFingerprint": self._definition_fingerprint(stored),
            "sideEffects": "none",
        }

    def copy_projection(self, definition_id: str) -> dict[str, object]:
        """One new-ID copy candidate computed from the backend field authority.

        The copy keeps the source's typed field values, receives a fresh stable
        ID and starts disabled so it can never inherit the source's schedule
        authority.  Nothing is persisted here: the operator's single `保存`
        publishes the candidate.
        """

        self._identifier(definition_id, "copy")
        active = self._require_active_read("definition copy")
        stored, definition_state = self._resolve_source(active, definition_id, "copy")
        values = self._form_projection(stored)
        values["id"] = self._allocate_copy_id(definition_id, self._active_ids(active))
        values["name"] = self._copy_name(stored.get("name"), definition_id)
        values["enabled"] = False
        return {
            "definition": values,
            "source": {"id": definition_id, "name": _bounded(stored.get("name"), 120)},
            # The exact source definition identity this candidate was computed
            # from. A review compares this itself, so an unrelated Active
            # publication stays reviewable while any source edit requires a
            # fresh open.
            "sourceFingerprint": self._definition_fingerprint(stored),
            "sourceState": definition_state,
            "active": self._safe_active(active),
            "sideEffects": "none",
            "nextAction": (
                "review the copied definition fields and save to publish it as a new, "
                "disabled Active definition without authority"
            ),
        }

    @staticmethod
    def _copy_name(name: object, source_id: str) -> str:
        suffix = "（副本）"
        bounded = str(name or source_id)
        return f"{bounded[: MAX_DEFINITION_NAME_LENGTH - len(suffix)]}{suffix}"

    def removal_impact(self, definition_id: str) -> dict[str, object]:
        """Bounded evidence that decides whether a removal is safe and complete."""

        self._identifier(definition_id, "removal impact")
        active = self._require_active_read("definition removal impact")
        stored, definition_state = self._resolve_source(active, definition_id, "removal impact")
        evidence = self._objects._references_for(
            ConfigurationObjectKind.SCHEDULE, definition_id, active.document
        )
        return {
            "definition": {
                "id": str(stored.get("id")),
                "name": _bounded(stored.get("name"), MAX_DEFINITION_NAME_LENGTH),
                "enabled": stored.get("enabled", False) is True,
                "resourceLibraryId": _bounded(stored.get("resourceLibraryId"), 128),
                "mode": stored.get("mode"),
            },
            "definitionState": definition_state,
            "references": {
                "total": evidence.total,
                "items": [item.document() for item in evidence.items],
                "truncated": evidence.truncated,
            },
            "authority": {
                "status": self._live_authority_status(definition_id),
            },
            "active": self._safe_active(active),
            "sideEffects": "none",
            "nextAction": (
                "confirm the removal to stop this published definition's future scheduling "
                "while retaining occurrence, run and audit history"
            ),
        }

    def publication_intent(
        self,
        definition_id,
        *,
        actor,
        action,
        candidate,
        expected_revision_id,
        expected_version,
        expected_digest,
        request_id: str | None = None,
    ):
        """Prove an unknown own publication from exact durable command evidence.

        Absence is unknown: an HTTP request may still be in flight. This read
        never invents a rejection or authorizes automatic resubmission.

        When ``request_id`` is supplied, only the command whose recorded
        request identity matches it can settle this read; an identical
        candidate submitted by another tab is that other request's outcome.
        """
        self._identifier(definition_id, "publication reconciliation")
        if action not in {"create", "edit", "enable", "disable"}:
            raise ValueError("unsupported publication reconciliation action")
        if request_id is not None:
            self._request_identifier(request_id, "publication reconciliation")
        observed = self._managed.require(expected_revision_id)
        self._managed.verify_integrity(observed)
        if (
            observed.digest != expected_digest
            or (observed.revision_sequence or observed.version) != expected_version
        ):
            raise ValueError("submitted publication identity is invalid")
        if action in {"enable", "disable"}:
            raw = self._active_definition(observed, definition_id, action)
            submitted = AutomationTaskDefinition.from_document(
                {**raw, "enabled": action == "enable"}
            )
        else:
            submitted = AutomationTaskDefinition.from_document(
                self._normalize_or_reject({**dict(candidate), "id": definition_id}, definition_id)
            )
        trail = self._definition_command_evidence(definition_id)
        for command in trail.commands:
            if (
                command.actor != actor
                or command.action != action
                or command.context.get("publishedFromRevisionId") != expected_revision_id
            ):
                continue
            if request_id is not None and str(command.context.get("requestId") or "") != request_id:
                continue
            if command.context.get("rejected") is True:
                if request_id is None:
                    continue
                failure = command.context.get("failure")
                if not isinstance(failure, dict):
                    continue
                return {
                    "state": "rejected",
                    "publication": None,
                    "rejection": copy.deepcopy(failure),
                    "currentDefinitionState": None,
                    "currentDefinition": None,
                    "currentActive": None,
                    "sideEffects": "none",
                }
            raw = command.context.get("after") or command.context.get("candidate")
            if not isinstance(raw, dict):
                continue
            if (
                AutomationTaskDefinition.from_document(raw).definition_fingerprint
                != submitted.definition_fingerprint
            ):
                continue
            proof = self._candidate_publication(command.revision_id, definition_id)
            if proof.available and proof.revision_id is not None:
                revision = self._managed.require(proof.revision_id)
                return {
                    "state": "published",
                    "publication": {
                        "action": action,
                        "definition": submitted.document(),
                        "removed": None,
                        "active": self._safe_active(revision),
                        "sideEffects": "configuration_only",
                    },
                    # The publication proof is what this command did at its own
                    # revision; it is never a proof of what the definition looks
                    # like now. The current saved state is read separately so a
                    # reconciliation can distinguish "still current" from
                    # "succeeded, later modified" instead of presenting the
                    # published outcome as the present one.
                    **self._current_definition_state_evidence(definition_id, submitted),
                }
        return {"state": "unknown", "publication": None, "sideEffects": "none"}

    def _current_definition_state_evidence(
        self, definition_id: str, submitted: AutomationTaskDefinition
    ) -> dict[str, object]:
        """The definition's current saved state, read from the current Active.

        ``currentDefinitionState`` is ``current`` when the stored definition's
        fingerprint still equals the submitted command's candidate,
        ``modified`` when a later publication changed it, ``absent`` when the
        definition is no longer in the Active configuration, and
        ``unreadable`` when the current Active cannot be read or verified. An
        unreadable current state is reported as such — it is never substituted
        with the publication's own revision, and it never downgrades the
        already-proved publication fact.
        """

        try:
            current = self._require_active_read("publication reconciliation")
            stored = None
            for item in self._objects._automation_definition_objects(current.document):
                if str(item.get("id")) == definition_id:
                    stored = item
                    break
            if stored is None:
                return {
                    "currentDefinitionState": "absent",
                    "currentDefinition": None,
                    "currentActive": self._safe_active(current),
                }
            current_definition = AutomationTaskDefinition.from_document(stored)
            matches = current_definition.definition_fingerprint == submitted.definition_fingerprint
            return {
                "currentDefinitionState": "current" if matches else "modified",
                "currentDefinition": current_definition.document(),
                "currentActive": self._safe_active(current),
            }
        except Exception:
            # Fail closed: the operator is told the current state cannot be
            # confirmed instead of being told it still matches the command.
            return {
                "currentDefinitionState": "unreadable",
                "currentDefinition": None,
                "currentActive": None,
            }

    def record_publication_rejection(
        self,
        *,
        actor: str,
        action: str,
        candidate: Mapping[str, object] | None,
        object_id: str | None,
        expected_revision_id: str,
        request_id: str,
        failure: Mapping[str, object],
    ) -> None:
        """Record one explicit command rejection as this request's own evidence.

        A dropped 409/404/422 reply must not remain indistinguishable from a
        still-running write. The refusal row reuses the existing configuration
        audit ledger and is keyed by the exact request identity, so a later
        read-only reconciliation can prove what this request established
        without replaying it. Recording is best effort: the direct reply remains
        authoritative and an unavailable audit never invents an outcome.
        """

        self._request_identifier(request_id, "publication rejection")
        if action not in {"create", "edit", "copy", "remove"}:
            return
        target_id = object_id
        if target_id is None and isinstance(candidate, Mapping):
            value = candidate.get("id")
            if isinstance(value, str):
                target_id = value
        if not target_id:
            return
        audit_id = str(
            uuid5(
                NAMESPACE_URL,
                f"mediaflow:automation-publication-rejection:{actor}:{request_id}",
            )
        )
        change = {
            "surface": "automation",
            "kind": "schedule",
            "action": action,
            "candidate": copy.deepcopy(dict(candidate)) if candidate is not None else None,
            "routeObjectId": object_id,
            "sourceObjectId": object_id if action == "copy" else None,
            "requestId": request_id,
            "publishedFromRevisionId": expected_revision_id,
            "rejected": True,
            "failure": copy.deepcopy(dict(failure)),
        }
        try:
            self._repository.record_configuration_audit(
                ConfigurationChangeAudit(
                    audit_id,
                    ConfigurationObjectKind.SCHEDULE,
                    target_id,
                    "draft_edit",
                    {},
                    {"objectChange": change},
                    datetime.now(UTC),
                    actor,
                )
            )
        except Exception:
            # The command's direct refusal is still returned. Reconciliation
            # remains unknown rather than claiming a rejection it cannot prove.
            return

    def copy_intent(
        self,
        definition_id: str,
        *,
        actor: str | None = None,
        expected_revision_id: str | None = None,
        expected_version: int | None = None,
        expected_digest: str | None = None,
        candidate_id: str | None = None,
        request_id: str | None = None,
    ) -> dict[str, object]:
        """Reconcile one submitted-but-unconfirmed Copy command from durable truth.

        A Copy whose HTTP response was lost is an unknown publication outcome,
        not a rejection.  This read resolves the exact outcome from durable
        evidence instead of letting the browser allocate another copy.

        The reconciliation is bound to the *submitted intent*: the caller
        supplies the observed Active identity the lost Copy was submitted
        against (when it is known), and only a command whose recorded
        ``publishedFromRevisionId`` matches that fence can be reported as its
        committed result.  Without a fence the read reports the newest observed
        command for this source but never silently names another, later
        submission's copy as this one's outcome.

        The evidence scan is *targeted, not bounded by recent activity*: the
        durable command trail is walked to its end from a real, monotonic ledger
        cursor, so a Copy submitted long before later activity is still located,
        and each observed command's publication is proven from *that exact
        revision's* own durable activation authority rather than from a recent
        global activation window.  Absence from any bounded recent scan is
        therefore never reported as "genuinely unpublished", and a trail or proof
        that cannot be read completely is reported as an unknown outcome that
        keeps the resubmission block in place.  The read creates nothing and
        starts no work.
        """

        self._identifier(definition_id, "copy intent")
        try:
            active = self._managed.active()
            if active is not None:
                self._managed.verify_integrity(active)
        except Exception:
            active = None
        if expected_revision_id is not None:
            # The submitted intent's fence identifies the authority the lost
            # Copy was submitted against; it is intentionally the historical
            # snapshot, not today's Active, so only its shape is validated and
            # it is never compared against the current revision.
            if (
                not isinstance(expected_revision_id, str)
                or not expected_revision_id
                or not isinstance(expected_digest, str)
                or not expected_digest
                or isinstance(expected_version, bool)
                or not isinstance(expected_version, int)
            ):
                raise AutomationDefinitionSaveError(
                    "automation_definition_invalid_request",
                    "the copy-intent reconciliation requires the observed Active revision "
                    "identity (expectedRevisionId, expectedVersion and expectedDigest)",
                    status=400,
                    stage="copy intent",
                    durable_state="active_unchanged",
                    side_effects="none",
                    next_action="reload the Active Automation inventory and reconcile again",
                )
        if active is None:
            published_ids: set[str] | None = None
            source_present: bool | None = None
            active_document = None
        else:
            published_ids = self._active_ids(active)
            source_present = definition_id in published_ids
            active_document = self._safe_active(active)
        if request_id is not None:
            self._request_identifier(request_id, "copy intent")
        trail = self._definition_command_evidence(definition_id)
        evidence: dict[str, object] | None = None
        committed_id: str | None = None
        committed_name: str | None = None
        committed_state: dict[str, object] | None = None
        observed_commands = 0
        unresolved_proof = False
        rejection: dict[str, object] | None = None
        for command in trail.commands:
            change = command.context
            command_action = command.action
            candidate = change.get("after") or change.get("candidate")
            if not isinstance(candidate, dict):
                continue
            observed_candidate_id = str(candidate.get("id") or "")
            if not observed_candidate_id or observed_candidate_id == definition_id:
                continue
            if actor is not None and command.actor != actor:
                continue
            if candidate_id is not None and observed_candidate_id != candidate_id:
                continue
            if request_id is not None:
                if str(change.get("requestId") or "") != request_id:
                    continue
            elif candidate_id is not None:
                # A copy ID alone cannot identify this exact submitted card:
                # two tabs can derive the same candidate ID and one can lose
                # while the other publishes. Legacy requests without a
                # request ID remain readable, but this newer frozen-ID query
                # must not claim another request's publication.
                continue
            observed_commands += 1
            # Bind the evidence to the submitted intent: a command is only
            # this read's outcome when it was submitted against the exact
            # authority the caller observed (or when no fence was
            # supplied).  A later submission's copy is a different intent
            # and is never named as this one's result.
            command_fence = str(change.get("publishedFromRevisionId") or "")
            if expected_revision_id is not None and command_fence != expected_revision_id:
                continue
            if change.get("rejected") is True:
                failure = change.get("failure")
                if isinstance(failure, dict):
                    rejection = copy.deepcopy(failure)
                    break
                continue
            proof = self._candidate_publication(command.revision_id, observed_candidate_id)
            if not proof.available:
                # The command is located but its own revision's publication
                # proof could not be read from durable authority.  That is an
                # unknown outcome, never a proven rejection: the block must
                # hold so no second copy can be allocated for this intent.
                unresolved_proof = True
                if evidence is None:
                    evidence = {
                        "auditId": command.audit_id[:64],
                        "action": command_action,
                        "occurredAt": command.occurred_at,
                        "candidateId": observed_candidate_id,
                        "published": False,
                    }
                if expected_revision_id is not None:
                    break
                continue
            if proof.published:
                try:
                    submitted = AutomationTaskDefinition.from_document(candidate)
                except ValueError:
                    unresolved_proof = True
                    evidence = {
                        "auditId": command.audit_id[:64],
                        "action": command_action,
                        "occurredAt": command.occurred_at,
                        "candidateId": observed_candidate_id,
                        "published": False,
                    }
                    if expected_revision_id is not None:
                        break
                    continue
                committed_id = observed_candidate_id
                committed_name = _bounded(candidate.get("name"), MAX_DEFINITION_NAME_LENGTH)
                committed_state = self._current_definition_state_evidence(
                    observed_candidate_id, submitted
                )
                evidence = {
                    "auditId": command.audit_id[:64],
                    "action": command_action,
                    "occurredAt": command.occurred_at,
                    "candidateId": observed_candidate_id,
                    "published": True,
                    "publishedRevisionId": proof.revision_id,
                }
                if expected_revision_id is None:
                    break
            elif evidence is None:
                # The command is located but its candidate's publication
                # cannot be proven from durable evidence: that is an unknown
                # outcome, never a proven rejection.
                evidence = {
                    "auditId": command.audit_id[:64],
                    "action": command_action,
                    "occurredAt": command.occurred_at,
                    "candidateId": observed_candidate_id,
                    "published": False,
                }
            if expected_revision_id is not None:
                break
        # Completeness is the truthfulness gate the page binds to: only a trail
        # walked to its end whose every relevant proof was readable may be
        # presented as a proven non-publication.
        evidence_complete = trail.complete and not unresolved_proof
        if rejection is not None:
            next_action = (
                "this submitted copy was explicitly rejected by durable command evidence; "
                "review the current copy source before deciding whether to save again"
            )
        elif committed_id is not None:
            next_action = (
                f"the copy of {definition_id!r} committed durably as {committed_id!r}; "
                "reload the current authority instead of submitting another copy"
            )
        elif not evidence_complete:
            next_action = (
                "the submitted copy outcome is unknown: the durable command evidence could "
                "not be read completely, so reconcile the current Active Automation inventory "
                "and do not submit another copy for this intent"
            )
        elif observed_commands > 0 and evidence is not None:
            next_action = (
                "the submitted copy command's publication could not be proven from "
                "durable evidence; reconcile the current Active Automation inventory "
                "and resubmit the copy deliberately"
            )
        elif observed_commands > 0:
            next_action = (
                "no submitted copy command was observed in durable evidence; the "
                "outcome is genuinely unpublished"
            )
        else:
            next_action = (
                "this read did not observe the original command; the request may still be "
                "in flight, so reconcile again and do not resubmit it"
            )
        current_state = (
            str(committed_state["currentDefinitionState"])
            if committed_state is not None
            else ("unreadable" if active is None else "unknown")
        )
        return {
            "definitionId": definition_id,
            "sourcePresent": source_present,
            "committed": committed_id is not None,
            "committedDefinitionId": committed_id,
            "committedName": committed_name,
            "currentDefinitionState": current_state
            if committed_id is not None
            else ("unreadable" if active is None else "unknown"),
            "currentDefinition": (
                committed_state.get("currentDefinition") if committed_state is not None else None
            ),
            "lastObserved": evidence,
            "observedCommands": observed_commands,
            "evidenceComplete": evidence_complete,
            "rejection": rejection,
            "active": active_document,
            "sideEffects": "none",
            "nextAction": next_action,
        }

    def removal_intent(
        self,
        definition_id: str,
        *,
        actor: str,
        expected_revision_id: str | None = None,
        expected_version: int | None = None,
        expected_digest: str | None = None,
        request_id: str | None = None,
    ) -> dict[str, object]:
        """Reconcile one lost Automation removal from exact durable evidence.

        This is a read-only extension of the existing command trail. It never
        retries DELETE, and it binds a claimed removal to the same principal,
        source identity, observed Active revision and submitted request identity
        when one was recorded. The current Active is read separately so a later
        recreation of the same ID is not presented as the result of this command.
        """

        self._identifier(definition_id, "removal intent")
        if expected_revision_id is not None and (
            not isinstance(expected_revision_id, str)
            or not expected_revision_id
            or not isinstance(expected_digest, str)
            or not expected_digest
            or isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
        ):
            raise AutomationDefinitionSaveError(
                "automation_definition_invalid_request",
                "the removal-intent reconciliation requires the observed Active "
                "revision identity (expectedRevisionId, expectedVersion and "
                "expectedDigest)",
                status=400,
                stage="removal intent",
                durable_state="active_unchanged",
                side_effects="none",
                next_action="reload the Active Automation inventory and reconcile again",
            )
        if request_id is not None:
            self._request_identifier(request_id, "removal intent")

        current_active = None
        try:
            current_active = self._managed.active()
            if current_active is not None:
                self._managed.verify_integrity(current_active)
        except Exception:
            current_active = None

        if current_active is None:
            current_state = "unreadable"
            source_present = None
            active = None
        else:
            present_ids = self._active_ids(current_active)
            source_present = definition_id in present_ids
            current_state = "present" if source_present else "absent"
            active = self._safe_active(current_active)

        trail = self._definition_command_evidence(definition_id)
        evidence: dict[str, object] | None = None
        committed = False
        observed_commands = 0
        unresolved_proof = False
        rejection: dict[str, object] | None = None
        for command in trail.commands:
            change = command.context
            if command.action != "remove" or command.actor != actor:
                continue
            if str(change.get("routeObjectId") or "") != definition_id:
                continue
            command_fence = str(change.get("publishedFromRevisionId") or "")
            if expected_revision_id is not None and command_fence != expected_revision_id:
                continue
            command_request_id = str(change.get("requestId") or "") or None
            if request_id is not None:
                # Only the exact command this browser submitted may be named as
                # this intent's outcome, even when another removal with the same
                # principal, object and Active fence committed first.
                if command_request_id != request_id:
                    continue
            elif command_request_id is not None:
                # A legacy pending intent without a request identity never
                # claims an identified submission from another tab.
                continue
            observed_commands += 1
            if change.get("rejected") is True:
                failure = change.get("failure")
                if isinstance(failure, dict):
                    # This exact request's own explicit refusal is durable
                    # evidence; a dropped refusal reply is therefore not an
                    # unknown outcome.
                    rejection = copy.deepcopy(failure)
                    evidence = {
                        "auditId": command.audit_id[:64],
                        "action": command.action,
                        "occurredAt": command.occurred_at,
                        "baseRevisionId": command_fence,
                        "requestId": command_request_id,
                        "published": False,
                    }
                break
            proof = self._candidate_publication(
                command.revision_id, definition_id, expect_absent=True
            )
            if not proof.available:
                unresolved_proof = True
                if evidence is None:
                    evidence = {
                        "auditId": command.audit_id[:64],
                        "action": command.action,
                        "occurredAt": command.occurred_at,
                        "baseRevisionId": command_fence,
                        "requestId": command_request_id,
                        "published": False,
                    }
                continue
            if proof.published:
                committed = True
                evidence = {
                    "auditId": command.audit_id[:64],
                    "action": command.action,
                    "occurredAt": command.occurred_at,
                    "baseRevisionId": command_fence,
                    "requestId": command_request_id,
                    "published": True,
                    "publishedRevisionId": proof.revision_id,
                }
                break
            if evidence is None:
                evidence = {
                    "auditId": command.audit_id[:64],
                    "action": command.action,
                    "occurredAt": command.occurred_at,
                    "baseRevisionId": command_fence,
                    "requestId": command_request_id,
                    "published": False,
                }

        evidence_complete = trail.complete and not unresolved_proof
        if rejection is not None:
            next_action = (
                "this submitted removal was explicitly rejected by durable command "
                "evidence; review the current Automation inventory and decide deliberately "
                "whether to remove it again"
            )
        elif committed:
            next_action = (
                "this removal is proved by durable activation evidence; reload the "
                "current Automation inventory instead of submitting DELETE again"
            )
        elif not evidence_complete:
            next_action = (
                "the removal outcome is unknown because command evidence could not be "
                "read completely; reconcile again and do not repeat DELETE"
            )
        elif observed_commands > 0:
            next_action = (
                "the observed removal command was not published; review the current "
                "definition and decide deliberately whether to remove it again"
            )
        else:
            next_action = (
                "this read did not observe the original removal; the request may still be "
                "in flight, so reconcile again and do not submit DELETE again"
            )
        return {
            "definitionId": definition_id,
            "sourcePresent": source_present,
            "committed": committed,
            "observedCommands": observed_commands,
            "evidenceComplete": evidence_complete,
            "lastObserved": evidence,
            "rejection": rejection,
            "currentDefinitionState": current_state,
            "active": active,
            "sideEffects": "none",
            "nextAction": next_action,
        }

    def _definition_command_evidence(self, definition_id: str) -> _DefinitionCommandEvidence:
        """The definition's durable create/copy command audits, newest first.

        The walk is targeted at the durable command trail rather than a global
        recent window, so a committed intent submitted long before later
        activity is still located.  Paging uses the ledger's own monotonic
        ``sequence`` as a real cursor: the first page starts just above the
        newest persisted sequence and each following page anchors strictly
        below the previous page's lowest sequence, so pages can neither repeat
        nor skip a row.  The walk stops when a page comes back short, which is
        the only condition that proves the trail was read to its end.

        ``complete`` reports that proof honestly.  A repository double that
        offers only the bounded recent reader still reconciles the commands it
        can see, but its read is never presented as a complete trail — an
        incomplete read must not be mistaken for "no command was ever
        submitted".
        """

        commands: list[_DefinitionCommandAudit] = []

        def accept(audit: object) -> None:
            change = audit.after.get("objectChange")
            if not isinstance(change, dict):
                return
            if str(change.get("kind")) != "schedule":
                return
            # The persisted audit action is the managed lifecycle action
            # (``draft_edit``); the command identity lives in the
            # objectChange context.
            command_action = str(change.get("action"))
            if command_action not in {
                "copy",
                "create",
                "edit",
                "enable",
                "disable",
                "remove",
            }:
                return
            # Copy commands carry their source explicitly; create commands
            # have no source identity at all, so they only reconcile for a
            # read naming the candidate itself.  A source-less create is
            # matched by its own published candidate identity, not by
            # comparing an absent source against the definition ID.
            source_id = change.get("sourceObjectId") or change.get("routeObjectId")
            candidate = change.get("after") or change.get("candidate")
            if source_id is None:
                if command_action != "create":
                    return
                if not (
                    isinstance(candidate, dict) and str(candidate.get("id") or "") == definition_id
                ):
                    return
            elif str(source_id) != definition_id:
                return
            commands.append(
                _DefinitionCommandAudit(
                    audit_id=str(audit.audit_id),
                    revision_id=str(audit.object_id),
                    action=command_action,
                    occurred_at=audit.occurred_at.isoformat(),
                    context=change,
                    actor=audit.actor,
                )
            )

        repository = self._managed.repository
        targeted = getattr(repository, "list_command_audits_before", None)
        latest = getattr(repository, "latest_command_audit_sequence", None)
        recent = getattr(repository, "list_recent_command_audits", None)
        page_size = COMMAND_TRAIL_PAGE_SIZE
        complete = False
        if callable(targeted) and callable(latest):
            try:
                marker = int(latest()) + 1
                while True:
                    page = targeted(
                        ("activate", "draft_edit"), before_sequence=marker, limit=page_size
                    )
                    for audit in page:
                        accept(audit)
                    if len(page) < page_size:
                        # A short page is the end of the trail: the walk is
                        # complete and absence from it is real evidence.
                        complete = True
                        break
                    sequences = [
                        int(audit.sequence)
                        for audit in page
                        if getattr(audit, "sequence", None) is not None
                    ]
                    if not sequences:
                        # A full page with no usable cursor cannot be paged
                        # safely; report the read as incomplete rather than
                        # risk skipping evidence.
                        break
                    next_marker = min(sequences)
                    if next_marker >= marker:
                        break
                    marker = next_marker
            except Exception:
                commands = []
                complete = False
        elif callable(recent):
            try:
                audits = recent(("activate", "draft_edit"), limit=200)
            except Exception:
                audits = ()
            for audit in audits:
                accept(audit)
        seen: set[str] = set()
        deduplicated: list[_DefinitionCommandAudit] = []
        for command in commands:
            if command.audit_id in seen:
                continue
            seen.add(command.audit_id)
            deduplicated.append(command)
        return _DefinitionCommandEvidence(tuple(deduplicated), complete)

    def _candidate_publication(
        self,
        command_revision_id: str,
        candidate_id: str,
        *,
        expect_absent: bool = False,
    ) -> _PublicationProof:
        """Whether one command's own revision provably published its candidate.

        The command's Draft edit audit row carries the revision it was edited
        into (``object_id``).  Publication is proven from *that exact
        revision's* durable activation authority — its own ``activate`` audit
        read through the per-revision reader — instead of from a bounded window
        of recent global activations, so a revision published long ago is
        proven just as reliably as a fresh one and no activation window can
        limit the answer.

        The activated document must also still contain the candidate.  The
        Active pointer may have moved on since; the historical revision still
        proves the publication.  ``available`` is ``False`` when the durable
        proof could not be read at all, which the caller reports as an unknown
        outcome rather than a proven non-publication.
        """

        try:
            revision = self._repository.get_revision(command_revision_id)
        except Exception:
            return _PublicationProof(None, False)
        if revision is None:
            # The command names a revision that durable authority no longer
            # holds: the proof is unavailable, not disproven.
            return _PublicationProof(None, False)
        try:
            values = self._objects._automation_definition_objects(revision.document)
        except (ValueError, KeyError):
            return _PublicationProof(None, False)
        candidate_present = any(str(item.get("id")) == candidate_id for item in values)
        if candidate_present == expect_absent:
            # The revision is readable and provably does not contain this
            # candidate, so this command did not publish it. That is a real
            # negative answer, not unavailable evidence.
            return _PublicationProof(None, True)
        reader = getattr(self._repository, "list_revision_audits", None)
        if not callable(reader):
            return _PublicationProof(None, False)
        try:
            audits = reader(command_revision_id, limit=500)
        except Exception:
            return _PublicationProof(None, False)
        if len(audits) >= 500:
            # The per-revision trail may be truncated, so the absence of an
            # activation audit cannot be proven: fail closed to unknown.
            return _PublicationProof(None, False)
        for audit in audits:
            if audit.action != "activate":
                continue
            if str(audit.object_id) != str(revision.revision_id):
                continue
            return _PublicationProof(str(revision.revision_id), True)
        return _PublicationProof(None, True)

    def schedule_preview(
        self,
        candidate: Mapping[str, object],
        *,
        object_id: str | None = None,
        now: datetime | None = None,
    ) -> dict[str, object]:
        """Zero-mutation upcoming-run calculation through the Scheduler's own rules.

        The candidate is normalized and reference-checked against the exact
        current Active document, but no Draft, due state, occurrence, Job or Task
        is created: the operator can preview upcoming times and invalid/DST
        behavior before committing to a Save.
        """

        active = self._require_active_read("schedule preview")
        composed = self._compose(candidate, active, object_id)
        normalized = self._normalize_or_reject(composed, object_id)
        self._validate_reference(normalized, active.document, object_id)
        definition = AutomationTaskDefinition.from_document(normalized)
        reference = now or datetime.now(UTC)
        upcoming, notes = self._upcoming_runs(definition, reference)
        return {
            "scheduleType": definition.schedule_type,
            "timezone": definition.timezone,
            "intervalSeconds": definition.interval_seconds,
            "cron": definition.cron,
            "upcoming": upcoming,
            "notes": notes,
            "enabled": definition.enabled,
            "zeroMutation": True,
            "sideEffects": "none",
            "nextAction": "review the upcoming times, then save the definition to publish it",
        }

    def historical_definition(
        self, definition_id: str, *, occurrence: object = None
    ) -> dict[str, object] | None:
        """The published revision a retained occurrence pins, or its newest evidence.

        A removed definition's retained history resolves from durable evidence,
        never from an open Draft: an unpublished Draft candidate is exactly the
        thing that was never published, so its name/scope/mode must not be
        substituted for what the removed run actually used.

        With an ``occurrence`` (the durable emitted row), the exact non-Active
        revision the occurrence pins is read by identity — no revision window
        is involved, so the publication that actually emitted the run resolves
        after any number of later ordinary publications. Without a usable pin,
        the durable activation ledger is walked newest-first with its own
        monotonic sequence cursor until a short page proves the walk ended, and
        the newest activated revision that still contains the definition is
        used. A definition with no activation evidence at all has no retained
        history here.

        An incomplete read — a failing repository read, a possibly truncated
        page, or an activation naming a revision that is no longer readable —
        is never presented as "this definition has no history". It raises
        :class:`RuntimeSnapshotUnavailable`, so the caller answers with the
        actionable configuration-unavailable state instead of a false 404 that
        would also let an unpublished Draft candidate be substituted.
        """

        history = self._published_definition_revision(definition_id, **_occurrence_pin(occurrence))
        if not history.available:
            raise RuntimeSnapshotUnavailable(
                f"the retained published history of Automation Task Definition "
                f"{definition_id!r} could not be read from durable evidence",
                reason="historical_evidence_unavailable",
            )
        revision = history.revision
        if revision is None:
            return None
        item = history.item
        if item is None:
            # The resolver only returns a revision together with the definition
            # read from that same verified evidence.
            return None
        return {
            "definition": copy.deepcopy(item),
            "revision": self._safe_active(revision),
            "revisionStatus": revision.status.value,
        }

    def _published_definition_revision(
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
            if pinned_fingerprint is not None and self._definition_fingerprint(read.item) != (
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
                    if fingerprint_pin_present and self._definition_fingerprint(item) != (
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
                    if self._definition_fingerprint(item) == pinned_fingerprint:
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
            values = self._objects._automation_definition_objects(revision.document)
        except (ValueError, KeyError, TypeError):
            return _DefinitionRead(False, None)
        return _DefinitionRead(
            True,
            next((entry for entry in values if str(entry.get("id")) == definition_id), None),
        )

    @staticmethod
    def _definition_fingerprint(item: dict[str, object]) -> str | None:
        """The exact definition identity fingerprint, when the domain can compute it."""

        try:
            return AutomationTaskDefinition.from_document(item).definition_fingerprint
        except (TypeError, ValueError, KeyError):
            return None

    # ------------------------------------------------------------------
    # Commands (one explicit intent publishes one exact Active successor)
    # ------------------------------------------------------------------

    def save_object(
        self,
        candidate: Mapping[str, object],
        *,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        object_id: str | None = None,
        enabled: bool | None = None,
        request_id: str | None = None,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Validate and atomically activate one focused create/edit successor.

        ``object_id`` carries the route's explicit intent: a create has none and
        its candidate ID must be new, while an edit is the already-opened
        definition whose ID stays immutable.  Inferring that from the body would
        let one filled-in form silently change a definition's identity or
        overwrite an unrelated Active row.

        ``enabled`` is the create command's explicit optional enablement choice
        (V2-AUTO-013).  Omitting it publishes a disabled definition; ``True``
        publishes the new definition enabled in the same atomic activation,
        reusing the exact enabled-publication intent chain (scoped principal,
        ``GRANT_UNATTENDED_EXECUTION`` at the activation boundary, audit).  It
        is a strict boolean; an invalid type is rejected before anything is
        composed.  A candidate that claims ``enabled: true`` on its own is never
        sufficient: without the explicit command choice the create is refused,
        so a forged or legacy body cannot enable a publication.
        """

        if enabled is not None and not isinstance(enabled, bool):
            raise self._invalid(
                "Automation Task Definition create enabled must be boolean",
                object_id,
                "compose",
            )
        if request_id is not None:
            self._request_identifier(request_id, "save")
        if not isinstance(candidate, Mapping):
            raise self._invalid(
                "the Automation Task Definition candidate must be an object", object_id, "compose"
            )
        if object_id is not None:
            self._identifier(object_id, "save")
            submitted_id = candidate.get("id")
            if submitted_id is not None and submitted_id != object_id:
                raise AutomationDefinitionSaveError(
                    "automation_definition_id_immutable",
                    "the Automation Task Definition ID is immutable; an edit may only address "
                    "the definition it opened",
                    status=400,
                    definition_id=object_id,
                    stage="compose",
                    durable_state="active_unchanged",
                    side_effects="none",
                    next_action="keep the definition ID and correct the editable fields instead",
                )

        active = self._capture_active("save")
        self._assert_current_authority(
            active, expected_revision_id, expected_version, expected_digest
        )
        published = self._active_ids(active)
        editing_published = object_id is not None and object_id in published
        if object_id is None:
            new_id = candidate.get("id")
            if not isinstance(new_id, str):
                raise self._invalid(
                    "a new Automation Task Definition requires an id", None, "compose"
                )
            self._identifier(new_id, "save")
            if new_id in published:
                raise AutomationDefinitionSaveError(
                    "automation_definition_duplicate",
                    f"Automation Task Definition {new_id!r} already exists in the current "
                    "Active configuration",
                    status=409,
                    definition_id=new_id,
                    stage="compose",
                    durable_state="active_unchanged",
                    side_effects="none",
                    next_action="choose a different ID, or edit the existing definition",
                )
        elif not editing_published:
            # A Draft-only candidate is corrected and published by the same one
            # Save.  The old Draft is left exactly as it was: its unrelated edits
            # neither ride along nor disappear.
            self._resolve_source(active, object_id, "save")

        composed = self._compose(candidate, active, object_id)
        normalized = self._normalize_or_reject(composed, object_id)
        if not editing_published:
            # A create publishes enabled only through the same command's
            # explicit enablement choice; the candidate alone can never enable.
            if normalized.get("enabled") is True and enabled is not True:
                raise AutomationDefinitionSaveError(
                    "automation_definition_enable_requires_command",
                    "a new Automation Task Definition is published enabled only through "
                    "the same create command's explicit enablement choice; an enabled "
                    "candidate alone cannot enable",
                    status=409,
                    definition_id=str(normalized.get("id")),
                    stage="compose",
                    durable_state="active_unchanged",
                    side_effects="none",
                    next_action=(
                        "submit the create command again with its explicit enablement "
                        "choice, or save the definition as disabled and enable it "
                        "deliberately after publication"
                    ),
                )
            normalized["enabled"] = enabled is True
        self._validate_reference(normalized, active.document, object_id)

        return self._publish(
            active,
            normalized,
            object_id=object_id if editing_published else None,
            actor=actor,
            audit_action="edit" if editing_published else "create",
            request_id=request_id,
            before_publish=before_publish,
        )

    def set_enabled(
        self,
        definition_id: str,
        *,
        enabled: bool,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Publish one explicit enabled-state successor for an exact Active definition.

        Enabling only makes the definition eligible for future Scheduler
        evaluation: it starts no scan, Job, Task or occurrence, and it neither
        cancels admitted work nor stops an in-flight run.
        """

        if not isinstance(enabled, bool):
            raise self._invalid(
                "Automation Task Definition enabled must be boolean", definition_id, "compose"
            )
        self._identifier(definition_id, "state change")
        active = self._capture_active("state change")
        self._assert_current_authority(
            active, expected_revision_id, expected_version, expected_digest
        )
        stored = self._active_definition(active, definition_id, "state change")
        value = self._form_projection(stored)
        value["enabled"] = enabled
        normalized = self._normalize_or_reject(value, definition_id)
        self._validate_reference(normalized, active.document, definition_id)
        return self._publish(
            active,
            normalized,
            object_id=definition_id,
            actor=actor,
            audit_action="enable" if enabled else "disable",
            before_publish=before_publish,
        )

    def copy_object(
        self,
        definition_id: str,
        *,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        candidate: Mapping[str, object] | None = None,
        request_id: str | None = None,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
    ) -> ManagedConfigurationRevision:
        """Publish one new, disabled copy with a fresh identity and no authority."""

        self._identifier(definition_id, "copy")
        if request_id is not None:
            self._request_identifier(request_id, "copy")
        active = self._capture_active("copy")
        self._assert_current_authority(
            active, expected_revision_id, expected_version, expected_digest
        )
        stored, _state = self._resolve_source(active, definition_id, "copy")
        if candidate is None:
            values = self._form_projection(stored)
            values["id"] = self._allocate_copy_id(definition_id, self._active_ids(active))
            values["name"] = self._copy_name(stored.get("name"), definition_id)
            values["enabled"] = False
        else:
            if not isinstance(candidate, Mapping):
                raise self._invalid(
                    "the Automation Task Definition copy candidate must be an object",
                    definition_id,
                    "compose",
                )
            if candidate.get("enabled") is True:
                raise self._invalid(
                    "a copied Automation Task Definition must remain disabled",
                    definition_id,
                    "compose",
                )
            candidate_id = candidate.get("id")
            if not isinstance(candidate_id, str):
                raise self._invalid(
                    "a copied Automation Task Definition requires a new id",
                    definition_id,
                    "compose",
                )
            self._identifier(candidate_id, "copy")
            if candidate_id == definition_id or candidate_id in self._active_ids(active):
                raise AutomationDefinitionSaveError(
                    "automation_definition_duplicate",
                    "a copy requires a new identity that is not already published",
                    status=409,
                    definition_id=candidate_id,
                    stage="compose",
                    durable_state="active_unchanged",
                    side_effects="none",
                    next_action="review the generated copy ID and save again",
                )
            values = self._compose(candidate, active, None)
            values["enabled"] = False
        normalized = self._normalize_or_reject(values, None)
        self._validate_reference(normalized, active.document, None)
        return self._publish(
            active,
            normalized,
            object_id=None,
            actor=actor,
            audit_action="copy",
            source_id=definition_id,
            request_id=request_id,
            before_publish=before_publish,
        )

    def remove_object(
        self,
        definition_id: str,
        *,
        actor: str,
        expected_revision_id: str,
        expected_version: int,
        expected_digest: str,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None = None,
        reason: str | None = None,
        request_id: str | None = None,
    ) -> ManagedConfigurationRevision:
        """Remove one published definition and stop its future scheduling.

        Ordering is deliberate and fault-tolerant at the exact production
        persistence boundary, where configuration and runtime state live
        in the *same* SQLite file and any foreign writer can hold the write
        lock:

        1. the removal successor is persisted and validated *before* any
           authority is touched, so a persistence/validation failure is a pure
           configuration failure whose prior Active and live authority are
           untouched;
        2. the successor is then atomically activated.  A known rejected or
           known failed activation is a known failed removal: the Active
           pointer swap is one SQLite transaction that did not commit, so the
           definition and its live authority are preserved by construction and
           the bounded error reports the live authority read after the fact;
        3. a proven successful publication is itself the durable live stop:
           the published Enabled definition gates future scheduling, so no
           later command can leave the definition Active while scheduling
           continues.

        Occurrences, Jobs/Tasks/Results, audits and admitted pins are never
        erased.  A genuinely ambiguous activation commit — where the
        repository raised but the durable pointer state cannot be read back as
        either the prior Active or the attempted successor — is reported as
        unknown with the live authority truth attached; the operator
        reconciles deliberately, nothing replays automatically.
        """

        self._identifier(definition_id, "removal")
        if request_id is not None:
            self._request_identifier(request_id, "removal")
        active = self._capture_active("removal")
        self._assert_current_authority(
            active, expected_revision_id, expected_version, expected_digest
        )
        stored = self._active_definition(active, definition_id, "removal")

        draft = self._successor(active)
        try:
            edited = self._objects.mutate(
                draft.revision_id,
                ConfigurationObjectKind.SCHEDULE,
                object_id=definition_id,
                value=None,
                expected_version=draft.version,
                actor=actor,
                delete=True,
                allow_automation_definition_delete=True,
                audit_action="remove",
                audit_metadata={
                    "surface": "automation",
                    "removed": {
                        "id": stored.get("id"),
                        "name": stored.get("name"),
                        "resourceLibraryId": stored.get("resourceLibraryId"),
                        "sourceScope": stored.get("sourceScope"),
                        "mode": stored.get("mode"),
                    },
                    "routeObjectId": definition_id,
                    "requestId": request_id,
                    "publishedFromRevisionId": active.revision_id,
                },
            )
        except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
            raise
        except Exception as error:
            # This failure happened inside the shared managed-authority Draft
            # edit — before any activation and before any authority is touched.
            # The Active definition and its live unattended authority are
            # exactly as they were, so the bounded recovery document reports
            # that durable truth instead of leaving an admitted Job's authority
            # silently revoked.
            raise AutomationDefinitionSaveError(
                "automation_definition_persistence_failed",
                "the removal successor could not be persisted; the Active definition and its "
                "live unattended authority are unchanged",
                status=503,
                definition_id=definition_id,
                stage="persist",
                revision_id=draft.revision_id,
                durable_state="active_preserved",
                side_effects="none",
                retry_safe=True,
                authority_state=self._live_authority_status(definition_id),
                next_action=(
                    "resolve the configuration persistence failure (for example a write "
                    "lock held by another writer), then confirm the removal again"
                ),
            ) from error

        validated = self._validate(edited, definition_id)
        self._assert_focused_change(active.document, validated.document, definition_id)

        try:
            published = self._managed.activate(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
            )
        except ConfigurationVersionConflict:
            # A known rejected activation: the concurrent writer won and the
            # Active is exactly what the winner left, live authority untouched.
            raise
        except ConfigurationActivationConflict as error:
            # A known rejected activation: the Active pointer never moved, so
            # the definition and its live authority are preserved by
            # construction.
            live_authority = self._authority_state_now(definition_id)
            raise AutomationDefinitionSaveError(
                "automation_definition_removal_not_published",
                "the removal successor could not be published; the Active definition is "
                "preserved with its previous live authority untouched",
                status=409,
                definition_id=definition_id,
                stage="activate",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                side_effects="configuration_only",
                retry_safe=True,
                authority_state=live_authority,
                next_action=(
                    "refresh the current Active configuration; the definition is still "
                    f"published and its current Enabled state is {live_authority}. "
                    "Review current Enabled and permission state before another command"
                ),
            ) from error
        except Exception as error:
            # A persistence/concurrency failure inside the activation boundary
            # (a foreign writer's write lock, a failed commit, a storage fault)
            # is a known failure of this removal, not a rejection to reason
            # about.  No authority was touched on this path: the failed
            # activation transaction leaves the prior Active in place, so the
            # definition's live authority survives exactly as it was.  The
            # durable pointer state is read back and reported truthfully;
            # `commit_state_unknown` is reserved for the genuinely ambiguous
            # case where the pointer already matches the attempted successor.
            live_authority = self._authority_state_now(definition_id)
            active_after = self._safe_active_summary()
            unconflicted = (
                active_after is not None and active_after.get("revisionId") != validated.revision_id
            )
            raise AutomationDefinitionSaveError(
                "automation_definition_removal_not_published",
                (
                    "the removal successor could not be published; the Active definition is "
                    "preserved with its previous live authority untouched"
                    if unconflicted
                    else "the removal publication state is uncertain; the Active configuration "
                    "read back matches the attempted successor, so verify the durable "
                    "inventory before acting again"
                ),
                status=503,
                definition_id=definition_id,
                stage="activate",
                revision_id=validated.revision_id,
                durable_state=("active_preserved" if unconflicted else "commit_state_unknown"),
                side_effects="configuration_only",
                retry_safe=unconflicted,
                authority_state=live_authority,
                next_action=(
                    (
                        "resolve the configuration persistence failure, then confirm the "
                        "removal again; the definition is still published and its current "
                        f"Enabled state is {live_authority}"
                    )
                    if unconflicted
                    else (
                        "read the Active Automation inventory and current Enabled "
                        "state; reconcile the uncertain publication deliberately before any "
                        "further removal command"
                    )
                ),
            ) from error

        # Removal is the durable live stop: the published successor gates all
        # future scheduling, and retained history stays untouched.
        return published

    def _safe_active_summary(self) -> dict[str, object] | None:
        try:
            current = self._managed.active()
        except Exception:
            return None
        return self._safe_active(current) if current is not None else None

    def _authority_state_now(self, definition_id: str) -> str:
        """The definition's live unattended-authority state read at this moment."""

        return self._live_authority_status(definition_id)

    # ------------------------------------------------------------------
    # Shared publication core
    # ------------------------------------------------------------------

    def _publish(
        self,
        active: ManagedConfigurationRevision,
        normalized: Mapping[str, object],
        *,
        object_id: str | None,
        actor: str,
        audit_action: str,
        source_id: str | None = None,
        request_id: str | None = None,
        before_publish: Callable[[ManagedConfigurationRevision], object] | None,
    ) -> ManagedConfigurationRevision:
        definition_id = str(normalized.get("id"))
        if object_id is None and len(self._active_ids(active)) >= AUTOMATION_DEFINITION_CAP:
            raise AutomationDefinitionSaveError(
                "automation_definition_capacity",
                "the Automation definition limit has been reached",
                status=409,
                definition_id=definition_id,
                stage="compose",
                durable_state="active_unchanged",
                side_effects="none",
                next_action="remove an unused Automation definition before adding another",
            )
        draft = self._successor(active)
        try:
            edited = self._objects.mutate(
                draft.revision_id,
                ConfigurationObjectKind.SCHEDULE,
                object_id=object_id,
                value=normalized,
                expected_version=draft.version,
                actor=actor,
                audit_action=audit_action,
                audit_metadata={
                    "surface": "automation",
                    "candidate": copy.deepcopy(dict(normalized)),
                    # The audit context is the reconciliation evidence a lost
                    # response needs: the command's route intent, the exact
                    # candidate it submitted, the source it derived from (for
                    # copy commands the route target), and the Active identity
                    # it was published from.
                    "routeObjectId": object_id,
                    "sourceObjectId": (
                        str(source_id) if audit_action == "copy" and source_id else None
                    ),
                    "requestId": request_id,
                    "publishedFromRevisionId": active.revision_id,
                },
            )
        except (ConfigurationVersionConflict, ConfigurationActivationConflict, ValueError):
            raise
        except Exception as error:
            raise self._persistence_failed(definition_id, draft.revision_id) from error

        validated = self._validate(edited, definition_id)
        self._assert_focused_change(active.document, validated.document, definition_id)

        try:
            return self._managed.activate(
                validated.revision_id,
                expected_version=validated.version,
                actor=actor,
                before_publish=before_publish,
                automation_intent_ids=(definition_id,) if normalized.get("enabled") is True else (),
            )
        except (ConfigurationVersionConflict, ConfigurationActivationConflict):
            raise
        except AutomationDefinitionSaveError:
            raise
        except Exception as error:
            raise AutomationDefinitionSaveError(
                "automation_definition_activation_failed",
                "the successor could not be published; the previous Active remains in use",
                status=503,
                definition_id=definition_id,
                stage="activate",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                side_effects="configuration_only",
                next_action="check configuration persistence health, then retry",
            ) from error

    def _successor(self, active: ManagedConfigurationRevision) -> ManagedConfigurationRevision:
        try:
            return self._managed.stage_successor_draft(
                actor="automation",
                expected_active_revision_id=active.revision_id,
                expected_active_version=active.revision_sequence or active.version,
                expected_active_digest=active.digest,
                verified_active=active,
            )
        except (ConfigurationVersionConflict, RuntimeSnapshotUnavailable):
            raise
        except Exception as error:
            raise AutomationDefinitionSaveError(
                "automation_definition_persistence_failed",
                "the successor configuration could not be created; the previous Active remains "
                "in use",
                status=503,
                stage="persist",
                durable_state="active_preserved",
                next_action="check configuration persistence health, then retry",
            ) from error

    def _validate(
        self, edited: ManagedConfigurationRevision, definition_id: str
    ) -> ManagedConfigurationRevision:
        try:
            validated = self._managed.validate(edited.revision_id, actor="automation")
        except (ConfigurationVersionConflict, ConfigurationActivationConflict):
            raise
        except Exception as error:
            raise AutomationDefinitionSaveError(
                "automation_definition_persistence_failed",
                "the successor configuration could not be validated; the previous Active "
                "remains in use",
                status=503,
                definition_id=definition_id,
                stage="validate",
                revision_id=edited.revision_id,
                durable_state="active_preserved",
                next_action="check configuration persistence health, then retry",
            ) from error
        if validated.status is not ManagedConfigurationStatus.VALIDATED:
            errors = list(validated.validation_errors)
            first = self._objects._bounded_utf8(str(errors[0]), 240) if errors else None
            raise AutomationDefinitionSaveError(
                "automation_definition_validation_failed",
                "the successor configuration failed complete whole-document validation; the "
                "previous Active remains in use",
                status=422,
                definition_id=definition_id,
                stage="validate",
                revision_id=validated.revision_id,
                durable_state="active_preserved",
                next_action=(
                    f"correct the reported configuration error ({first}), then save again"
                    if first
                    else "correct the blocking configuration, then save again"
                ),
            )
        return validated

    def _assert_focused_change(
        self,
        active_document: object,
        successor_document: object,
        definition_id: str,
    ) -> None:
        """Fail closed unless the successor changes only the selected definition.

        Composition already builds the successor from the exact observed Active,
        so this is a defensive proof: every other top-level section and every
        sibling definition must be byte-identical, otherwise publication is
        refused instead of silently carrying an unrelated change.
        """

        active = active_document if isinstance(active_document, dict) else {}
        successor = successor_document if isinstance(successor_document, dict) else {}
        changed = {
            key for key in set(active) | set(successor) if active.get(key) != successor.get(key)
        }
        if changed - {AUTOMATION_DEFINITION_SECTION}:
            raise AutomationDefinitionSaveError(
                "automation_definition_out_of_scope",
                "the successor changes configuration outside the Automation Task Definition "
                "boundary; nothing was published",
                status=409,
                definition_id=definition_id,
                stage="compose",
                durable_state="active_preserved",
                side_effects="none",
                next_action=(
                    "save one definition per command; unrelated configuration changes keep "
                    "their own managed publication journey"
                ),
            )
        active_map = self._definition_map(active)
        successor_map = self._definition_map(successor)
        if active_map is None or successor_map is None:
            raise AutomationDefinitionSaveError(
                "automation_definition_out_of_scope",
                "the Automation Task Definition section is malformed; the publication boundary "
                "cannot be verified",
                status=409,
                definition_id=definition_id,
                stage="compose",
                durable_state="active_preserved",
                side_effects="none",
                next_action="restore a valid Automation Task Definition section, then save again",
            )
        unexpected = sorted(
            candidate_id
            for candidate_id in set(active_map) | set(successor_map)
            if candidate_id != definition_id
            and active_map.get(candidate_id) != successor_map.get(candidate_id)
        )
        if unexpected:
            raise AutomationDefinitionSaveError(
                "automation_definition_sibling_scope",
                "the successor changes other Automation Task Definitions beyond the selected "
                "definition; nothing was published",
                status=409,
                definition_id=definition_id,
                stage="compose",
                durable_state="active_preserved",
                side_effects="none",
                next_action="publish one definition per command",
            )

    # ------------------------------------------------------------------
    # Composition and validation helpers
    # ------------------------------------------------------------------

    def _compose(
        self,
        candidate: Mapping[str, object],
        active: ManagedConfigurationRevision,
        object_id: str | None,
    ) -> dict[str, object]:
        """Merge one typed candidate over the exact stored definition.

        Only the fields the typed form owns are replaced: every other stored
        field survives, so a focused Save never silently drops state the form
        does not render.
        """

        unknown = set(candidate).difference(AUTOMATION_DEFINITION_FORM_FIELDS)
        if unknown:
            raise self._invalid(
                "Automation Task Definition candidate contains unsupported field "
                f"{sorted(unknown)[0]!r}",
                object_id,
                "compose",
            )
        stored: Mapping[str, object] | None = None
        if object_id is not None:
            stored = self._stored_definition(active, object_id)
        merged: dict[str, object] = copy.deepcopy(dict(stored)) if stored is not None else {}
        for field in AUTOMATION_DEFINITION_FORM_FIELDS:
            if field in candidate:
                merged[field] = copy.deepcopy(candidate[field])
        if object_id is not None:
            merged["id"] = object_id
        self._compose_schedule(merged, candidate)
        return merged

    @staticmethod
    def _compose_schedule(merged: dict[str, object], candidate: Mapping[str, object]) -> None:
        """Keep exactly one canonical schedule form in the composed definition.

        The typed form always submits its schedule selection, so switching
        between interval and Cron clears the other form instead of leaving a
        contradictory pair that the domain would reject with a confusing error.
        An edit that submits neither form keeps the stored schedule.
        """

        cron = candidate.get("cron") if "cron" in candidate else None
        interval = candidate.get("intervalSeconds") if "intervalSeconds" in candidate else None
        if "cron" in candidate and isinstance(cron, str) and cron.strip():
            merged.pop("intervalSeconds", None)
            return
        if "intervalSeconds" in candidate and interval is not None:
            merged.pop("cron", None)
            merged.pop("timezone", None)
            return
        if merged.get("intervalSeconds") is not None and merged.get("cron") is not None:
            # A contradictory pair can only arrive from legacy stored data;
            # keep the canonical interval form rather than publishing both.
            merged.pop("cron", None)
            merged.pop("timezone", None)

    def _normalize_or_reject(
        self, value: Mapping[str, object], object_id: str | None
    ) -> dict[str, object]:
        try:
            return self._objects._normalize(ConfigurationObjectKind.SCHEDULE, value)
        except ValueError as error:
            message = self._objects._bounded_utf8(str(error), 384) or "invalid value"
            raise AutomationDefinitionSaveError(
                "automation_definition_invalid_field",
                f"Automation Task Definition field is invalid: {message}",
                status=400,
                definition_id=(
                    object_id
                    if isinstance(object_id, str)
                    else _bounded(value.get("id"), MAX_DEFINITION_ID_LENGTH)
                ),
                stage="compose",
                durable_state="active_unchanged",
                side_effects="none",
                next_action=(
                    "correct the reported Automation Task Definition field, then save again"
                ),
            ) from error

    def _validate_reference(
        self,
        value: Mapping[str, object],
        document: Mapping[str, object],
        object_id: str | None,
    ) -> None:
        resources = {
            str(item.get("id")): item for item in canonical_objects(document, "resourceLibraries")
        }
        reference = str(value.get("resourceLibraryId") or "")
        target = resources.get(reference)
        definition_id = object_id or _bounded(value.get("id"), MAX_DEFINITION_ID_LENGTH)
        if target is None:
            raise AutomationDefinitionSaveError(
                "automation_definition_resource_unavailable",
                f"the selected ResourceLibrary {reference!r} is not configured in the current "
                "Active configuration",
                status=409,
                definition_id=definition_id,
                stage="reference",
                durable_state="active_preserved",
                side_effects="none",
                next_action="choose an enabled configured ResourceLibrary, then save again",
            )
        if target.get("enabled", True) is False:
            raise AutomationDefinitionSaveError(
                "automation_definition_resource_disabled",
                f"the selected ResourceLibrary {reference!r} is disabled in the current Active "
                "configuration",
                status=409,
                definition_id=definition_id,
                stage="reference",
                durable_state="active_preserved",
                side_effects="none",
                next_action="enable the ResourceLibrary, then refresh and save again",
            )

    # ------------------------------------------------------------------
    # Current publication authority projection
    # ------------------------------------------------------------------

    def _live_authority_status(self, definition_id: str) -> str:
        """The definition's current published Enabled state."""
        try:
            active = self._managed.active()
            if active is None:
                return "unavailable"
            self._managed.verify_integrity(active)
            definition = next(
                (
                    v
                    for v in active.document.get("automationTaskDefinitions", [])
                    if v.get("id") == definition_id
                ),
                None,
            )
            return "active" if definition and definition.get("enabled") is True else "none"
        except Exception:
            return "unavailable"

    # ------------------------------------------------------------------
    # Lookup and bounded helpers
    # ------------------------------------------------------------------

    def _capture_active(self, action: str) -> ManagedConfigurationRevision:
        active = self._managed.active()
        if active is None:
            self._managed.stage_successor_draft(actor="automation")
            raise RuntimeSnapshotUnavailable(
                f"no Active configuration exists; Automation definition {action} is unavailable",
                reason="active_missing",
            )
        self._managed.verify_integrity(active)
        return active

    def _require_active_read(self, surface: str) -> ManagedConfigurationRevision:
        active = self._managed.active()
        if active is None:
            reason = "active_missing"
            try:
                if self._managed.has_managed_activation():
                    reason = "managed_active_unavailable"
            except Exception:
                reason = "managed_active_unavailable"
            raise RuntimeSnapshotUnavailable(
                f"no usable Active configuration exists; Automation {surface} is unavailable",
                reason=reason,
            )
        self._managed.verify_integrity(active)
        return active

    @staticmethod
    def _safe_active(revision) -> dict[str, object]:
        """The exact Active identity a page binds its next command to.

        The digest is included because it is the optimistic fence the focused
        command submits back; it is an identity, not secret evidence, and the
        browser already receives it on the equivalent rules-workspace surface.
        """

        return {
            "revisionId": revision.revision_id,
            "version": revision.version,
            "revisionSequence": revision.revision_sequence or revision.version,
            "status": revision.status.value,
            "digest": revision.digest,
        }

    def _assert_current_authority(
        self,
        active: ManagedConfigurationRevision,
        expected_revision_id: object,
        expected_version: object,
        expected_digest: object,
    ) -> None:
        if (
            not isinstance(expected_revision_id, str)
            or not expected_revision_id
            or not isinstance(expected_digest, str)
            or not expected_digest
            or isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
        ):
            raise AutomationDefinitionSaveError(
                "automation_definition_invalid_request",
                "the Automation Task Definition command requires the observed Active revision "
                "identity (expectedRevisionId, expectedVersion and expectedDigest)",
                status=400,
                stage="authority",
                durable_state="active_unchanged",
                side_effects="none",
                next_action="reload the Active Automation inventory and submit again",
            )
        if (
            active.revision_id != expected_revision_id
            or (active.revision_sequence or active.version) != expected_version
            or active.digest != expected_digest
        ):
            raise ConfigurationVersionConflict(
                "the Automation definition command is stale; the Active configuration changed "
                "after this form was opened",
                revision_id=active.revision_id,
                current_version=active.revision_sequence or active.version,
                current_digest=active.digest,
                durable_state="active_preserved",
                next_action=(
                    "refresh the Active Automation inventory, review the current definition, "
                    "and submit the intended change again"
                ),
            )

    def _identifier(self, object_id: object, action: str) -> str:
        if (
            not isinstance(object_id, str)
            or not object_id
            or len(object_id) > MAX_DEFINITION_ID_LENGTH
            or not _SAFE_DEFINITION_ID.fullmatch(object_id)
        ):
            raise AutomationDefinitionSaveError(
                "automation_definition_invalid_request",
                "the Automation Task Definition ID is not a safe bounded identifier",
                status=400,
                stage=action,
                durable_state="active_unchanged",
                side_effects="none",
                next_action=(
                    "refresh the Active Automation inventory and choose an existing definition"
                ),
            )
        return object_id

    def _request_identifier(self, request_id: object, stage: str) -> str:
        if (
            not isinstance(request_id, str)
            or not request_id
            or len(request_id) > MAX_DEFINITION_ID_LENGTH
            or not _SAFE_DEFINITION_ID.fullmatch(request_id)
        ):
            raise AutomationDefinitionSaveError(
                "automation_definition_invalid_request",
                "the Automation command request ID is not a safe bounded identifier",
                status=400,
                stage=stage,
                durable_state="active_unchanged",
                side_effects="none",
                next_action="reopen the current Automation card and submit one new command",
            )
        return request_id

    def _active_ids(self, active: ManagedConfigurationRevision) -> set[str]:
        return {
            str(item.get("id"))
            for item in self._objects._automation_definition_objects(active.document)
        }

    def _active_definition(
        self, active: ManagedConfigurationRevision, definition_id: str, action: str
    ) -> dict[str, object]:
        stored = self._stored_definition(active, definition_id)
        if stored is None or definition_id not in self._active_ids(active):
            raise AutomationDefinitionSaveError(
                "automation_definition_not_found",
                f"Automation Task Definition {definition_id!r} is not present in the current "
                "Active configuration",
                status=404,
                definition_id=definition_id,
                stage=action,
                durable_state="active_unchanged",
                side_effects="none",
                next_action=(
                    "refresh the Active Automation inventory and choose an existing definition"
                ),
            )
        return stored

    def _stored_definition(
        self, active: ManagedConfigurationRevision, definition_id: str
    ) -> dict[str, object] | None:
        return self._stored_definition_state(active, definition_id).item

    def _stored_definition_state(
        self, active: ManagedConfigurationRevision, definition_id: str
    ) -> _StoredDefinition:
        """One definition's stored value plus its truthful lifecycle state.

        Active is read first. A definition that was once published and is no
        longer Active is a removed definition: its retained history is the
        *published* configuration its runs used — an open successor Draft's
        candidate was never published and must never be substituted for it. A
        definition that exists only inside an open Draft (a fresh create/copy
        candidate) has no published evidence and resolves draft-only for
        explicit correction.

        An incomplete or corrupt evidence read raises
        :class:`RuntimeSnapshotUnavailable` rather than reporting "no history":
        absence from a partial read, or from a published revision whose
        definition section is structurally unreadable, must never masquerade as
        a removed definition, and must never release an unpublished Draft
        candidate in its place.
        """

        for item in self._objects._automation_definition_objects(active.document):
            if str(item.get("id")) == definition_id:
                return _StoredDefinition(item, "active")
        historical = self._published_definition_revision(
            definition_id, **_occurrence_pin(self._latest_occurrence(definition_id))
        )
        if not historical.available:
            raise RuntimeSnapshotUnavailable(
                f"the durable publication evidence for Automation Task Definition "
                f"{definition_id!r} could not be read completely",
                reason="historical_evidence_unavailable",
            )
        # The state and its value come from the same verified evidence read, so
        # a corrupt or contradictory published revision can never be skipped
        # here and released as an unpublished Draft instead.
        if historical.item is not None:
            return _StoredDefinition(historical.item, "historical")
        draft = self._open_draft_definition(definition_id)
        if draft is not None:
            return _StoredDefinition(draft, "draft-only")
        return _StoredDefinition(None, "absent")

    def _latest_occurrence(self, definition_id: str):
        """The definition's newest durable occurrence, when a store is bound.

        The application service itself has no runtime-occurrence dependency;
        the API layer binds one through ``bind_occurrence_store`` so the
        historical resolution can pin the exact published revision the run
        used.  Without a bound store the published-evidence scan still
        resolves the newest published revision containing the definition.
        """

        reader = getattr(self, "_occurrence_store", None)
        if reader is None:
            return None
        try:
            return reader(definition_id)
        except Exception:
            return None

    def _open_draft_definition(self, definition_id: str) -> dict[str, object] | None:
        try:
            draft = self._managed.latest_open_draft_containing(
                AUTOMATION_DEFINITION_SECTION, definition_id
            )
        except Exception:
            return None
        if draft is None:
            return None
        try:
            values = self._objects._automation_definition_objects(draft.document)
        except (ValueError, KeyError):
            return None
        for item in values:
            if str(item.get("id")) == definition_id:
                return item
        return None

    def _resolve_source(
        self, active: ManagedConfigurationRevision, definition_id: str, action: str
    ) -> tuple[dict[str, object], str]:
        state = self._stored_definition_state(active, definition_id)
        if state.item is None:
            raise AutomationDefinitionSaveError(
                "automation_definition_not_found",
                f"Automation Task Definition {definition_id!r} is not present in the current "
                "Active configuration or an open successor Draft",
                status=404,
                definition_id=definition_id,
                stage=action,
                durable_state="active_unchanged",
                side_effects="none",
                next_action=(
                    "refresh the Active Automation inventory and choose an existing definition"
                ),
            )
        # The state is derived from the same single evidence read, so a
        # historical resolution can never be reported as draft-only (or the
        # reverse) by a second, differently-windowed lookup.
        return state.item, state.state

    def definition_was_published(self, definition_id: str) -> bool:
        """Whether durable activation evidence ever published this definition.

        The API layer uses this to keep its resolution order truthful: a
        definition that was once published and is no longer Active is a
        removed definition whose retained history resolves from published
        evidence, while a definition that exists only inside an open Draft is
        still a draft-only candidate for explicit correction.

        The answer comes from the same complete-evidence resolution the
        historical read uses, so it is not limited by any recent-publication
        window. When that evidence cannot be read completely the read raises
        :class:`RuntimeSnapshotUnavailable`: an incomplete read must never be
        reported as "never published", because that would substitute an
        unpublished Draft candidate for a removed definition's real history.
        """

        history = self._published_definition_revision(
            definition_id,
            **_occurrence_pin(self._latest_occurrence(definition_id)),
        )
        if not history.available:
            raise RuntimeSnapshotUnavailable(
                f"the durable publication evidence for Automation Task Definition "
                f"{definition_id!r} could not be read completely",
                reason="historical_evidence_unavailable",
            )
        return history.revision is not None

    def _definition_was_published(self, definition_id: str) -> bool:
        """Whether durable activation evidence ever published this definition."""

        return self.definition_was_published(definition_id)

    @staticmethod
    def _form_projection(stored: Mapping[str, object]) -> dict[str, object]:
        values: dict[str, object] = {}
        for field in AUTOMATION_DEFINITION_FORM_FIELDS:
            if field in stored:
                values[field] = copy.deepcopy(stored[field])
        values.setdefault("id", stored.get("id"))
        values.setdefault("enabled", False)
        return values

    def _allocate_copy_id(self, source_id: str, existing: set[str]) -> str:
        base = f"{source_id}-copy"
        if len(base) > MAX_DEFINITION_ID_LENGTH:
            base = f"{source_id[: MAX_DEFINITION_ID_LENGTH - 5]}-copy"
        candidate = base
        if candidate in existing:
            for index in range(2, 101):
                suffix = f"-{index}"
                candidate = f"{base[: MAX_DEFINITION_ID_LENGTH - len(suffix)]}{suffix}"
                if candidate not in existing:
                    break
            else:
                raise AutomationDefinitionSaveError(
                    "automation_definition_duplicate",
                    f"could not allocate a unique copied ID for {source_id!r}",
                    status=409,
                    definition_id=source_id,
                    stage="compose",
                    durable_state="active_unchanged",
                    side_effects="none",
                    next_action="remove an unused copy or create the definition explicitly",
                )
        return candidate

    @staticmethod
    def _definition_map(document: object) -> dict[str, object] | None:
        """Definition-id map for one document, or ``None`` when it is malformed.

        An absent section is a legal empty population (an instance that has never
        published a definition), while a present non-array or a malformed entry is
        unverifiable evidence the caller must fail closed on.
        """

        if not isinstance(document, dict):
            return None
        if AUTOMATION_DEFINITION_SECTION not in document:
            return {}
        section = document.get(AUTOMATION_DEFINITION_SECTION)
        if not isinstance(section, list):
            return None
        values: dict[str, object] = {}
        for entry in section:
            if not (isinstance(entry, dict) and isinstance(entry.get("id"), str)):
                return None
            entry_id = entry["id"]
            if entry_id in values:
                return None
            values[entry_id] = entry
        return values

    def _upcoming_runs(
        self, definition: AutomationTaskDefinition, now: datetime
    ) -> tuple[list[dict[str, object]], list[str]]:
        notes: list[str] = []
        upcoming: list[dict[str, object]] = []
        if definition.interval_seconds is not None:
            current = now
            for _ in range(UPCOMING_RUN_LIMIT):
                current = current + timedelta(seconds=float(definition.interval_seconds))
                upcoming.append({"at": current.isoformat(), "timezone": None})
            notes.append(
                "interval schedules repeat from the moment the Scheduler first evaluates the "
                "definition; the times below are relative to this preview"
            )
            return upcoming, notes
        try:
            timezone = ZoneInfo(str(definition.timezone))
        except (ZoneInfoNotFoundError, ValueError):
            notes.append("the configured timezone could not be resolved")
            return upcoming, notes
        try:
            expression = CronExpression.parse(str(definition.cron))
            current = expression.next_at_or_after(now, timezone)
            for _ in range(UPCOMING_RUN_LIMIT):
                upcoming.append(
                    {
                        "at": current.isoformat(),
                        "timezone": str(definition.timezone),
                        "local": current.astimezone(timezone).isoformat(),
                    }
                )
                current = expression.next_after(current, timezone)
        except (ValueError, ZoneInfoNotFoundError) as error:
            notes.append(self._objects._bounded_utf8(str(error), 240) or "invalid Cron schedule")
        return upcoming, notes

    def _persistence_failed(
        self, definition_id: str | None, revision_id: str
    ) -> AutomationDefinitionSaveError:
        return AutomationDefinitionSaveError(
            "automation_definition_persistence_failed",
            "the Automation Task Definition candidate could not be persisted; the previous "
            "Active remains in use",
            status=503,
            definition_id=definition_id,
            stage="persist",
            revision_id=revision_id,
            durable_state="active_preserved",
            next_action="check configuration persistence health, then retry",
        )

    def _invalid(
        self, message: str, object_id: object, stage: str
    ) -> AutomationDefinitionSaveError:
        return AutomationDefinitionSaveError(
            "automation_definition_invalid_request",
            message,
            status=400,
            definition_id=(
                _bounded(object_id, MAX_DEFINITION_ID_LENGTH)
                if isinstance(object_id, str)
                else None
            ),
            stage=stage,
            durable_state="active_unchanged",
            side_effects="none",
            next_action="correct the reported Automation Task Definition input, then retry",
        )


__all__ = [
    "AUTOMATION_DEFINITION_FORM_DEFAULTS",
    "AUTOMATION_DEFINITION_FORM_FIELDS",
    "AUTOMATION_DEFINITION_SECTION",
    "AutomationWorkspaceCommandService",
    "MAX_DEFINITION_ID_LENGTH",
]
