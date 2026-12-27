"""Bounded audit routes and security event recording for the HTTP interface."""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import UTC, datetime
from uuid import uuid4

from mediaflow.domain.accounts import AuthenticatedAccount
from mediaflow.domain.api_tokens import AuthenticatedApiToken
from mediaflow.domain.security import (
    ApiPermission,
    ResolvedApiPrincipal,
    SecurityAuditRecord,
    SecurityAuditRepository,
)

AuditPrincipal = ResolvedApiPrincipal | AuthenticatedAccount | AuthenticatedApiToken | None
AuditOutcome = Callable[[str, str, int], None]

_LOGGER = logging.getLogger(__name__)
_AUTOMATION = "/api/operations/automation"
_QUIET_OPERATIONS_READS = frozenset(
    {
        f"{_AUTOMATION}/settings",
        f"{_AUTOMATION}/metrics",
        f"{_AUTOMATION}/records",
        f"{_AUTOMATION}/task-definitions",
        f"{_AUTOMATION}/task-definitions/{{id}}",
        f"{_AUTOMATION}/task-definitions/{{id}}/occurrences",
        f"{_AUTOMATION}/task-definitions/{{id}}/run-once",
        f"{_AUTOMATION}/definitions/{{id}}/run-once",
        f"{_AUTOMATION}/run-once",
        f"{_AUTOMATION}/run-once/{{id}}",
        "/api/operations/tasks",
        "/api/operations/tasks/{id}",
        "/api/operations/tasks/{task_id}/items/{item_id}",
        "/api/operations/tasks/{task_id}/items/{item_id}/recovery",
        "/api/operations/workers",
        "/api/operations/workers/readiness",
        "/api/operations/problem-items",
        "/api/operations/runs",
        "/api/operations/runs/{id}",
        "/api/operations/runs/{id}/items",
        "/api/operations/runs/{id}/items/{itemId}",
        "/api/operations/runs/{id}/records",
        "/api/operations/runs/{id}/problem-items",
    }
)


class ApiAudit:
    def __init__(self, repository: SecurityAuditRepository) -> None:
        self._repository = repository

    def record(
        self,
        environ: dict,
        request_id: str | None,
        principal: AuditPrincipal,
        method: str,
        path: str,
        action: str,
        outcome: str,
        status: int,
    ) -> None:
        source_parts = str(environ.get("REMOTE_ADDR", "")).split()
        source = source_parts[0][:128] if source_parts else None
        self._repository.append_security_audit(
            SecurityAuditRecord(
                str(uuid4()),
                datetime.now(UTC),
                principal.principal_id if principal else None,
                method[:16],
                audit_route(path),
                action,
                outcome,
                status,
                request_id,
                source,
            )
        )

    def record_safely(
        self,
        environ: dict,
        request_id: str | None,
        principal: AuditPrincipal,
        method: str,
        path: str,
        action: str,
        outcome: str,
        status: int,
    ) -> None:
        if skip_api_read_audit(path, method, principal, status=status):
            return
        try:
            self.record(environ, request_id, principal, method, path, action, outcome, status)
        except Exception:
            _LOGGER.error("Security audit write failed (HTTP %d)", status)


