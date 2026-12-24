"""HTTP routes for definition-bound Run once admission and durable run controls."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.automation_run_once import (
    AutomationRunOnceError,
    AutomationRunOnceService,
)
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.domain.api_tokens import AuthenticatedApiToken
from mediaflow.domain.media_discovery import DiscoveryError
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.discovery_responses import discovery_step_error, discovery_unavailable


class AutomationRunOnceRoutes:
    def __init__(
        self,
        run_once: AutomationRunOnceService | None,
        discovery: MediaDiscoveryService | None,
    ) -> None:
        self._run_once = run_once
        self._discovery = discovery

    def list_runs(self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal):
        # The bounded list of this principal's own definition-bound Run
        # once admissions, so a reload or reconnect restores every durable
        # run without re-walking sources.
        require_permission(principal, ApiPermission.READ)
        require_empty_query(environ, "automation Run once list")
        service = self._run_once
        if service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "definition Run once is unavailable",
            )
        values = service.list(actor=principal.principal_id, limit=50)
        items = []
        for value in values:
            if getattr(value, "definition_origin", None) is None and not getattr(
                value, "run_once", False
            ):
                continue
            items.append(service.document(value))
        return json_response(
            start_response,
            200,
            {
                "journey": "automation-run-once",
                "items": items,
                "total": len(items),
                "limit": 50,
                "sideEffects": "none",
            },
        )

    def run_once(
        self,
        definition_id: str,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """Definition-bound Run once: prompt durable admission and readback.

        The published definition itself supplies the ResourceLibrary, source
        sub-scope and effective bound, so the operator never re-selects files.
        One explicit POST atomically admits the pinned organizing Task/Job and
        returns its durable identity promptly; the resident Processing Worker
        performs discovery, stability, planning and execution.  No separate
        execution authority or second initial confirmation is required.
        """

        service = self._run_once
        if service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "definition Run once is unavailable",
                details={
                    "durableState": "no_work_started",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "restore the bounded discovery service and retry Run once",
                },
            )
        if method == "GET":
            # Reconcile one lost Run-once response by the *client's own* request
            # identity.  The request id is generated before the POST, so it
            # identifies the actual admission however the Active pin changed
            # while the response was in flight; it is principal-scoped and never
            # guesses from a latest/list window.
            require_permission(principal, ApiPermission.READ)
            query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if set(query) != {"admissionRequestId"} or len(query["admissionRequestId"]) != 1:
                raise ValueError(
                    "automation Run once reconciliation requires one admissionRequestId"
                )
            request_id = query["admissionRequestId"][0]
            execution = service.find_execution(principal.principal_id, request_id)
            if execution is not None:
                if execution.definition_id != definition_id:
                    return error_response(
                        start_response,
                        404,
                        "run_once_request_not_found",
                        "request not found for this definition",
                    )
                return json_response(start_response, 200, service.document(execution))
            discovery_service = self._discovery
            finder = (
                getattr(discovery_service, "find_by_request_id", None)
                if discovery_service is not None
                else None
            )
            if not callable(finder):
                return error_response(
                    start_response,
                    503,
                    "service_unavailable",
                    "Run-once request reconciliation is unavailable",
                )
            try:
                discovery = finder(actor=principal.principal_id, admission_request_id=request_id)
            except DiscoveryError as error:
                return discovery_step_error(start_response, error)
            if discovery is None or discovery.definition_origin is None:
                # A proved absence is a bounded 404, never a fabricated run.
                bearer = isinstance(principal, AuthenticatedApiToken)
                return error_response(
                    start_response,
                    404,
                    "run_once_request_not_found",
                    "no Run once was admitted for this request identity",
                    details={
                        "durableState": "unknown",
                        "sideEffects": "none",
                        "retrySafe": not bearer,
                        "nextAction": (
                            "check Automation execution records for the original run"
                            if bearer
                            else "the response was lost before admission was proved; reload the "
                            "definition and start Run once again with a new request identity"
                        ),
                    },
                )
            return json_response(start_response, 200, service.document(discovery))
        if method == "POST":
            require_permission(principal, ApiPermission.EXECUTE_MANUAL_ORGANIZE)
            require_empty_query(environ, "automation definition Run once")
            document = read_json_object(environ)
            allowed = {
                "admissionRequestId",
                "expectedDefinitionFingerprint",
                "expectedRevisionId",
                "expectedRevisionVersion",
                "expectedRevisionDigest",
            }
            if set(document).difference(allowed):
                raise ValueError(
                    "automation definition Run once accepts only an optional admissionRequestId "
                    "and the observed definition/configuration fence"
                )
            request_id = document.get("admissionRequestId")
            if request_id is not None and (
                not isinstance(request_id, str) or not request_id.strip()
            ):
                raise ValueError(
                    "automation definition Run once admissionRequestId must be text or null"
                )
            fingerprint = document.get("expectedDefinitionFingerprint")
            if fingerprint is not None and (
                not isinstance(fingerprint, str) or not fingerprint.strip()
            ):
                raise ValueError(
                    "automation definition Run once expectedDefinitionFingerprint must be "
                    "text or null"
                )
            revision_id = document.get("expectedRevisionId")
            if revision_id is not None and (
                not isinstance(revision_id, str) or not revision_id.strip()
            ):
                raise ValueError(
                    "automation definition Run once expectedRevisionId must be text or null"
                )
            revision_version = document.get("expectedRevisionVersion")
            if revision_version is not None and (
                isinstance(revision_version, bool) or not isinstance(revision_version, int)
            ):
                raise ValueError(
                    "automation definition Run once expectedRevisionVersion must be an "
                    "integer or null"
                )
            revision_digest = document.get("expectedRevisionDigest")
            if revision_digest is not None and (
                not isinstance(revision_digest, str) or not revision_digest.strip()
            ):
                raise ValueError(
                    "automation definition Run once expectedRevisionDigest must be text or null"
                )
            try:
                discovery = service.admit_execution(
                    definition_id,
                    actor=principal.principal_id,
                    **({"api_token": True} if isinstance(principal, AuthenticatedApiToken) else {}),
                    admission_request_id=request_id,
                    expected_definition_fingerprint=fingerprint,
                    expected_revision_id=revision_id,
                    expected_revision_version=revision_version,
                    expected_revision_digest=revision_digest,
                )
                return json_response(start_response, 202, service.document(discovery))
            except (AutomationRunOnceError, DiscoveryError) as error:
                return discovery_step_error(start_response, error)
        require_permission(principal, ApiPermission.READ)
        require_empty_query(environ, "automation definition Run once detail")
        try:
            discovery = service.get(definition_id)
            return json_response(start_response, 200, service.document(discovery))
        except (AutomationRunOnceError, DiscoveryError) as error:
            return discovery_step_error(start_response, error)

    def run_once_detail(
        self,
        discovery_id: str,
        action: str | None,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """Read, control or freeze one durable definition-bound Run once.

        The durable identity is the discovery id the admission returned, so a
        reload or reconnect restores the same run without re-walking sources.
        Freezing produces the exact zero-mutation Preview and still creates no
        execution authority.
        """

        service = self._run_once
        if service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "definition Run once is unavailable",
                details={
                    "durableState": "no_work_started",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "restore the bounded discovery service and retry Run once",
                },
            )
        discovery_service = self._discovery
        if action is None and method == "GET":
            require_permission(principal, ApiPermission.READ)
            require_empty_query(environ, "automation Run once detail")
            try:
                discovery = service.get(discovery_id)
                return json_response(start_response, 200, service.document(discovery))
            except (AutomationRunOnceError, DiscoveryError) as error:
                return discovery_step_error(start_response, error)
        if action == "cancel" and method == "POST":
            # Cancellation keeps its cooperative boundary.
            require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
            require_empty_query(environ, "automation Run once control")
            if discovery_service is None:
                return discovery_unavailable(start_response)
            document = read_json_object(environ)
            if set(document) != {"expectedVersion"}:
                raise ValueError("automation Run once control requires only expectedVersion")
            try:
                value = discovery_service.request_cancel(
                    discovery_id,
                    actor=principal.principal_id,
                    expected_version=document["expectedVersion"],
                )
                return json_response(start_response, 200, service.document(value))
            except (AutomationRunOnceError, DiscoveryError) as error:
                return discovery_step_error(start_response, error)
        if action == "finalize" and method == "POST":
            # Freeze the complete bounded manifest and enter the durable shared
            # analysis stage: the resident Worker produces the exact zero-mutation
            # plan on this same run and links it here.  A budget/safety-limited
            # walk is refused here rather than executed as a truncated prefix.
            require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
            require_empty_query(environ, "automation Run once finalize")
            document = read_json_object(environ)
            if set(document) != {"expectedVersion"}:
                raise ValueError("automation Run once finalize requires only expectedVersion")
            try:
                frozen, _preview = service.finalize(
                    discovery_id,
                    actor=principal.principal_id,
                    expected_version=document["expectedVersion"],
                )
            except (AutomationRunOnceError, DiscoveryError) as error:
                return discovery_step_error(start_response, error)
            payload = service.document(frozen)
            payload["intentId"] = frozen.intent_id
            # The exact plan is durable work of this same run: the response names
            # the analyzing stage and the plain run read (a reload, reconnect or
            # restart) restores the plan identity once the Worker links it.  No
            # plan, analysis identity or execution authority is created inline.
            payload["previewId"] = None
            payload["previewPath"] = None
            payload["analysisId"] = None
            payload["analysisPath"] = None
            return json_response(start_response, 201, payload)
        return error_response(start_response, 404, "not_found", "route was not found")
