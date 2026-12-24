"""Resolve the API route and runtime binding before handler dispatch."""

from __future__ import annotations

from dataclasses import dataclass

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.rules_workspace_commands import RULE_FAMILIES as RULE_WORKSPACE_FAMILIES
from mediaflow.domain.configuration_management import (
    RuntimeConfigurationNotConfigured,
    RuntimeSnapshotUnavailable,
)
from mediaflow.interfaces.api_runtime import ApiRuntime, ApiRuntimeBinding

# The current HTTP API shares one unversioned namespace: the segments after
# ``/api`` identify the resource family directly, and those same segments drive
# dispatch, Active/permission decisions and audit classification. A retired
# versioned prefix is an ordinary unknown route: it ends with the JSON 404
# before authentication, so no old client can reach a business service.
API_ROOT = "/api"


_RETIRED_API_NAMESPACES = frozenset({"v1", "v2"})

# Unknown namespaces never resolve Active configuration or adapters.
_SUPPORTED_ROOTS = frozenset(
    {
        "auth",
        "automation",
        "configuration",
        "explore",
        "files",
        "logs",
        "management",
        "media-libraries",
        "notifications",
        "operations",
        "recovery",
        "resource-libraries",
        "security-audit",
        "storage",
        "storages",
        "system",
        "tasks",
        "workers",
    }
)
_SUPPORTED_OPERATIONS = frozenset(
    {
        "automation",
        "notifications",
        "organize",
        "problem-items",
        "rules",
        "runs",
        "storage-management",
    }
)


@dataclass(frozen=True)
class ApiRoute:
    parts: list[str]
    binding: ApiRuntimeBinding
    operations_projection: bool
    configuration: bool
    automation_definition: bool
    management_readiness: bool
    storage_form: bool
    storage_lifecycle: bool


def is_retired_api_path(path: str) -> bool:
    """Whether the request targets a retired versioned API prefix.

    The canonical namespace is flat, so a second segment that names a
    retired version is never a resource family. Recognizing it here keeps
    every old read and write an unknown route with no authentication,
    Active resolution or business effect.
    """

    parts = [part for part in path.split("/") if part]
    return len(parts) >= 2 and parts[1] in _RETIRED_API_NAMESPACES