def audit_route(path: str) -> str:
    parts = [part for part in path.split("/") if part]
    if parts[:3] == ["api", "operations", "automation"]:
        return _automation_audit_route(parts[3:])
    if len(parts) == 6 and parts[:3] == ["api", "operations", "organize"]:
        family, action = parts[3], parts[5]
        if (family, action) in {("discoveries", "analyze"), ("intents", "previews")}:
            return f"/api/operations/organize/{family}/{{id}}/{action}"
    if parts[:3] == ["api", "operations", "tasks"]:
        template = audit_route("/api/" + "/".join(parts[2:]))
        if template.startswith("/api/tasks"):
            return "/api/operations" + template.removeprefix("/api")
        return template
    if len(parts) == 3 and parts[:2] == ["api", "operations"] and parts[2] == "problem-items":
        return "/api/operations/problem-items"
    if len(parts) >= 3 and parts[:2] == ["api", "operations"] and parts[2] == "runs":
        # The unified run detail reads name their own bounded operator
        # surface without publishing run, Task, Job or item identifiers
        # in audit evidence.
        if len(parts) == 3:
            return "/api/operations/runs"
        if len(parts) == 4:
            return "/api/operations/runs/{id}"
        if len(parts) == 5 and parts[4] in {"items", "records", "export", "problem-items"}:
            return f"/api/operations/runs/{{id}}/{parts[4]}"
        if len(parts) == 6 and parts[4] == "items":
            return "/api/operations/runs/{id}/items/{itemId}"
        return "/api/<unmatched>"
    exact = {
        ("api", "tasks"),
        ("api", "workers"),
        ("api", "workers", "readiness"),
        ("api", "operations", "workers"),
        ("api", "operations", "workers", "readiness"),
        ("api", "notifications"),
        ("api", "logs"),
        ("api", "resource-libraries"),
        ("api", "storages"),
        ("api", "security-audit"),
        ("api", "system", "status"),
        ("api", "configuration", "packages"),
        ("api", "configuration", "packages", "export", "configuration"),
        ("api", "configuration", "packages", "export", "results"),
        ("api", "automation", "task-definitions"),
        ("api", "files"),
        ("api", "storage", "files"),
        ("api", "media-libraries"),
    }
    key = tuple(parts)
    if key in exact:
        return "/" + "/".join(parts)
    if len(parts) == 3 and parts[:2] == ["api", "tasks"]:
        return f"/api/{parts[1]}/{{id}}"
    if len(parts) == 4 and parts[:3] == ["api", "automation", "task-definitions"]:
        return "/api/automation/task-definitions/{id}"
    if (
        len(parts) == 5
        and parts[:3] == ["api", "automation", "task-definitions"]
        and parts[4] == "occurrences"
    ):
        return "/api/automation/task-definitions/{id}/occurrences"
    if (
        len(parts) == 5
        and parts[:3] == ["api", "automation", "task-definitions"]
        and parts[4] == "preview"
    ):
        return "/api/automation/task-definitions/{id}/preview"
    if (
        len(parts) == 5
        and parts[:3] == ["api", "automation", "task-definitions"]
        and parts[4] == "previews"
    ):
        return "/api/automation/task-definitions/{id}/previews"
    if (
        len(parts) >= 6
        and parts[:3] == ["api", "automation", "task-definitions"]
        and parts[4] == "previews"
    ):
        return "/api/automation/task-definitions/{id}/previews/{previewId}"
    if (
        len(parts) == 5
        and parts[:3] == ["api", "automation", "task-definitions"]
        and parts[4] in {"copy", "enable", "disable"}
    ):
        return f"/api/automation/task-definitions/{{id}}/{parts[4]}"
    if len(parts) >= 4 and parts[:3] == ["api", "operations", "notifications"]:
        # The V2 Notification projections name their own bounded operator
        # surface without publishing Webhook identifiers, delivery
        # identifiers, endpoints or secret references in audit evidence.
        if len(parts) == 4 and parts[3] == "webhooks":
            return "/api/operations/notifications/webhooks"
        if parts[3] == "webhooks" and len(parts) == 5:
            return "/api/operations/notifications/webhooks/{id}"
        if parts[3] == "webhooks" and len(parts) == 6 and parts[5] == "test":
            return "/api/operations/notifications/webhooks/{id}/test"
        if parts[3] == "deliveries" and len(parts) == 5:
            return "/api/operations/notifications/deliveries/{id}"
        return "/api/<unmatched>"
    if len(parts) >= 3 and parts[:3] == ["api", "operations", "storage-management"]:
        # The V2 Storage management projections name their own bounded
        # operator surface without publishing revision identities or
        # Storage IDs in audit evidence.
        if len(parts) == 4 and parts[3] == "inventory":
            return "/api/operations/storage-management/inventory"
        if parts[3:] == ["submission"]:
            return "/api/operations/storage-management/submission"
        if len(parts) == 5 and parts[3] == "storage":
            return "/api/operations/storage-management/storage/{id}"
        if len(parts) == 6 and parts[3] == "storage" and parts[5] == "check":
            return "/api/operations/storage-management/storage/{id}/check"
        return "/api/<unmatched>"
    if len(parts) >= 3 and parts[:3] == ["api", "operations", "rules"]:
        # The rules-workspace surfaces name their own bounded operator route so
        # neither a family-specific object ID nor a revision identity appears in
        # security audit evidence.
        if len(parts) == 4 and parts[3] == "inventory":
            return "/api/operations/rules/inventory"
        if len(parts) == 4 and parts[3] == "recognition-configurations":
            return "/api/operations/rules/recognition-configurations"
        if len(parts) == 5 and parts[3] == "recognition-configurations":
            if parts[4] in {"editor", "submission"}:
                return f"/api/operations/rules/recognition-configurations/{parts[4]}"
        if len(parts) == 4 and parts[3] == "form-authority":
            return "/api/operations/rules/form-authority"
        if len(parts) == 5 and parts[3] == "previews":
            return f"/api/operations/rules/previews/{parts[4]}"
        if parts[3] == "objects":
            if parts[4:] == ["submission"]:
                return "/api/operations/rules/objects/submission"
            if len(parts) == 5:
                return "/api/operations/rules/objects/{family}"
            if len(parts) == 6:
                return "/api/operations/rules/objects/{family}/{id}"
            if len(parts) == 7 and parts[6] in {"copy", "impact", "disable-impact"}:
                return f"/api/operations/rules/objects/{{family}}/{{id}}/{parts[6]}"
            if len(parts) == 8 and parts[6] == "state" and parts[7] in {"enable", "disable"}:
                return f"/api/operations/rules/objects/{{family}}/{{id}}/state/{parts[7]}"
        return "/api/<unmatched>"
    if (
        len(parts) == 7
        and parts[:2] == ["api", "tasks"]
        and parts[3] == "items"
        and parts[5:7] in (["recovery", "decision"], ["recovery", "metadata-search"])
    ):
        return f"/api/tasks/{{task_id}}/items/{{item_id}}/recovery/{parts[6]}"
    if len(parts) == 5 and parts[:2] == ["api", "tasks"] and parts[3] == "items":
        return "/api/tasks/{task_id}/items/{item_id}"
    if (
        len(parts) == 6
        and parts[:2] == ["api", "tasks"]
        and parts[3] == "items"
        and parts[5] == "recovery"
    ):
        return "/api/tasks/{task_id}/items/{item_id}/recovery"
    if (
        len(parts) == 7
        and parts[:2] == ["api", "tasks"]
        and parts[3] == "items"
        and parts[5:7] == ["recovery", "continue"]
    ):
        return "/api/tasks/{task_id}/items/{item_id}/recovery/continue"
    if (
        len(parts) == 7
        and parts[:2] == ["api", "tasks"]
        and parts[3] == "items"
        and parts[5:7] == ["recovery", "prepare-summary"]
    ):
        return "/api/tasks/{task_id}/items/{item_id}/recovery/prepare-summary"
    if len(parts) == 4 and parts[:2] == ["api", "tasks"] and parts[3] == "cancel":
        return f"/api/tasks/{{id}}/{parts[3]}"
    if (
        len(parts) == 3
        and parts[:2] == ["api", "explore"]
        and parts[2]
        in {
            "browse",
            "search",
            "options",
        }
    ):
        # Explore reads are audited by operation: no keyword or filter
        # value enters security-audit route evidence.
        return f"/api/explore/{parts[2]}"
    if len(parts) == 4 and parts[:2] == ["api", "explore"]:
        # The work identity is logged through its immutable type+id shape,
        # never through a search keyword.
        return "/api/explore/{mediaType}/{id}"
    if (
        len(parts) == 4
        and parts[:2]
        in (
            ["api", "files"],
            ["api", "resource-libraries"],
        )
        and parts[3] in {"preview", "previews"}
    ):
        return f"/api/{parts[1]}/{{id}}/{parts[3]}"
    if len(parts) == 3 and parts[:2] == ["api", "resource-libraries"]:
        return "/api/resource-libraries/{id}"
    if len(parts) == 3 and parts[:2] == ["api", "storages"]:
        # The Storage Add/Edit surface is audited by template so the exact
        # Storage ID never appears in security audit route evidence.
        return "/api/storages/{id}"
    if (
        len(parts) == 4
        and parts[:2] == ["api", "storages"]
        and parts[3] in {"copy", "enable", "disable"}
    ):
        return f"/api/storages/{{id}}/{parts[3]}"
    if len(parts) == 4 and parts[:2] == ["api", "storages"] and parts[3] == "edit":
        return "/api/storages/{id}/edit"
    if (
        len(parts) == 5
        and parts[:2] == ["api", "resource-libraries"]
        and parts[3:] == ["files", "organize"]
    ):
        return "/api/resource-libraries/{id}/files/organize"
    if len(parts) == 4 and parts[:2] == ["api", "media-libraries"] and parts[3] == "files":
        return "/api/media-libraries/{id}/files"
    if (
        len(parts) == 4
        and parts[:2] == ["api", "media-libraries"]
        and parts[3] == "removal-preview"
    ):
        return "/api/media-libraries/{id}/removal-preview"
    if len(parts) == 3 and parts[:2] == ["api", "media-libraries"]:
        return "/api/media-libraries/{id}"
    return "/api/<unmatched>"


