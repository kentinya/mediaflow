"""HTTP reads for resident Worker inventory and readiness."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.automation import ProcessingWorkerService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.automation import WorkerReadiness
from mediaflow.domain.manual_safety import redact_manual_value
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.pagination import parse_bounded_limit


class WorkerRoutes:
    def __init__(
        self,
        worker_service: ProcessingWorkerService | None,
        configuration_service: ManagedConfigurationService | None,
    ) -> None:
        self._worker_service = worker_service
        self._configuration_service = configuration_service

    def dispatch(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        *,
        readiness: bool,
        bounded: bool,
        fallback_snapshot_id: str | None,
        fallback_snapshot_digest: str | None,
    ) -> list[bytes]:
        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        limit = 50
        if readiness:
            require_empty_query(environ, "worker readiness")
        else:
            limit = parse_bounded_limit(
                parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True).get(
                    "limit", ["50"]
                )[0],
                "worker",
            )
        require_permission(principal, ApiPermission.READ)
        service = self._worker_service
        if service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "processing worker service is unavailable",
            )
        if readiness:
            document = self._worker_readiness_document(
                service, fallback_snapshot_id, fallback_snapshot_digest, bounded=bounded
            )
        else:
            document = self._workers_document(service, limit=limit, bounded=bounded)
        return json_response(start_response, 200, document)

    def _worker_readiness_document(
        self,
        service: ProcessingWorkerService,
        active_snapshot_id: str | None,
        active_snapshot_digest: str | None,
        *,
        bounded: bool = False,
    ) -> dict[str, object]:
        """Worker readiness document (GET /api/workers/readiness).

        The bounded Operations projection keeps the readiness identity and the
        Operator-facing next action but not the Active snapshot digest, which is
        a fingerprint value.
        """
        # Readiness describes the resident process and command consumers.  It
        # must remain observable while current Active is unavailable because
        # already-admitted transfers may still execute their immutable pins.
        if self._configuration_service is not None:
            try:
                active = self._configuration_service.active()
            except Exception:
                active = None
            if active is None:
                active_snapshot_id = None
                active_snapshot_digest = None
            else:
                active_snapshot_id = active.revision_id
                active_snapshot_digest = active.digest
        readiness = service.evaluate_readiness(
            active_snapshot_id=active_snapshot_id,
            active_snapshot_digest=active_snapshot_digest,
        )
        document = {
            "ready": readiness.get("ready", False),
            "condition": readiness.get("condition", WorkerReadiness.NO_WORKER.value),
            "category": readiness.get("condition", None) if not readiness.get("ready") else None,
            "durableState": readiness.get("durableState", ""),
            "sideEffects": readiness.get("sideEffects", "none"),
            "retrySafe": readiness.get("retrySafe", True),
            "nextAction": readiness.get("nextAction", ""),
            "activeWorkersCount": readiness.get("liveWorkers", 0),
            "activeSnapshotId": active_snapshot_id,
            "expectedRuntimeSchemaVersion": readiness.get("expectedSchemaVersion"),
            "processAlive": True,
            "baseReadiness": {
                "ready": readiness.get("liveWorkers", 0) > 0
                and readiness.get("condition") != WorkerReadiness.SCHEMA_MISMATCH.value,
                "registered": readiness.get("totalWorkers", 0) > 0,
                "liveWorkers": readiness.get("liveWorkers", 0),
                "condition": readiness.get("condition"),
            },
            "currentActiveAvailable": active_snapshot_id is not None,
        }
        if not bounded:
            document["activeSnapshotDigest"] = active_snapshot_digest
        return redact_manual_value(document)

    def _workers_document(
        self,
        service: ProcessingWorkerService,
        limit: int,
        *,
        bounded: bool = False,
    ) -> dict[str, object]:
        """Workers list document (GET /api/workers)."""
        workers = service.list_workers()
        # Apply limit to the list (repository list_workers returns all, we slice)
        limited_workers = workers[:limit]
        return {
            "workers": [
                self._worker_document(worker, bounded=bounded) for worker in limited_workers
            ],
            "count": len(workers),
        }

    @staticmethod
    def _worker_document(worker, *, bounded: bool = False) -> dict[str, object]:
        document: dict[str, object] = {
            "worker_id": worker.worker_id,
            "label": worker.label,
            "registered_at": worker.registered_at.isoformat(),
            "last_heartbeat_at": worker.last_heartbeat_at.isoformat(),
            "heartbeat_interval_seconds": worker.heartbeat_interval_seconds,
            "supported_commands": list(worker.supported_commands),
            "configuration_snapshot_id": worker.configuration_snapshot_id,
            "runtime_schema_version": worker.runtime_schema_version,
            "status": worker.status.value,
        }
        if not bounded:
            # The digest is a fingerprint value and stays out of the Operations
            # projection only; the administrative compatibility document keeps it.
            document["configuration_snapshot_digest"] = worker.configuration_snapshot_digest
        return redact_manual_value(document)
