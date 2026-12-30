"""Publication evidence for scheduled intent; no second grant or execution engine."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator
from dataclasses import dataclass

from mediaflow.domain.automation import AutomationTaskDefinition
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationObjectKind,
)
from mediaflow.domain.media_discovery import DiscoveryBudgets
from mediaflow.domain.security import ApiPermission
from mediaflow.domain.storage import StorageEntry, StorageError, StorageErrorCode


@dataclass(frozen=True)
class ExecutionPrincipal:
    principal_id: str
    trusted_local: bool = False
    administrator_account_id: str | None = None


class ScheduleContinuityStopped(RuntimeError):
    """A published revision between the admitted pin and Active disabled the plan."""

    def __init__(self, *, revision_id: str, definition_id: str) -> None:
        super().__init__("the admitted schedule was disabled by a published revision")
        self.revision_id = revision_id
        self.definition_id = definition_id


def definitions(document):
    return {
        v["id"]: AutomationTaskDefinition.from_document(v)
        for v in document.get("automationTaskDefinitions", [])
    }


def context(document, definition):
    # All strategies/destinations can affect dynamic recognition/classification.
    # Polling, notification and other administration fields cannot expand effects.
    resource = next(
        (
            v
            for v in document.get("resourceLibraries", [])
            if v.get("id") == definition.resource_library_id
        ),
        None,
    )
    storage_ids = {v.get("storageId") for v in document.get("mediaLibraries", [])}
    if resource is not None:
        storage_ids.add(resource.get("storageId"))
    value = {
        "definition": definition.document(),
        "resource": resource,
        "strategy": {
            key: document.get(key)
            for key in (
                "metadataPolicies",
                "namingPolicies",
                "classificationPolicies",
                "organizePolicies",
                "recognitionConfigurations",
            )
        },
        "mediaLibraries": document.get("mediaLibraries"),
        "storages": [v for v in document.get("storages", []) if v.get("id") in storage_ids],
    }
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def activation_evidence(repository, revision):
    audits = repository.list_audits(
        ConfigurationObjectKind.SYSTEM_SETTINGS, revision.revision_id, limit=500
    )
    audit = next((v for v in audits if v.action == "activate"), None)
    if audit is None:
        raise RuntimeError("published activation evidence is unavailable")
    return audit


def publication_intents(
    repository, previous, revision, actor, permission_authority=None, *, explicit_ids=()
):
    old = definitions(previous.document) if previous else {}
    retained = activation_evidence(repository, previous) if previous else None
    retained_intents = retained.after.get("automationExecutionIntents", {}) if retained else {}
    token_owner = getattr(permission_authority, "token_owner", None)
    account_id = token_owner(actor) if token_owner is not None else None
    result = {}
    grants_schedule = False
    for key, definition in definitions(revision.document).items():
        if not definition.enabled:
            continue
        digest = context(revision.document, definition)
        unchanged = (
            key in old and old[key].enabled and context(previous.document, old[key]) == digest
        )
        if unchanged and key not in explicit_ids:
            evidence = retained_intents.get(key)
            # Legacy publication evidence is a real actor, never a fabricated admin.
            result[key] = evidence or {
                "principalId": retained.actor,
                "trustedLocal": False,
                "context": digest,
            }
            continue
        if account_id is not None:
            # The publishing transaction checks both live authorities.
            grants_schedule = True
        elif permission_authority is not None:
            try:
                allowed = permission_authority.has_permission(
                    actor, ApiPermission.GRANT_UNATTENDED_EXECUTION
                )
            except Exception as error:
                raise AutomationDefinitionSaveError(
                    "automation_execution_permission_unavailable",
                    "current execution permission could not be verified; Active is preserved",
                    status=503,
                    stage="authority",
                    durable_state="active_preserved",
                    next_action="restore the current permission authority and review the candidate",
                ) from error
            if allowed is not True:
                raise AutomationDefinitionSaveError(
                    "automation_execution_permission_required",
                    "publishing an enabled definition or changed execution scope "
                    "requires execution permission",
                    status=403,
                    stage="authority",
                    durable_state="active_preserved",
                    next_action="ask a principal with scheduled execution permission to review "
                    "and publish",
                )
        import os

        result[key] = {
            "principalId": actor if permission_authority is not None else f"local:{os.getuid()}",
            "trustedLocal": permission_authority is None,
            "context": digest,
            **({"administratorAccountId": account_id} if account_id is not None else {}),
        }
    return result, (account_id, grants_schedule) if account_id is not None else None


def resolve_principal(managed, job, definition):
    revision = managed.require(job.configuration_snapshot_id)
    managed.verify_integrity(revision)
    audit = activation_evidence(managed.repository, revision)
    evidence = audit.after.get("automationExecutionIntents", {}).get(definition.definition_id)
    if evidence is None:
        return ExecutionPrincipal(audit.actor)
    if evidence.get("context") != context(revision.document, definition):
        raise RuntimeError("execution intent does not match the pinned effective scope")
    return ExecutionPrincipal(
        evidence["principalId"],
        evidence.get("trustedLocal") is True,
        evidence.get("administratorAccountId"),
    )


def live_definition(managed, definition_id):
    active = managed.active()
    if active is None:
        raise RuntimeError("current Active is unavailable")
    managed.verify_integrity(active)
    return definitions(active.document).get(definition_id)


class BoundedScopeReader:
    """One automatic run's budget for discovery and selected-directory completion."""

    def __init__(
        self, storage, *, root="", maximum_entries=None, maximum_directories=None, seconds=None
    ):
        budgets = DiscoveryBudgets()
        self._budgets = budgets
        self._root = root
        self._pages = 0
        self._storage = storage
        self._entries = 0
        self._directories = 0
        self._seconds_remaining = budgets.max_active_seconds if seconds is None else seconds
        self._maximum_entries = (
            budgets.max_visited_entries if maximum_entries is None else maximum_entries
        )
        self._maximum_directories = (
            budgets.max_visited_directories if maximum_directories is None else maximum_directories
        )

    def pages(self, path: str) -> Iterator[tuple[StorageEntry, ...]]:
        import time
        from pathlib import PurePosixPath

        def refuse(message):
            raise StorageError(StorageErrorCode.IO_ERROR, "list_page", path, message)

        self._directories += 1
        if self._directories > self._maximum_directories or self._seconds_remaining <= 0:
            refuse("automatic discovery exceeded its read budget")
        parent = PurePosixPath(path)
        try:
            relative = parent.relative_to(PurePosixPath(self._root))
        except ValueError:
            refuse("automatic discovery returned an unsafe directory")
        if len(relative.parts) > self._budgets.max_depth:
            refuse("automatic discovery exceeded its depth budget")

        seen: set[str] = set()
        cursors: set[str] = set()
        cursor = None
        total = None
        while True:
            self._pages += 1
            if self._pages > self._budgets.max_page_fetches or self._seconds_remaining <= 0:
                refuse("automatic discovery exceeded its page or read budget")
            started = time.monotonic()
            try:
                page = self._storage.list_page(path, limit=self._budgets.page_limit, cursor=cursor)
            finally:
                self._seconds_remaining -= time.monotonic() - started
            if self._seconds_remaining < 0:
                refuse("automatic discovery exceeded its read budget")
            if len(page.entries) > self._budgets.page_limit:
                refuse("automatic discovery returned an oversized page")
            for entry in page.entries:
                candidate = PurePosixPath(entry.path)
                if (
                    candidate.is_absolute()
                    or ".." in candidate.parts
                    or "\\" in entry.path
                    or candidate.parent != parent
                    or str(candidate) != entry.path
                    or entry.name != candidate.name
                    or len(entry.path.encode("utf-8")) > self._budgets.max_path_bytes
                    or len(candidate.parts) > self._budgets.max_segments
                    or len(entry.name.encode("utf-8")) > self._budgets.max_entry_name_bytes
                    or entry.path in seen
                ):
                    refuse("automatic discovery returned an unsafe or duplicate entry")
                seen.add(entry.path)
            self._entries += len(page.entries)
            if self._entries > self._maximum_entries:
                refuse("automatic discovery exceeded its entry budget")
            cursor = page.next_cursor
            if total is None:
                total = page.total
            if total is not None and (
                page.total != total or len(seen) > total or (cursor is None and len(seen) != total)
            ):
                refuse("automatic discovery returned an incomplete directory")
            if cursor is not None:
                if (
                    not isinstance(cursor, str)
                    or not cursor
                    or cursor in cursors
                    or len(cursor.encode("utf-8")) > self._budgets.max_cursor_bytes
                ):
                    refuse("automatic discovery returned an invalid or repeated cursor")
                cursors.add(cursor)
            yield tuple(page.entries)
            if cursor is None:
                return


def assert_schedule_continuity(managed, job, definition):
    """An intervening disable/removal permanently stops old scheduled work.

    Enabled successors may preserve a legitimate pin. Re-enabling later never
    resurrects the unperformed effects of an older admitted occurrence.
    """
    current = managed.active()
    seen = set()
    while current is not None and current.revision_id not in seen:
        seen.add(current.revision_id)
        managed.verify_integrity(current)
        live = definitions(current.document).get(definition.definition_id)
        if live is None:
            # Absence is not the published-disabled evidence this path can
            # confirm; keep the existing unproved-continuity outcome.
            raise RuntimeError("the admitted schedule was disabled or removed")
        if not live.enabled:
            # This exact published revision confirmed the disable.  The caller
            # can therefore explain the stop instead of falling back to an
            # unreadable continuity reason.
            raise ScheduleContinuityStopped(
                revision_id=current.revision_id,
                definition_id=definition.definition_id,
            )
        if current.revision_id == job.configuration_snapshot_id:
            return
        prior_id = activation_evidence(managed.repository, current).before.get("revisionId")
        if not isinstance(prior_id, str) or not prior_id:
            break
        current = managed.require(prior_id)
    raise RuntimeError("the admitted scheduled intent continuity cannot be proved")
