"""Shared operator-facing response fields for the HTTP interface."""

from __future__ import annotations

from dataclasses import asdict
from datetime import datetime
from enum import Enum

from mediaflow.application.operations_lifecycle import (
    TaskLifecycleService,
    bounded_identity_path,
    task_lifecycle_document,
)
from mediaflow.domain.failure import failure_document
from mediaflow.domain.manual_safety import redact_manual_value
from mediaflow.domain.operations_run import DISCOVERY_COMMAND_LABEL, known_command_label
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal


def operations_run_document(overview) -> dict[str, object]:
    """One bounded, secret-free inventory/overview run document.

    The raw scope path is never published: only the bounded relative
    scope identity survives redaction, and an unknown legacy command gets
    an honest ``recognizedCommand: false`` label rather than a guessed
    business meaning.
    """

    command = overview.command
    label = known_command_label(command) if command else None
    if overview.run_kind == "discovery":
        # A bounded discovery carries no Task command family; its bounded
        # business label is the discovery kind label the inventory
        # derives from its own durable record.
        label = DISCOVERY_COMMAND_LABEL
    document: dict[str, object] = {
        "run_kind": overview.run_kind,
        "run_id": overview.run_id,
        "command": command,
        "command_label": label,
        "recognized_command": overview.recognized_command and label is not None,
        "status": overview.status.value,
        "trigger": overview.trigger.value,
        "created_at": overview.created_at.isoformat(),
        "updated_at": overview.updated_at.isoformat(),
        "task_id": overview.task_id,
        "schedule_id": overview.schedule_id,
        "definition_id": overview.definition_id,
        "source_scope": bounded_identity_path(overview.source_scope),
        "target_scope": bounded_identity_path(overview.target_scope),
        "library_kind": overview.library_kind.value if overview.library_kind else None,
        "total_items": overview.total_items,
        "completed_items": overview.completed_items,
        "failed_items": overview.failed_items,
        "processed_items": overview.processed_items,
        # Retain the status and evidence counters for existing consumers.
        # The result card and ended list use the separate formal counts.
        "success_items": overview.success_items,
        "partial_items": overview.partial_items,
        "uncertain_effect_items": overview.uncertain_effect_items,
        "missing_result_items": overview.missing_result_items,
        "current_stage": overview.current_stage,
        "attention": overview.attention,
        "problem_types": list(overview.problem_types),
        "recovered_completion": overview.recovered_completion,
        "problem_file_counts": dict(overview.problem_file_counts),
        "attention_reason": overview.attention_reason,
        "attention_failure_category": overview.attention_failure_category,
        "attention_failure_next_action": overview.attention_failure_next_action,
        "configuration_snapshot_id": overview.configuration_snapshot_id,
        "worker_id": overview.worker_id,
        # The durable *manual* definition origin of a deliberate Run once,
        # or absent for an ordinary Files/CLI run.  It is admission-written
        # immutable evidence, so Automation history and Operations can reach
        # the same durable execution without a dummy Job or a read-time
        # guess from today's Active configuration.
        "manualDefinitionOrigin": (
            {
                "kind": overview.origin_kind or "definition-run-once",
                "definitionId": overview.origin_definition_id,
                "definitionName": overview.origin_definition_name,
            }
            if overview.origin_definition_id
            else None
        ),
        "sideEffects": "none",
    }
    return redact_manual_value(document)


def permission_unavailable_reason(
    permitted: bool, permission: ApiPermission, message: str
) -> str | None:
    if permitted:
        return None
    return f"{message} (required permission: {permission.value})"


def active_configuration_document(active) -> dict | None:
    """The exact immutable Active identity, without its digest evidence."""

    if active is None:
        return None
    return {
        "revisionId": active.revision_id,
        "version": active.version,
        "revisionSequence": active.revision_sequence,
        "status": active.status.value,
    }


def task_lifecycle_for_principal(
    service: TaskLifecycleService,
    task,
    principal: ResolvedApiPrincipal,
    *,
    results=(),
    results_complete: bool = True,
) -> dict[str, object]:
    """Project the lifecycle controls for one exact Task and principal."""

    return redact_manual_value(
        task_lifecycle_document(
            task,
            tuple(results),
            permissions=principal.permissions,
            execution=service.execution_context(task),
            results_complete=results_complete,
        )
    )


def operator_record_value(value):
    """Serialize durable record values for the HTTP interface."""

    if hasattr(value, "__dataclass_fields__"):
        document = {
            key: operator_record_value(item)
            for key, item in asdict(value).items()
            if key not in {"claim_token", "scope_path"}
        }
        explanation = failure_document(document.get("error"))
        if explanation is not None:
            document["failureExplanation"] = explanation
        return document
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, tuple):
        return [operator_record_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): operator_record_value(item) for key, item in value.items()}
    return value