def _automation_audit_route(path: list[str]) -> str:
    if len(path) == 1 and path[0] in {
        "settings",
        "metrics",
        "records",
        "task-definitions",
        "definitions",
        "run-once",
    }:
        return f"{_AUTOMATION}/{path[0]}"
    if len(path) == 2:
        if path == ["definitions", "schedule-preview"]:
            return f"{_AUTOMATION}/definitions/schedule-preview"
        if path[0] in {"task-definitions", "definitions", "run-once"}:
            return f"{_AUTOMATION}/{path[0]}/{{id}}"
    if len(path) == 3:
        family, _, action = path
        if (
            (family == "task-definitions" and action in {"occurrences", "run-once"})
            or (family == "run-once" and action in {"cancel", "finalize"})
            or (
                family == "definitions"
                and action
                in {
                    "publication-intent",
                    "copy-candidate",
                    "copy-intent",
                    "removal-intent",
                    "run-once",
                    "removal-impact",
                    "copy",
                    "enable",
                    "disable",
                }
            )
        ):
            return f"{_AUTOMATION}/{family}/{{id}}/{action}"
    if len(path) == 4 and path[0] == "definitions" and path[2] == "run-once":
        if path[3] in {"cancel", "finalize"}:
            return f"{_AUTOMATION}/definitions/{{id}}/run-once/{path[3]}"
    return "/api/<unmatched>"