def resolve_api_route(
    method: str,
    path: str,
    *,
    runtime: ApiRuntime,
    configuration_service: ManagedConfigurationService | None,
    management_only: bool,
) -> ApiRoute | None:
    parts = [part for part in path.split("/") if part]
    operations_projection = False
    if len(parts) >= 3 and parts[:2] == ["api", "operations"] and parts[2] in {"tasks", "workers"}:
        # The V2 Operations workspace reads one explicit bounded operator
        # projection.  The current /api/tasks and /api/workers reads keep
        # their own documents with their historical fields; this alias
        # never publishes a raw durable error, a fingerprint value or a
        # configured display root.
        operations_projection = True
        parts = ["api", *parts[2:]]
    if (
        len(parts) < 2
        or parts[1] not in _SUPPORTED_ROOTS
        or (parts[1] == "operations" and (len(parts) < 3 or parts[2] not in _SUPPORTED_OPERATIONS))
    ):
        return None
    configuration_route = parts[:2] == ["api", "configuration"]
    recognition_path = ["api", "operations", "rules", "recognition-configurations"]
    recognition_submission_route = (method == "POST" and parts == recognition_path) or (
        method == "GET" and parts == [*recognition_path, "submission"]
    )
    policy_path = ["api", "operations", "rules", "objects"]
    policy_submission_route = (method == "GET" and parts == [*policy_path, "submission"]) or (
        method in {"POST", "PUT", "DELETE"}
        and parts[:4] == policy_path
        and len(parts) >= 5
        and parts[4] in RULE_WORKSPACE_FAMILIES
    )
    storage_form_route = parts[:2] == ["api", "storages"] and (
        (method == "POST" and (len(parts) == 2 or (len(parts) == 4 and parts[3] == "copy")))
        or (method == "PUT" and len(parts) == 3)
    )
    storage_lifecycle_route = parts[:2] == ["api", "storages"] and (
        (method == "POST" and len(parts) == 4 and parts[3] in {"enable", "disable"})
        or (method == "DELETE" and len(parts) == 3)
    )
    storage_submission_route = method == "GET" and parts == [
        "api",
        "operations",
        "storage-management",
        "submission",
    ]
    automation_definition_route = parts[:3] == [
        "api",
        "automation",
        "task-definitions",
    ]
    management_readiness_route = parts == ["api", "management", "readiness"]
    task_read_route = parts[:2] == ["api", "tasks"] and method == "GET"
    # The unified run inventory reads durable repository rows only: it
    # resolves no configuration, so a missing or unreadable current Active
    # must never hide historical runs.  Like the Task read it shares the
    # same durable basis, it skips the Active refresh entirely instead of
    # failing closed on a route that needs no binding.
    operations_runs_read_route = (
        len(parts) >= 3
        and parts[:2] == ["api", "operations"]
        and parts[2] in {"runs", "problem-items"}
        and method == "GET"
    )
    worker_route = parts[:2] == ["api", "workers"]
    resource_library_save_route = parts == ["api", "resource-libraries"] and method == "POST"
    if (
        not recognition_submission_route
        and not storage_form_route
        and not storage_submission_route
        and _is_management_only_setup(configuration_service, management_only)
        and _is_workflow_producing_route(method, parts)
        and not resource_library_save_route
    ):
        raise RuntimeConfigurationNotConfigured()
    binding = runtime.binding
    if (
        not configuration_route
        and not recognition_submission_route
        and not policy_submission_route
        and not storage_form_route
        and not storage_lifecycle_route
        and not storage_submission_route
        and not management_readiness_route
        and not automation_definition_route
        and not task_read_route
        and not worker_route
        and not operations_runs_read_route
    ):
        # A retired transfer read still reaches the normal permission and
        # not-found handling when Active is unavailable.
        retired_transfer_read = (
            method == "GET"
            and len(parts) == 6
            and parts[3:5] == ["files", "transfers"]
            and tuple(parts[:2])
            in {
                ("api", "resource-libraries"),
                ("api", "media-libraries"),
            }
        )
        if not retired_transfer_read:
            binding = runtime.refresh()
        else:
            try:
                binding = runtime.refresh()
            except Exception:
                binding = runtime.binding
    return ApiRoute(
        parts=parts,
        binding=binding,
        operations_projection=operations_projection,
        configuration=configuration_route,
        automation_definition=automation_definition_route,
        management_readiness=management_readiness_route,
        storage_form=storage_form_route,
        storage_lifecycle=storage_lifecycle_route,
    )


def _is_management_only_setup(
    configuration_service: ManagedConfigurationService | None, management_only: bool
) -> bool:
    if not management_only:
        return False
    if configuration_service is None:
        return True
    try:
        if configuration_service.active() is not None:
            return False
        return not configuration_service.has_managed_activation()
    except RuntimeSnapshotUnavailable:
        # A prior managed installation is a recovery/unavailable state;
        # the normal binding refresh will return that more specific error.
        return False


def _is_workflow_producing_route(method: str, parts: list[str]) -> bool:
    if method in {"GET", "HEAD", "OPTIONS"}:
        return False
    if parts[:2] == ["api", "configuration"]:
        return False
    if parts[:2] == ["api", "system"]:
        return False
    if parts == ["api", "management", "readiness"]:
        return False
    if tuple(parts[:2]) in {
        ("api", "tasks"),
        ("api", "resource-libraries"),
        ("api", "automation"),
        ("api", "files"),
        ("api", "recovery"),
    }:
        return True
    return False
