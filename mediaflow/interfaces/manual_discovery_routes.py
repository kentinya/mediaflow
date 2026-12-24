"""HTTP routes for Files organizing preparation and its durable readback."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from urllib.parse import parse_qs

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
from mediaflow.interfaces.manual_discovery_documents import ManualDiscoveryDocuments


class ManualDiscoveryRoutes:
    def __init__(
        self, discovery: MediaDiscoveryService | None, documents: ManualDiscoveryDocuments
    ) -> None:
        self._media_discovery = discovery
        self._documents = documents

    def dispatch(
        self,
        path: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes] | None:
        if method == "GET":
            if not path:
                return self._list(environ, start_response, principal)
            if len(path) == 1:
                return self._detail(environ, start_response, principal, path[0])
        if method == "POST" and len(path) == 2:
            discovery_id, action = path
            if action == "cancel":
                return self._cancel(environ, start_response, principal, discovery_id)
            if action == "finalize":
                return self._finalize(environ, start_response, principal, discovery_id)
            if action == "analyze":
                return self._analyze(environ, start_response, principal, discovery_id)
        return None

    def _list(
        self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        # The bounded operator list of this principal's own admitted
        # discoveries.  It never publishes a claim token, a configuration
        # digest or a raw Storage path.
        require_permission(principal, ApiPermission.READ)
        require_empty_query(environ, "operations organize discoveries")
        service = self._media_discovery
        if service is None:
            return discovery_unavailable(start_response)
        values = service.list(actor=principal.principal_id, limit=50)
        return json_response(
            start_response,
            200,
            {
                "journey": "discovery",
                "items": [
                    self._documents.discovery(value, principal, include_sources=False)
                    for value in values
                ],
                "total": len(values),
                "limit": 50,
                "sideEffects": "none",
            },
        )

    def _detail(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        discovery_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        # The detail read optionally names the caller's own admission request
        # identity, so a request that converged on this same durable work can
        # read back *its own* admitted/existing/refused result instead of the
        # first request's evidence.
        query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if not query:
            request_id = None
        elif set(query) == {"requestId"} and len(query["requestId"]) == 1:
            request_id = query["requestId"][0]
        else:
            raise ValueError(
                "operations organize discovery detail accepts only one optional requestId"
            )
        service = self._media_discovery
        if service is None:
            return discovery_unavailable(start_response)
        try:
            value = service.get(discovery_id)
        except DiscoveryError as error:
            return discovery_step_error(start_response, error)
        return json_response(
            start_response,
            200,
            self._documents.discovery(value, principal, requested_by=request_id),
        )

    def _cancel(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        discovery_id: str,
    ) -> list[bytes]:
        # Cooperative, versioned control.  Cancellation records a request
        # the resident Worker honours at its next safe boundary; it never
        # grants execution authority and never interrupts an in-flight
        # provider call.
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        require_empty_query(environ, "operations organize discovery control")
        service = self._media_discovery
        if service is None:
            return discovery_unavailable(start_response)
        document = read_json_object(environ)
        if set(document) != {"expectedVersion"}:
            raise ValueError("operations organize discovery control requires only expectedVersion")
        try:
            value = service.request_cancel(
                discovery_id,
                actor=principal.principal_id,
                expected_version=document["expectedVersion"],
            )
        except DiscoveryError as error:
            return discovery_step_error(start_response, error)
        return json_response(start_response, 200, self._documents.discovery(value, principal))

    def _finalize(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        discovery_id: str,
    ) -> list[bytes]:
        # Freeze the durable discovered source list and hand it to the
        # existing manual intent admission.  The resulting intent still
        # requires a separate exact Preview and an explicitly confirmed
        # execution; discovery itself never grants mutation authority.
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        require_empty_query(environ, "operations organize discovery finalize")
        service = self._media_discovery
        if service is None:
            return discovery_unavailable(start_response)
        document = read_json_object(environ)
        if set(document) != {"expectedVersion"}:
            raise ValueError("operations organize discovery finalize requires only expectedVersion")
        try:
            value = service.finalize(
                discovery_id,
                actor=principal.principal_id,
                expected_version=document["expectedVersion"],
            )
        except DiscoveryError as error:
            return discovery_step_error(start_response, error)
        return json_response(start_response, 201, self._documents.discovery(value, principal))

    def _analyze(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        discovery_id: str,
    ) -> list[bytes]:
        # Re-enter the durable analysis stage after an operator correction
        # on the linked intent.  This records one versioned request only;
        # the resident Worker re-runs the complete zero-mutation analysis
        # under the same pinned configuration and links a new exact
        # Preview.  It grants no execution authority.
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        require_empty_query(environ, "operations organize discovery analysis")
        service = self._media_discovery
        if service is None:
            return discovery_unavailable(start_response)
        document = read_json_object(environ)
        if set(document) != {"expectedVersion"}:
            raise ValueError("operations organize discovery analysis requires only expectedVersion")
        try:
            value = service.request_analysis(
                discovery_id,
                actor=principal.principal_id,
                expected_version=document["expectedVersion"],
                api_token_id=principal.token_id
                if isinstance(principal, AuthenticatedApiToken)
                else None,
                additional_token_permissions=(ApiPermission.MANAGE_MANUAL_ORGANIZE,),
            )
        except DiscoveryError as error:
            return discovery_step_error(start_response, error)
        return json_response(start_response, 200, self._documents.discovery(value, principal))

    def list_files_work(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        resource_library_id: str,
    ) -> list[bytes]:
        # Files' own durable readback of its organizing work for this library.
        # It replaces the removed Task Center discovery section: the operator can
        # reopen several known runs (and a lost admission by its exact request
        # identity) long after they left any recent-N window, without any page
        # visit creating work.  Principal-bound, library-scoped and cursor-paged.
        require_permission(principal, ApiPermission.READ)
        service = self._media_discovery
        if service is None:
            return discovery_unavailable(start_response)
        query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(query) - {"limit", "before", "requestId"}:
            raise ValueError("Files organize work accepts only limit, before and requestId")
        limit = 25
        if "limit" in query:
            if len(query["limit"]) != 1 or not query["limit"][0].isdigit():
                raise ValueError("Files organize work limit is invalid")
            limit = int(query["limit"][0])
        boundary = None
        if "before" in query:
            if len(query["before"]) != 1:
                raise ValueError("Files organize work cursor is invalid")
            cursor_at, _, cursor_id = query["before"][0].partition("|")
            if not cursor_id:
                raise ValueError("Files organize work cursor is invalid")
            try:
                boundary = (datetime.fromisoformat(cursor_at), cursor_id)
            except ValueError as error:
                raise ValueError("Files organize work cursor is invalid") from error
        request_ids = query.get("requestId", [])
        if len(request_ids) > 1:
            raise ValueError("Files organize work accepts only one requestId")
        work = self._documents.files_work(
            principal,
            resource_library_id=resource_library_id,
            limit=limit,
            before=boundary,
            request_id=(request_ids[0] if len(request_ids) == 1 else None),
        )
        return json_response(
            start_response,
            200,
            {
                "journey": "files-organize-work",
                "resourceLibraryId": resource_library_id,
                "items": work["items"],
                "total": len(work["items"]),
                "nextBefore": work["nextBefore"],
                "sideEffects": "none",
                "zeroMutation": True,
            },
        )

    def admit_files(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        resource_library_id: str,
    ) -> list[bytes]:
        # RO-6 folder/mixed-selection discovery admission.  The browser
        # submits only the enabled ResourceLibrary identity and exact
        # ResourceLibrary-relative folder/file paths; the backend resolves
        # real entry types, the pinned immutable Active revision, the
        # Storage adapter and every concrete budget, then returns promptly
        # with one durable discovery record.  This request enumerates no
        # directory, calls no Provider and mutates nothing.
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        require_empty_query(environ, "Files discovery admission")
        discovery_service = self._media_discovery
        if discovery_service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "bounded folder discovery is unavailable",
                details={
                    "durableState": "no_discovery_created",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "restore a valid Active runtime and discovery services, then "
                        "resubmit the same bounded selection"
                    ),
                },
            )
        document = read_json_object(environ)
        # ``requestId`` is the caller's own identity for this exact
        # admission request.  The backend resolves the immutable Active pin
        # here, at admission time, so a browser that rendered an older pin
        # cannot prove which admission its POST became; the caller's own
        # identifier can, and it is echoed durably for a lost-response
        # readback.  It is optional so an existing client keeps working.
        if not isinstance(document, dict) or set(document) not in (
            {"paths"},
            {"paths", "requestId"},
            {"paths", "autoPrepare"},
            {"paths", "requestId", "autoPrepare"},
        ):
            raise ValueError("Files discovery admission accepts only bounded relative paths")
        if not isinstance(document["paths"], list):
            raise ValueError("Files discovery admission paths must be an array")
        auto_prepare = document.get("autoPrepare", False)
        if not isinstance(auto_prepare, bool):
            raise ValueError("Files discovery autoPrepare flag must be boolean")
        try:
            discovery = discovery_service.admit(
                resource_library_id=resource_library_id,
                relative_paths=document["paths"],
                actor=principal.principal_id,
                admission_request_id=document.get("requestId"),
                auto_prepare=auto_prepare,
            )
        except DiscoveryError as error:
            return discovery_step_error(start_response, error)
        return json_response(
            start_response,
            202,
            self._documents.discovery(
                discovery,
                principal,
                requested_by=(
                    document.get("requestId")
                    if isinstance(document.get("requestId"), str)
                    else None
                ),
            ),
        )
