"""Automation definition commands, request reconciliation and Run once over HTTP."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.automation_run_once import (
    AutomationRunOnceError,
    AutomationRunOnceService,
)
from mediaflow.application.automation_workspace_commands import (
    AUTOMATION_DEFINITION_FORM_FIELDS,
    AutomationWorkspaceCommandService,
)
from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.domain.api_tokens import AuthenticatedApiToken
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationActivationConflict,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    RuntimeSnapshotUnavailable,
)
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

PublishSuccessor = Callable[
    [Callable[[ManagedConfigurationRevision], None]], ManagedConfigurationRevision
]


class AutomationCommandRoutes:
    """Adapt Automation requests to the existing publication and admission services."""

    def __init__(
        self,
        *,
        workspace: AutomationWorkspaceCommandService | None,
        managed: ManagedConfigurationService | None,
        configuration_objects: ConfigurationObjectService | None,
        run_once: AutomationRunOnceService | None,
        discovery: MediaDiscoveryService | None,
        apply_publication: Callable[[PublishSuccessor, str | None], ManagedConfigurationRevision],
    ) -> None:
        self._workspace = workspace
        self._managed = managed
        self._configuration_objects = configuration_objects
        self._run_once = run_once
        self._discovery = discovery
        self._apply_publication = apply_publication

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

    def definitions(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """Dispatch the Automation definition forms, commands and their readbacks."""

        if self._workspace is None or self._managed is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        base = ["api", "operations", "automation", "definitions"]
        if parts[:4] != base:
            return error_response(start_response, 404, "not_found", "route was not found")

        if parts == base:
            return self._definition_collection(method, environ, start_response, principal)
        if len(parts) == 5 and parts[4] == "schedule-preview":
            return self._schedule_preview(method, environ, start_response, principal)

        if len(parts) < 5:
            return error_response(start_response, 404, "not_found", "route was not found")
        definition_id = parts[4]

        if len(parts) == 5:
            return self._definition_resource(
                definition_id, method, environ, start_response, principal
            )

        if len(parts) == 6 and parts[5] == "publication-intent":
            require_permission(principal, ApiPermission.READ)
            if method != "POST":
                return error_response(
                    start_response,
                    405,
                    "method_not_allowed",
                    "POST required for exact reconciliation",
                )
            require_empty_query(environ, "publication reconciliation")
            document = read_json_object(environ)
            allowed = {
                "action",
                "object",
                "expectedRevisionId",
                "expectedVersion",
                "expectedDigest",
                "requestId",
            }
            required = allowed - {"requestId"}
            if not required <= set(document) or set(document).difference(allowed):
                raise ValueError(
                    "publication reconciliation requires the exact command and observed identity"
                )
            request_id = document.get("requestId")
            return self._read_definition_document(
                start_response,
                lambda: self._workspace.publication_intent(
                    definition_id,
                    actor=principal.principal_id,
                    action=document["action"],
                    candidate=document["object"],
                    expected_revision_id=document["expectedRevisionId"],
                    expected_version=document["expectedVersion"],
                    expected_digest=document["expectedDigest"],
                    request_id=request_id,
                ),
            )
        if len(parts) == 6 and parts[5] == "copy-candidate":
            if method != "GET":
                return error_response(
                    start_response, 405, "method_not_allowed", "GET required for a candidate read"
                )
            require_empty_query(environ, "automation definition copy candidate")
            require_permission(principal, ApiPermission.READ)
            return self._read_definition_document(
                start_response,
                lambda: self._workspace.copy_projection(definition_id),
            )
        if len(parts) == 6 and parts[5] == "copy-intent":
            if method != "GET":
                return error_response(
                    start_response,
                    405,
                    "method_not_allowed",
                    "GET required for copy-intent reconciliation",
                )
            require_permission(principal, ApiPermission.READ)
            # The reconciliation binds to the exact submitted intent: the
            # observed Active identity the lost Copy was submitted against.
            # Without the fence the read still resolves durable evidence, but a
            # later submission's copy is never named as this intent's result.
            query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if set(query).difference(
                {
                    "expectedRevisionId",
                    "expectedVersion",
                    "expectedDigest",
                    "candidateId",
                    "requestId",
                }
            ) or any(len(value) != 1 for value in query.values()):
                raise ValueError(
                    "automation definition copy intent accepts the observed Active identity "
                    "and submitted request identity query fields at most once each"
                )
            expected_revision_id = query.get("expectedRevisionId", [None])[0]
            expected_version = query.get("expectedVersion", [None])[0]
            expected_digest = query.get("expectedDigest", [None])[0]
            candidate_id = query.get("candidateId", [None])[0]
            request_id = query.get("requestId", [None])[0]
            if expected_version is not None:
                try:
                    expected_version = int(expected_version)
                except ValueError as error:
                    raise ValueError(
                        "automation definition copy intent expectedVersion must be an integer"
                    ) from error
            return self._read_definition_document(
                start_response,
                lambda: self._workspace.copy_intent(
                    definition_id,
                    actor=principal.principal_id,
                    expected_revision_id=expected_revision_id,
                    expected_version=expected_version,
                    expected_digest=expected_digest,
                    candidate_id=candidate_id,
                    request_id=request_id,
                ),
            )
        if len(parts) == 6 and parts[5] == "removal-intent":
            if method != "GET":
                return error_response(
                    start_response,
                    405,
                    "method_not_allowed",
                    "GET required for removal-intent reconciliation",
                )
            require_permission(principal, ApiPermission.READ)
            query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if set(query).difference(
                {"expectedRevisionId", "expectedVersion", "expectedDigest", "requestId"}
            ) or any(len(value) != 1 for value in query.values()):
                raise ValueError(
                    "automation definition removal intent accepts the observed Active "
                    "identity and submitted request identity query fields at most once each"
                )
            expected_revision_id = query.get("expectedRevisionId", [None])[0]
            expected_version = query.get("expectedVersion", [None])[0]
            expected_digest = query.get("expectedDigest", [None])[0]
            request_id = query.get("requestId", [None])[0]
            if expected_version is not None:
                try:
                    expected_version = int(expected_version)
                except ValueError as error:
                    raise ValueError(
                        "automation definition removal intent expectedVersion must be an integer"
                    ) from error
            return self._read_definition_document(
                start_response,
                lambda: self._workspace.removal_intent(
                    definition_id,
                    actor=principal.principal_id,
                    expected_revision_id=expected_revision_id,
                    expected_version=expected_version,
                    expected_digest=expected_digest,
                    request_id=request_id,
                ),
            )
        if len(parts) == 6 and parts[5] == "run-once":
            # Definition-bound Run once on the focused lifecycle base.  The
            # published definition itself supplies the ResourceLibrary, source
            # sub-scope and effective bound, so no file selection is sent.  One
            # explicit command admits a real organizing Task; the resident
            # Worker performs discovery, planning and execution.
            if method not in {"GET", "POST"}:
                return error_response(
                    start_response, 405, "method_not_allowed", "GET or POST required"
                )
            return self.run_once(definition_id, method, environ, start_response, principal)
        if (
            len(parts) == 7
            and parts[5] == "run-once"
            and parts[6]
            in {
                "cancel",
                "finalize",
            }
        ):
            if method != "POST":
                return error_response(start_response, 405, "method_not_allowed", "POST required")
            return self.run_once_detail(
                parts[4], parts[6], method, environ, start_response, principal
            )
        if len(parts) == 6 and parts[5] == "removal-impact":
            if method != "GET":
                return error_response(
                    start_response, 405, "method_not_allowed", "GET required for removal evidence"
                )
            require_empty_query(environ, "automation definition removal impact")
            require_permission(principal, ApiPermission.READ)
            return self._read_definition_document(
                start_response,
                lambda: self._workspace.removal_impact(definition_id),
            )
        if len(parts) == 6 and parts[5] in {"copy", "enable", "disable"}:
            if method != "POST":
                return error_response(
                    start_response,
                    405,
                    "method_not_allowed",
                    "POST required for a lifecycle command",
                )
            require_empty_query(environ, "automation definition lifecycle command")
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            document = read_json_object(environ)
            candidate = None
            request_id = None
            if parts[5] == "copy" and "object" in document:
                candidate = document.get("object")
                if not isinstance(candidate, dict):
                    raise ValueError("automation definition copy object must be a typed definition")
                document = {key: value for key, value in document.items() if key != "object"}
            if parts[5] == "copy" and "requestId" in document:
                request_id = document.get("requestId")
                document = {key: value for key, value in document.items() if key != "requestId"}
            authority = self._command_envelope(document, definition_id, object=False)[1]
            return self._publish(
                start_response,
                principal,
                object_id=definition_id,
                value=candidate,
                authority=authority,
                action=parts[5],
                request_id=request_id,
            )
        return error_response(start_response, 404, "not_found", "route was not found")

    def _definition_collection(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        if method == "GET":
            require_empty_query(environ, "automation definition form authority")
            require_permission(principal, ApiPermission.READ)
            return self._read_definition_document(
                start_response,
                lambda: self._workspace.form_authority(permissions=principal.permissions),
            )
        if method == "POST":
            require_empty_query(environ, "automation definition create")
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            document = read_json_object(environ)
            # The explicit optional enablement choice (V2-AUTO-013) rides
            # beside the typed candidate: omitting it stays disabled, and
            # anything but a strict boolean is refused before composition.
            enabled = document.get("enabled")
            if "enabled" in document and not isinstance(enabled, bool):
                raise ValueError("automation definition create enabled must be boolean")
            # The explicit request identity rides beside the candidate so
            # a lost reply can be reconciled against this exact command.
            request_id = document.get("requestId")
            if "requestId" in document:
                document = {key: value for key, value in document.items() if key != "requestId"}
            value, authority = self._command_envelope(document, None, allow_create_enabled=True)
            return self._publish(
                start_response,
                principal,
                object_id=None,
                value=value,
                authority=authority,
                action="create",
                enabled=enabled if isinstance(enabled, bool) else None,
                request_id=request_id,
            )
        return error_response(start_response, 405, "method_not_allowed", "GET or POST required")

    def _schedule_preview(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        if method != "POST":
            return error_response(
                start_response, 405, "method_not_allowed", "POST required for schedule preview"
            )
        require_empty_query(environ, "automation definition schedule preview")
        require_permission(principal, ApiPermission.READ)
        document = read_json_object(environ)
        if set(document) != {"candidate", "objectId"}:
            raise ValueError("automation schedule preview requires candidate and objectId only")
        candidate = document["candidate"]
        if not isinstance(candidate, dict):
            raise ValueError("automation schedule preview candidate must be an object")
        object_id = document["objectId"]
        if object_id is not None and (not isinstance(object_id, str) or not object_id.strip()):
            raise ValueError("automation schedule preview objectId must be text or null")
        return self._read_definition_document(
            start_response,
            lambda: self._workspace.schedule_preview(candidate, object_id=object_id),
        )

    def _definition_resource(
        self,
        definition_id: str,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        if method == "GET":
            require_empty_query(environ, "automation definition edit projection")
            require_permission(principal, ApiPermission.READ)
            return self._read_definition_document(
                start_response,
                lambda: self._workspace.edit_projection(definition_id),
            )
        if method == "PUT":
            require_empty_query(environ, "automation definition edit")
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            document = read_json_object(environ)
            request_id = document.get("requestId")
            if "requestId" in document:
                document = {key: value for key, value in document.items() if key != "requestId"}
            value, authority = self._command_envelope(document, definition_id)
            return self._publish(
                start_response,
                principal,
                object_id=definition_id,
                value=value,
                authority=authority,
                action="edit",
                request_id=request_id,
            )
        if method == "DELETE":
            require_empty_query(environ, "automation definition removal")
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            document = read_json_object(environ)
            allowed = {
                "expectedRevisionId",
                "expectedVersion",
                "expectedDigest",
                "reason",
                "requestId",
            }
            if set(document).difference(allowed):
                raise ValueError(
                    "automation definition removal accepts the observed Active identity, "
                    "an optional request identity and an optional reason only"
                )
            request_id = None
            if "requestId" in document:
                request_id = document.get("requestId")
                document = {key: value for key, value in document.items() if key != "requestId"}
            authority = self._command_envelope(document, definition_id, object=False)[1]
            reason = document.get("reason")
            if reason is not None and (not isinstance(reason, str) or len(reason) > 512):
                raise ValueError("automation definition removal reason must be bounded text")
            return self._publish(
                start_response,
                principal,
                object_id=definition_id,
                value=None,
                authority=authority,
                action="remove",
                reason=reason,
                request_id=request_id,
            )
        return error_response(
            start_response, 405, "method_not_allowed", "GET, PUT or DELETE required"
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

    def _read_definition_document(self, start_response: Callable, produce: Callable[[], dict]):
        try:
            return json_response(start_response, 200, produce())
        except LookupError as error:
            return error_response(
                start_response,
                404,
                "not_found",
                str(error),
                details={
                    "durableState": "active_unchanged",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "refresh the Active Automation inventory and choose an existing definition"
                    ),
                },
            )
        except RuntimeSnapshotUnavailable as error:
            return error_response(
                start_response,
                503,
                "configuration_unavailable",
                str(error),
                details={
                    "reason": error.reason,
                    "durableState": (
                        "no_active_configuration"
                        if error.reason == "active_missing"
                        else "managed_active_unavailable"
                    ),
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "complete first setup in Settings and activate a configuration, then "
                        "return to Automation"
                        if error.reason == "active_missing"
                        else "repair or replace the unavailable Active configuration, then refresh"
                    ),
                },
            )

    @staticmethod
    def _command_envelope(
        document: dict,
        object_id: str | None,
        *,
        object: bool = True,
        allow_create_enabled: bool = False,
    ) -> tuple[dict | None, tuple[str, int, str]]:
        """Validate the bounded command envelope before it reaches the application.

        Exactly the advertised fields are accepted: the typed definition for a
        Save and the observed Active identity for every command.  A missing or
        extra key is rejected rather than ignored, so a stale or partially-built
        browser request can never publish a different successor than the operator
        reviewed.  Only the create command may carry the explicit optional
        ``enabled`` choice; an edit publishes its enabled state through the
        typed definition itself.
        """

        fields = {"expectedRevisionId", "expectedVersion", "expectedDigest"}
        if object:
            fields.add("object")
        optional: frozenset[str] = frozenset({"enabled"}) if allow_create_enabled else frozenset()
        # The create command's ``enabled`` choice is explicitly optional; every
        # other advertised field must be present and no unadvertised key is
        # ever accepted.
        if not fields <= set(document) or not set(document) <= (fields | optional):
            raise ValueError(
                "automation definition command requires only the typed definition and the "
                "exact Active identity"
            )
        expected_revision_id = document["expectedRevisionId"]
        if not isinstance(expected_revision_id, str) or not expected_revision_id.strip():
            raise ValueError("expectedRevisionId must be a non-empty string")
        expected_digest = document["expectedDigest"]
        if not isinstance(expected_digest, str) or not expected_digest.strip():
            raise ValueError("expectedDigest must be a non-empty string")
        expected_version = document["expectedVersion"]
        if isinstance(expected_version, bool) or not isinstance(expected_version, int):
            raise ValueError("expectedVersion must be an integer")
        value = document.get("object") if object else None
        if object and not isinstance(value, dict):
            raise ValueError("automation definition command requires a typed definition")
        if object and set(value).difference(AUTOMATION_DEFINITION_FORM_FIELDS):
            raise ValueError("automation definition command contains an unsupported field")
        if object and object_id is not None:
            submitted = value.get("id")
            if submitted is not None and submitted != object_id:
                raise AutomationDefinitionSaveError(
                    "automation_definition_id_immutable",
                    "the definition ID is immutable; an edit may only address the definition "
                    "it opened",
                    status=400,
                    definition_id=object_id,
                    stage="compose",
                    durable_state="active_unchanged",
                    side_effects="none",
                    next_action="keep the definition ID and correct the editable fields instead",
                )
        return (value if object else None), (
            expected_revision_id,
            expected_version,
            expected_digest,
        )

    def _publish(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        *,
        object_id: str | None,
        value: dict | None,
        authority: tuple[str, int, str],
        action: str,
        reason: str | None = None,
        enabled: bool | None = None,
        request_id: str | None = None,
    ):
        """Publish one focused successor and keep an explicit refusal ownable.

        A save, copy or removal carries a browser request identity. Its explicit
        refusal is written to the same configuration audit ledger as a
        successful command, so a dropped refusal reply can be reconciled by
        that exact request instead of being reported as an unknown timeout.
        """

        try:
            return self._publish_checked(
                start_response,
                principal,
                object_id=object_id,
                value=value,
                authority=authority,
                action=action,
                reason=reason,
                enabled=enabled,
                request_id=request_id,
            )
        except (
            AutomationDefinitionSaveError,
            ConfigurationActivationConflict,
            ConfigurationVersionConflict,
        ) as error:
            if request_id is None or action not in {
                "create",
                "edit",
                "copy",
                "remove",
            }:
                raise
            failure, replacement = self._publication_refusal(
                error, object_id=object_id, action=action
            )
            try:
                self._workspace.record_publication_rejection(
                    actor=principal.principal_id,
                    action=action,
                    candidate=value,
                    object_id=object_id,
                    expected_revision_id=authority[0],
                    request_id=request_id,
                    failure=failure,
                )
            except Exception:
                pass
            if replacement is not None:
                raise replacement from error
            raise

    def _publication_refusal(
        self,
        error: Exception,
        *,
        object_id: str | None,
        action: str,
    ) -> tuple[dict[str, object], AutomationDefinitionSaveError | None]:
        """The bounded refusal document and a subject-removed replacement.

        A concurrency conflict is not uniform: when the winning Active no
        longer contains the card's target or copy source, the operator needs
        the removed fact instead of a generic stale-configuration conflict.
        """

        if isinstance(error, AutomationDefinitionSaveError):
            failure: dict[str, object] = {
                "code": error.code,
                "status": error.status,
                "details": dict(error.details),
            }
        elif isinstance(error, (ConfigurationActivationConflict, ConfigurationVersionConflict)):
            failure = {
                "code": "configuration_version_conflict",
                "status": 409,
                "details": {
                    "stage": "activate",
                    "durableState": getattr(error, "durable_state", None) or "active_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "reason": "configuration_updated",
                    **(
                        {"currentRevisionId": error.revision_id}
                        if getattr(error, "revision_id", None)
                        else {}
                    ),
                    **(
                        {"currentVersion": error.current_version}
                        if getattr(error, "current_version", None) is not None
                        else {}
                    ),
                },
            }
        else:
            raise error
        replacement = None
        if action in {"edit", "copy", "remove"} and object_id is not None:
            try:
                current = self._managed.active()
                present = current is not None and object_id in {
                    str(item.get("id"))
                    for item in self._configuration_objects._automation_definition_objects(
                        current.document
                    )
                }
            except Exception:
                present = True
            if not present:
                failure = {
                    "code": "automation_definition_not_found",
                    "status": 404,
                    "details": {
                        "stage": "activate",
                        "durableState": "active_preserved",
                        "sideEffects": "none",
                        "retrySafe": True,
                        "reason": "definition_removed",
                        "nextAction": (
                            "refresh the Active Automation inventory and choose an existing "
                            "definition"
                        ),
                    },
                }
                replacement = AutomationDefinitionSaveError(
                    "automation_definition_not_found",
                    "the observed Automation definition is no longer in the current Active "
                    "configuration; this command was not published",
                    status=404,
                    definition_id=object_id,
                    stage="activate",
                    durable_state="active_preserved",
                    side_effects="none",
                    retry_safe=True,
                    next_action=(
                        "refresh the Active Automation inventory and choose an existing definition"
                        if action != "remove"
                        else (
                            "refresh the Active Automation inventory; the definition is "
                            "already absent, so no removal is needed"
                        )
                    ),
                )
        return failure, replacement

    def _publish_checked(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        *,
        object_id: str | None,
        value: dict | None,
        authority: tuple[str, int, str],
        action: str,
        reason: str | None = None,
        enabled: bool | None = None,
        request_id: str | None = None,
    ):
        """Publish one exact focused successor and echo its durable truth."""

        before_ids: set[str] = set()
        if action == "copy":
            # A copy allocates its new identity inside the application service, so
            # the published successor is diffed against the observed Active.
            active_before = self._managed.active()
            if active_before is not None:
                before_ids = {
                    str(item.get("id"))
                    for item in self._configuration_objects._automation_definition_objects(
                        active_before.document
                    )
                }

        def publish_successor(
            before_publish: Callable[[ManagedConfigurationRevision], None],
        ) -> ManagedConfigurationRevision:
            expected_revision_id, expected_version, expected_digest = authority
            actor = principal.principal_id
            if action == "remove":
                return self._workspace.remove_object(
                    str(object_id),
                    actor=actor,
                    expected_revision_id=expected_revision_id,
                    expected_version=expected_version,
                    expected_digest=expected_digest,
                    before_publish=before_publish,
                    reason=reason,
                    request_id=request_id,
                )
            if action in {"enable", "disable"}:
                return self._workspace.set_enabled(
                    str(object_id),
                    enabled=action == "enable",
                    actor=actor,
                    expected_revision_id=expected_revision_id,
                    expected_version=expected_version,
                    expected_digest=expected_digest,
                    before_publish=before_publish,
                )
            if action == "copy":
                return self._workspace.copy_object(
                    str(object_id),
                    actor=actor,
                    expected_revision_id=expected_revision_id,
                    expected_version=expected_version,
                    expected_digest=expected_digest,
                    candidate=value,
                    request_id=request_id,
                    before_publish=before_publish,
                )
            assert value is not None
            return self._workspace.save_object(
                value,
                actor=actor,
                expected_revision_id=expected_revision_id,
                expected_version=expected_version,
                expected_digest=expected_digest,
                object_id=object_id,
                enabled=enabled if action == "create" else None,
                request_id=request_id,
                before_publish=before_publish,
            )

        revision = self._apply_publication(publish_successor, object_id)

        subject_id = object_id
        if subject_id is None and isinstance(value, dict):
            candidate_id = value.get("id")
            if isinstance(candidate_id, str):
                subject_id = candidate_id
        if action == "copy":
            # A copy allocates its new identity inside the application service, so
            # resolve it as the definition the publication added.
            published_ids = [
                str(item.get("id"))
                for item in self._configuration_objects._automation_definition_objects(
                    revision.document
                )
            ]
            added = [item for item in published_ids if item not in before_ids]
            subject_id = added[0] if len(added) == 1 else None
        return self._publication_response(start_response, revision, subject_id, action=action)

    def _publication_response(
        self,
        start_response: Callable,
        revision,
        subject_id: str | None,
        *,
        action: str,
    ):
        """One bounded publication document so the page can refresh from truth."""

        published = self._configuration_objects._automation_definition_objects(revision.document)
        item = next(
            (value for value in published if str(value.get("id")) == str(subject_id)),
            None,
        )
        if action != "remove" and item is None:
            # Publication succeeded but the intended definition is absent from the
            # new Active: that is a truth the operator must see, never a silent
            # success and never an automatic replay.
            raise AutomationDefinitionSaveError(
                "automation_definition_runtime_failed",
                "the successor was published but does not contain the intended definition; "
                "verify the current Active Automation inventory",
                status=503,
                definition_id=subject_id,
                stage="activate",
                durable_state="successor_published",
                side_effects="configuration_only",
                retry_safe=False,
                next_action="refresh the Active Automation inventory and verify the definitions",
            )
        if action == "remove" and item is not None:
            raise AutomationDefinitionSaveError(
                "automation_definition_runtime_failed",
                "the successor was published but still contains the definition; verify current "
                "Active",
                status=503,
                definition_id=subject_id,
                stage="activate",
                durable_state="successor_published",
                side_effects="configuration_only",
                retry_safe=False,
                next_action="refresh the Active Automation inventory and verify the definitions",
            )
        return json_response(
            start_response,
            200,
            {
                "action": action,
                "definition": item,
                "removed": {"id": subject_id} if action == "remove" else None,
                # The next command fences on the exact successor identity, so the
                # published revision's digest is part of this readback document.
                "active": {
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "revisionSequence": revision.revision_sequence or revision.version,
                    "status": revision.status.value,
                    "digest": revision.digest,
                },
                "configuration": {
                    "authority": "MANAGED",
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "digest": revision.digest,
                },
                "sideEffects": "configuration_only",
                "nextAction": (
                    "refresh the Active Automation inventory; the published successor is the "
                    "configuration runtime consumes"
                ),
            },
        )
