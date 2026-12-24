"""HTTP routes for manual organizing intents, exact plans and execution."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.manual_organize import ManualOrganizeIntentService
from mediaflow.application.manual_organize_execution import ManualOrganizeExecutionService
from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
from mediaflow.application.manual_recovery_continuation import ManualRecoveryContinuationService
from mediaflow.application.media_discovery import MediaDiscoveryService
from mediaflow.application.operations_lifecycle import manual_step_error_document
from mediaflow.domain.api_tokens import AuthenticatedApiToken
from mediaflow.domain.manual_execution import ManualExecutionError, ManualExecutionStatus
from mediaflow.domain.manual_organize import ManualIntentError
from mediaflow.domain.manual_organize_preview import ManualPreviewError
from mediaflow.domain.media_discovery import DiscoveryError
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.discovery_responses import discovery_step_error
from mediaflow.interfaces.manual_organize_documents import ManualOrganizeDocuments
from mediaflow.interfaces.pagination import parse_bounded_limit


class ManualOrganizeRoutes:
    def __init__(
        self,
        *,
        intents: ManualOrganizeIntentService | None,
        previews: ManualOrganizePreviewService | None,
        executions: ManualOrganizeExecutionService | None,
        recovery: ManualRecoveryContinuationService | None,
        discovery: MediaDiscoveryService | None,
        documents: ManualOrganizeDocuments,
    ) -> None:
        self._manual_intents = intents
        self._manual_previews = previews
        self._manual_execution = executions
        self._manual_recovery = recovery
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
            if path == ["executions"]:
                return self._executions(environ, start_response, principal)
            if len(path) == 2:
                family, identity = path
                if family == "intents":
                    return self._intent(environ, start_response, principal, identity)
                if family == "previews":
                    return self._preview(environ, start_response, principal, identity)
                if family == "executions":
                    return self._execution(environ, start_response, principal, identity)
            if len(path) == 3 and path[0] == "previews" and path[2] == "admission":
                return self._admission(environ, start_response, principal, path[1])
        if method == "POST":
            if len(path) == 3:
                family, identity, action = path
                if family == "intents" and action == "previews":
                    return self._analyze_intent(environ, start_response, principal, identity)
                if family == "previews" and action == "execute":
                    return self._execute(environ, start_response, principal, identity)
            if (
                len(path) == 5
                and path[0] == "intents"
                and path[2] == "items"
                and path[4] == "choice"
            ):
                return self._save_choice(environ, start_response, principal, path[1], path[3])
        return None

    def _intent(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        intent_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._manual_intents is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual intent service is unavailable",
            )
        require_empty_query(environ, "operations organize intent detail")
        try:
            intent = self._manual_intents.get(intent_id)
        except ManualIntentError as error:
            return _manual_step_error(start_response, error)
        return json_response(start_response, 200, self._documents.intent(intent, principal))

    def _save_choice(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        intent_id: str,
        item_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        if self._manual_intents is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual intent service is unavailable",
            )
        require_empty_query(environ, "operations organize choice")
        document = read_json_object(environ)
        allowed = {
            "expectedVersion",
            "expectedItemVersion",
            "recognitionTypeId",
            "metadata",
            "namingPolicyId",
            "classificationPolicyId",
            "organizePolicyId",
        }
        if set(document).difference(allowed) or "expectedVersion" not in document:
            raise ValueError(
                "operations organize choice requires expectedVersion and bounded choice fields"
            )
        expected_version = document["expectedVersion"]
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise ValueError(
                "operations organize choice expectedVersion must be a positive integer"
            )
        expected_item_version = document.get("expectedItemVersion")
        if expected_item_version is not None and (
            isinstance(expected_item_version, bool)
            or not isinstance(expected_item_version, int)
            or expected_item_version < 1
        ):
            raise ValueError(
                "operations organize choice expectedItemVersion must be a positive integer"
            )
        patch = {
            name: document[name]
            for name in (
                "recognitionTypeId",
                "metadata",
                "namingPolicyId",
                "classificationPolicyId",
                "organizePolicyId",
            )
            if name in document
        }
        if not patch:
            raise ValueError("operations organize choice requires at least one choice field")
        try:
            intent = self._manual_intents.update_choice(
                intent_id,
                item_id,
                patch,
                expected_version=expected_version,
                actor=principal.principal_id,
                expected_item_version=expected_item_version,
            )
        except ManualIntentError as error:
            return _manual_step_error(start_response, error)
        operator_document = self._documents.intent(intent, principal)
        operator_document["previewRequired"] = True
        return json_response(start_response, 200, operator_document)

    def _analyze_intent(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        intent_id: str,
    ) -> list[bytes]:
        # The intent-page analysis entry.  The request only records one
        # versioned durable stage on the intent's own organize run; the
        # resident Worker runs the complete zero-mutation analysis and
        # links the exact plan through the same atomic publication as
        # every other run.  A slow Provider never blocks this request, and
        # no execution authority is created here.
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        if self._manual_intents is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual intent service is unavailable",
            )
        require_empty_query(environ, "operations organize intent analysis")
        document = read_json_object(environ)
        if set(document) != {"expectedVersion"}:
            raise ValueError(
                "operations organize intent analysis requires only the current intent version"
            )
        expected_version = document["expectedVersion"]
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise ValueError(
                "operations organize intent analysis expectedVersion must be a positive integer"
            )
        service = self._media_discovery
        if service is None or not callable(getattr(service, "begin_intent_analysis", None)):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "the durable organize analysis service is unavailable",
                details={
                    "durableState": "no_analysis_started",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "restore a valid Active runtime and the bounded organize analysis "
                        "services, then request the summary again"
                    ),
                },
            )
        try:
            service.begin_intent_analysis(
                intent_id,
                actor=principal.principal_id,
                expected_intent_version=expected_version,
                api_token_id=principal.token_id
                if isinstance(principal, AuthenticatedApiToken)
                else None,
            )
        except DiscoveryError as error:
            return discovery_step_error(start_response, error)
        except ManualIntentError as error:
            return _manual_step_error(start_response, error)
        try:
            intent = self._manual_intents.get(intent_id)
        except ManualIntentError as error:
            return _manual_step_error(start_response, error)
        operator_document = self._documents.intent(intent, principal)
        return json_response(start_response, 201, operator_document)

    def _preview(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        preview_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._manual_previews is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual Preview service is unavailable",
            )
        require_empty_query(environ, "operations organize Preview detail")
        try:
            preview = self._manual_previews.get_readonly(preview_id)
        except ManualPreviewError as error:
            return _manual_step_error(start_response, error)
        return json_response(start_response, 200, self._documents.preview(preview, principal))

    def _execute(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        preview_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        require_permission(principal, ApiPermission.EXECUTE_MANUAL_ORGANIZE)
        if self._manual_execution is None or not callable(
            getattr(self._manual_execution, "begin_web_execution", None)
        ):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual organize execution service is unavailable",
                details={
                    "durableState": "no_execution_admitted",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "restore the Active runtime, Task repository and admitted execution "
                        "boundary, then request a fresh Preview"
                    ),
                },
            )
        require_empty_query(environ, "operations organize execute")
        document = read_json_object(environ)
        allowed = {
            "confirmation",
            "itemIds",
            "expectedIntentVersion",
            "allowOverwrite",
            "allowSourceCleanup",
            "preparationId",
        }
        if set(document).difference(allowed):
            raise ValueError(
                "operations organize execute accepts only bounded reviewed selection fields"
            )
        if document.get("confirmation") is not True:
            raise ValueError("operations organize execute requires one explicit confirmation")
        item_ids = document.get("itemIds")
        if not isinstance(item_ids, list) or not item_ids:
            raise ValueError("operations organize execute requires a selected itemIds array")
        if len(item_ids) > self._manual_execution.MAX_ITEMS:
            raise ValueError(
                "operations organize execute selection is over the supported item limit"
            )
        expected_version = document.get("expectedIntentVersion")
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise ValueError(
                "operations organize execute expectedIntentVersion must be a positive integer"
            )
        for name in ("allowOverwrite", "allowSourceCleanup"):
            if name in document and not isinstance(document[name], bool):
                raise ValueError(f"operations organize execute {name} must be boolean")
        preparation_id = document.get("preparationId")
        if preparation_id is not None and (
            not isinstance(preparation_id, str)
            or not preparation_id.strip()
            or len(preparation_id) > 256
        ):
            raise ValueError("operations organize execute preparationId must be a bounded identity")
        try:
            if preparation_id is not None:
                if self._manual_recovery is None:
                    raise ManualExecutionError(
                        "the recovery plan summary service is unavailable",
                        code="service_unavailable",
                        status=503,
                        next_action=(
                            "restore the recovery summary service, then reload the current "
                            "plan summary"
                        ),
                    )
                execution = self._manual_recovery.confirm_from_execute(
                    preparation_id,
                    preview_id=preview_id,
                    item_ids=item_ids,
                    expected_intent_version=expected_version,
                    actor=principal.principal_id,
                    permission=ApiPermission.EXECUTE_MANUAL_ORGANIZE.value,
                    confirmation=True,
                    allow_overwrite=document.get("allowOverwrite", False),
                    allow_source_cleanup=document.get("allowSourceCleanup", False),
                )
            else:
                execution = self._manual_execution.begin_web_execution(
                    preview_id,
                    item_ids,
                    expected_intent_version=expected_version,
                    actor=principal.principal_id,
                    confirmation=True,
                    allow_overwrite=document.get("allowOverwrite", False),
                    allow_source_cleanup=document.get("allowSourceCleanup", False),
                )
        except ManualExecutionError as error:
            return _manual_step_error(start_response, error)
        return json_response(
            start_response,
            202 if execution.status is ManualExecutionStatus.ADMITTED else 200,
            self._documents.execution(execution),
        )

    def _admission(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        preview_id: str,
    ) -> list[bytes]:
        # The exact admission-outcome reconciliation read for one reviewed
        # Preview.  After a transport error, lost response or malformed
        # answer to Execute, the operator may only prove what the durable
        # admission records already say: the submitted selection either is
        # exactly admitted, is contradicted by a non-equivalent durable
        # admission, or has no admitted execution at all.  This GET admits
        # no work, mints or reissues no authority, and never replays an
        # uncertain mutation; only the exact submitted reviewed selection
        # binds the answer, and the reading principal owns that evidence.
        require_permission(principal, ApiPermission.READ)
        if self._manual_execution is None or not callable(
            getattr(self._manual_execution, "admission_outcome", None)
        ):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual organize admission reconciliation is unavailable",
                details={
                    "durableState": "admission_unknown",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "restore the manual Organize execution service, then repeat this "
                        "bounded read; the submitted command is never replayed"
                    ),
                },
            )
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        allowed = {"itemIds", "expectedIntentVersion", "allowOverwrite", "allowSourceCleanup"}
        if set(values).difference(allowed) or any(len(value) != 1 for value in values.values()):
            raise ValueError(
                "operations organize admission reconciliation query accepts itemIds, "
                "expectedIntentVersion, allowOverwrite and allowSourceCleanup once"
            )
        raw_items = values.get("itemIds", [""])[0]
        item_ids = [value for value in raw_items.split(",") if value.strip()]
        if (
            not item_ids
            or len(item_ids) > self._manual_execution.MAX_ITEMS
            or len(set(item_ids)) != len(item_ids)
            or any(len(value.strip()) > 128 for value in item_ids)
        ):
            raise ValueError(
                "operations organize admission reconciliation requires a bounded itemIds list"
            )
        raw_version = values.get("expectedIntentVersion", [""])[0]
        if not raw_version.isdigit() or int(raw_version) < 1:
            raise ValueError(
                "operations organize admission reconciliation expectedIntentVersion must be "
                "a positive integer"
            )
        expected_intent_version = int(raw_version)
        effects: dict[str, bool] = {}
        for name in ("allowOverwrite", "allowSourceCleanup"):
            raw = values.get(name, [""])[0]
            if raw == "":
                raise ValueError(
                    f"operations organize admission reconciliation requires explicit {name} boolean"
                )
            if raw not in {"true", "false"}:
                raise ValueError(
                    f"operations organize admission reconciliation {name} must be true or false"
                )
            effects[name] = raw == "true"
        try:
            document = self._manual_execution.admission_outcome(
                preview_id,
                item_ids=item_ids,
                intent_version=expected_intent_version,
                actor=principal.principal_id,
                allow_overwrite=effects["allowOverwrite"],
                allow_source_cleanup=effects["allowSourceCleanup"],
            )
        except ManualExecutionError as error:
            return _manual_step_error(start_response, error)
        document["journey"] = "organize"
        return json_response(start_response, 200, document)

    def _executions(
        self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._manual_execution is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual organize execution service is unavailable",
            )
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"previewId", "intentId", "limit"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError("operations organize execution list query contains unsupported fields")
        limit = parse_bounded_limit(values.get("limit", ["50"])[0], "execution")
        preview_id = values.get("previewId", [None])[0]
        intent_id = values.get("intentId", [None])[0]
        reader = None
        relation = None
        if preview_id:
            reader = getattr(self._manual_execution, "list_for_preview", None)
            relation = preview_id
        elif intent_id:
            reader = getattr(self._manual_execution, "list_for_intent", None)
            relation = intent_id
        if reader is None or relation is None:
            raise ValueError("operations organize execution list requires previewId or intentId")
        try:
            executions = reader(relation, limit=limit)
        except TypeError:
            executions = reader(relation)
        documents = [self._documents.execution(value) for value in tuple(executions)[:limit]]
        return json_response(
            start_response,
            200,
            {
                "journey": "organize",
                "items": documents,
                "limit": limit,
                "total": len(documents),
                "truncated": len(tuple(executions)) > len(documents),
            },
        )

    def _execution(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        execution_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._manual_execution is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual organize execution service is unavailable",
            )
        require_empty_query(environ, "operations organize execution detail")
        try:
            execution = self._manual_execution.get(execution_id)
        except ManualExecutionError as error:
            return _manual_step_error(start_response, error)
        return json_response(start_response, 200, self._documents.execution(execution))

    def admit_files(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        resource_library_id: str,
    ) -> list[bytes]:
        # Files submits only the enabled ResourceLibrary identity and
        # normalized ResourceLibrary-relative paths.  The backend pins the
        # Active snapshot, derives every immutable SourceIdentity from live
        # Storage, and admits the one durable manual intent through the
        # existing application boundary; no Preview, Task or Storage
        # mutation is created here.
        require_permission(principal, ApiPermission.MANAGE_MANUAL_ORGANIZE)
        require_empty_query(environ, "Files organize admission")
        if self._manual_previews is None or not callable(
            getattr(self._manual_previews, "admit_storage_paths", None)
        ):
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "manual organize admission is unavailable",
                details={
                    "durableState": "no_intent_created",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "restore a valid Active runtime and manual Organize services, "
                        "then resubmit the same bounded selection"
                    ),
                },
            )
        document = read_json_object(environ)
        if not isinstance(document, dict) or set(document) != {"paths"}:
            raise ValueError("Files organize admission accepts only bounded relative paths")
        if not isinstance(document["paths"], list):
            raise ValueError("Files organize admission paths must be an array")
        try:
            intent = self._manual_previews.admit_storage_paths(
                resource_library_id=resource_library_id,
                relative_paths=document["paths"],
                actor=principal.principal_id,
            )
        except ManualPreviewError as error:
            return _manual_step_error(start_response, error)
        except ManualIntentError as error:
            return _manual_step_error(start_response, error)
        return json_response(start_response, 201, self._documents.intent(intent, principal))


def _manual_step_error(start_response: Callable, error) -> list[bytes]:
    """One bounded, secret-free failure for a manual Organize step."""

    document = manual_step_error_document(error)
    status = int(document.pop("status", 409))
    return error_response(
        start_response,
        status,
        str(document.pop("code", "manual_organize_rejected")),
        str(document.pop("message", "the exact manual Organize step was rejected")),
        details=document,
    )