def skip_api_read_audit(
    path: str, method: str, principal: AuditPrincipal, *, status: int = 0
) -> bool:
    """Read-only journey projections must not create durable audit mutations.

    A browser session's page reads only project already durable state, so
    they add no audit noise.  An issued API token is an independent script
    identity whose successful calls are the operator's audit evidence, so
    every token read is recorded with its stable token ID.
    """

    if method != "GET" or principal is None:
        return False
    if isinstance(principal, AuthenticatedApiToken):
        return False
    if ApiPermission.READ not in getattr(principal, "permissions", ()):
        return False
    parts = [part for part in str(path).split("/") if part]
    if parts[:2] == ["api", "operations"]:
        # Omit the start row before dispatch, but retain any refusal or error.
        return status < 400 and audit_route(path) in _QUIET_OPERATIONS_READS
    if parts in (
        ["api", "management", "readiness"],
        ["api", "workers", "readiness"],
        ["api", "workers"],
    ):
        return True
    if parts[:2] == ["api", "tasks"]:
        return True
    if parts[:3] == ["api", "automation", "task-definitions"] and (
        len(parts) in {3, 4} or (len(parts) == 5 and parts[4] == "occurrences")
    ):
        return True
    return (
        parts == ["api", "storage", "files"]
        or (len(parts) == 4 and parts[:2] == ["api", "resource-libraries"] and parts[3] == "files")
        or parts == ["api", "media-libraries"]
        or (len(parts) == 4 and parts[:2] == ["api", "media-libraries"] and parts[3] == "files")
    )
