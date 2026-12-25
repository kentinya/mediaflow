"""HTTP routes for the Rules inventory, editors and checked publication."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from urllib.parse import parse_qs

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.configuration_values import canonical_objects, is_canonical_object_id
from mediaflow.application.recognition_submission import RecognitionSubmission
from mediaflow.application.rules_object_analysis import RulesObjectAnalysisService
from mediaflow.application.rules_workspace_commands import (
    RULE_FAMILIES as RULE_WORKSPACE_FAMILIES,
)
from mediaflow.application.rules_workspace_commands import (
    RulesWorkspaceCommandService,
    rules_family_section,
)
from mediaflow.domain.configuration_management import (
    AutomationDefinitionSaveError,
    ConfigurationActivationConflict,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    RulesWorkspaceSaveError,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    ApiPermissionDenied,
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.pagination import parse_bounded_limit
from mediaflow.interfaces.rules_diagnostics import RulesDiagnostics
from mediaflow.interfaces.runtime_publication import PublishSuccessor

RULE_INVENTORY_FAMILIES = (
    "recognitionConfigurations",
    "metadataPolicies",
    "namingPolicies",
    "classificationPolicies",
    "organizePolicies",
)


class RulesRoutes:
    """Adapt Rules requests to the shared configuration and analysis services."""

    def __init__(
        self,
        *,
        configuration_service: ManagedConfigurationService | None,
        configuration_objects: ConfigurationObjectService | None,
        workspace: RulesWorkspaceCommandService | None,
        analysis: RulesObjectAnalysisService | None,
        apply_publication: Callable[
            [PublishSuccessor, str | None, str | None], ManagedConfigurationRevision
        ],
    ) -> None:
        self._configuration_service = configuration_service
        self._configuration_objects = configuration_objects
        self._rules_workspace = workspace
        self._diagnostics = RulesDiagnostics(configuration_objects, workspace, analysis)
        self._apply_publication = apply_publication

    def dispatch(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """Dispatch Rules inventory, diagnostics and checked publications."""

        if parts[:4] == ["api", "operations", "rules", "inventory"]:
            if parts != ["api", "operations", "rules", "inventory"]:
                return error_response(start_response, 404, "not_found", "route was not found")
            if method != "GET":
                return error_response(start_response, 405, "method_not_allowed", "GET required")
            require_permission(principal, ApiPermission.READ)
            return self._inventory(environ, start_response, principal)
        if self._rules_workspace is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        if parts[:4] == ["api", "operations", "rules", "recognition-configurations"]:
            return self._recognition_command(parts[4:], method, environ, start_response, principal)
        if parts == ["api", "operations", "rules", "form-authority"]:
            if method != "GET":
                return error_response(start_response, 405, "method_not_allowed", "GET required")
            require_empty_query(environ, "rules form authority")
            require_permission(principal, ApiPermission.READ)
            return self._read_document(
                start_response, lambda: self._rules_workspace.form_authority()
            )
        if len(parts) == 5 and parts[3] == "previews" and method == "POST":
            return self._diagnostics.preview(parts, environ, start_response, principal)
        if len(parts) == 5 and parts[3] == "analysis" and method == "POST":
            return self._diagnostics.analyze(parts, environ, start_response, principal)
        if parts == ["api", "operations", "rules", "complete-flow"] and method == "POST":
            return self._diagnostics.complete_flow(environ, start_response, principal)
        if parts == ["api", "operations", "rules", "objects", "submission"] and method == "GET":
            require_permission(principal, ApiPermission.READ)
            query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if set(query) != {"submissionId"} or len(query["submissionId"]) != 1:
                raise ValueError("rules policy outcome requires exactly one submissionId")
            submission = RecognitionSubmission(
                principal.principal_id, query["submissionId"][0], scope="rules-policy"
            )
            return json_response(
                start_response,
                200,
                {
                    **submission.read(self._configuration_service),
                    "submissionId": submission.submission_id,
                },
            )
        if len(parts) >= 5 and parts[3] == "objects" and parts[4] in RULE_WORKSPACE_FAMILIES:
            return self._object_command(parts, method, environ, start_response, principal)
        if len(parts) >= 4 and parts[3] == "objects":
            return error_response(
                start_response,
                404,
                "not_found",
                "route was not found",
                details={
                    "objectKind": parts[4] if len(parts) > 4 else None,
                    "durableState": "active_unchanged",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "choose one of the typed rule families this workspace edits: "
                        + ", ".join(RULE_WORKSPACE_FAMILIES)
                    ),
                },
            )
        return error_response(start_response, 404, "not_found", "route was not found")

    def _recognition_command(
        self, tail: list[str], method: str, environ: dict, start_response, principal
    ):
        actor = principal.principal_id
        managed = self._configuration_service
        if tail == ["submission"] and method == "GET":
            require_permission(principal, ApiPermission.READ)
            query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if set(query) != {"submissionId"} or len(query["submissionId"]) != 1:
                raise ValueError("recognition outcome requires exactly one submissionId")
            submission = RecognitionSubmission(actor, query["submissionId"][0])
            try:
                result = submission.read(managed)
            except Exception:
                result = {"state": "UNRESOLVED"}
            return json_response(
                start_response, 200, {**result, "submissionId": submission.submission_id}
            )
        if tail == ["editor"] and method == "GET":
            require_permission(principal, ApiPermission.READ)
            query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if (
                "action" not in query
                or set(query) - {"action", "id"}
                or any(len(values) != 1 for values in query.values())
            ):
                raise ValueError("recognition editor requires one action and optional id")
            return self._read_document(
                start_response,
                lambda: self._rules_workspace.recognition_editor(
                    query["action"][0], query.get("id", [None])[0]
                ),
            )
        if tail:
            return error_response(start_response, 404, "not_found", "route was not found")
        if method == "GET":
            require_permission(principal, ApiPermission.READ)
            object_id, pagination = self._recognition_query(environ)
            if pagination is None:
                return self._read_document(
                    start_response,
                    lambda: self._rules_workspace.recognition_configurations(object_id),
                )

            def produce():
                document = self._rules_workspace.recognition_configurations(
                    limit=pagination["limit"],
                    after=pagination["after"],
                )
                return {
                    **document,
                    "canManage": {
                        ApiPermission.MANAGE_CONFIGURATION,
                        ApiPermission.ACTIVATE_CONFIGURATION,
                    }.issubset(principal.permissions),
                }

            return self._read_document(start_response, produce)
        if method != "POST":
            return error_response(start_response, 405, "method_not_allowed", "GET or POST required")
        require_empty_query(environ, "recognition configuration command")
        command = read_json_object(environ)
        submission = RecognitionSubmission(actor, command.pop("submissionId", None))
        context = submission.context(command)

        try:
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        except ApiPermissionDenied:
            submission.refuse(managed, context, {"code": "forbidden", "status": 403})
            raise

        result = submission.read(managed, request_digest=context["requestDigest"])
        if result["state"] == "UNRESOLVED":
            try:
                revision = self._apply_publication(
                    lambda prepare: self._rules_workspace.publish_recognition(
                        command, submission, context, prepare
                    ),
                    None,
                    None,
                )
                result = {"state": "COMMITTED", "revisionId": revision.revision_id}
            except (
                RulesWorkspaceSaveError,
                AutomationDefinitionSaveError,
                ConfigurationActivationConflict,
                ConfigurationVersionConflict,
                RuntimeSnapshotUnavailable,
                LookupError,
                ValueError,
            ) as error:
                result = submission.refuse(managed, context, self._submission_failure(error))
        status = {
            "COMMITTED": 200,
            "MISMATCH": 409,
            "UNRESOLVED": 503,
        }.get(result["state"])
        if status is None:
            status = result["failure"]["status"]
        return json_response(
            start_response, status, {**result, "submissionId": submission.submission_id}
        )

    @staticmethod
    def _submission_failure(error: Exception) -> dict[str, object]:
        if isinstance(error, (RulesWorkspaceSaveError, AutomationDefinitionSaveError)):
            result = {"code": error.code, "status": error.status, "stage": error.stage}
            if error.code == "rules_reference_unavailable":
                result["field"] = str(error).split(" ", 1)[0]
            if isinstance(error, RulesWorkspaceSaveError) and error.field_issue is not None:
                result.update(error.field_issue)
            return result
        if isinstance(error, (ConfigurationActivationConflict, ConfigurationVersionConflict)):
            return {"code": "configuration_version_conflict", "status": 409, "stage": "activate"}
        if isinstance(error, LookupError):
            return {"code": "rules_object_not_found", "status": 404, "stage": "compose"}
        if isinstance(error, RuntimeSnapshotUnavailable):
            return {"code": "configuration_unavailable", "status": 503, "stage": "read"}
        return {"code": "rules_invalid_request", "status": 400, "stage": "compose"}

    def _object_command(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """Typed object reads and the one explicit Save-and-activate command."""

        family = parts[4]
        if len(parts) == 5:
            if method != "POST":
                return error_response(
                    start_response, 405, "method_not_allowed", "POST required for a new object"
                )
            require_empty_query(environ, "rules object Save")
            return self._object_write(start_response, principal, environ, family)
        if len(parts) == 6:
            object_id = parts[5]
            if method == "GET":
                require_empty_query(environ, "rules object projection")
                require_permission(principal, ApiPermission.READ)
                return self._read_document(
                    start_response,
                    lambda: self._rules_workspace.edit_projection(family, object_id),
                )
            if method in {"PUT", "DELETE"}:
                require_empty_query(environ, "rules object command")
                return self._object_write(
                    start_response, principal, environ, family, object_id, save=method == "PUT"
                )
            return error_response(
                start_response,
                405,
                "method_not_allowed",
                "GET, PUT or DELETE required for one rules object",
            )
        if len(parts) == 7 and parts[6] in {"copy", "impact", "disable-impact"}:
            if method != "GET":
                return error_response(
                    start_response, 405, "method_not_allowed", "GET required for a candidate read"
                )
            require_empty_query(
                environ,
                "rules object copy candidate" if parts[6] == "copy" else "rules object impact",
            )
            require_permission(principal, ApiPermission.READ)

            def produce():
                if parts[6] == "copy":
                    return self._rules_workspace.copy_projection(family, parts[5])
                return self._rules_workspace.removal_impact(
                    family, parts[5], disabling=parts[6] == "disable-impact"
                )

            return self._read_document(start_response, produce)
        if len(parts) == 8 and parts[6] == "state" and parts[7] in {"enable", "disable"}:
            if method != "POST":
                return error_response(
                    start_response, 405, "method_not_allowed", "POST required for a state change"
                )
            require_empty_query(environ, "rules object state change")
            return self._object_write(
                start_response,
                principal,
                environ,
                family,
                parts[5],
                save=False,
                state=parts[7] == "enable",
            )
        return error_response(start_response, 404, "not_found", "route was not found")

    def _object_write(
        self, start_response, principal, environ, family, object_id=None, *, save=True, state=None
    ):
        document = read_json_object(environ)
        if "submissionId" not in document:
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            value, authority = self._command_envelope(
                document, object_id, object=save, enabled=state
            )
            return self._publish(
                start_response,
                principal,
                family=family,
                object_id=object_id,
                value=value,
                authority=authority,
                state=state,
            )

        submission = RecognitionSubmission(
            principal.principal_id, document.pop("submissionId"), scope="rules-policy"
        )
        source_id = document.get("sourceId")
        action = (
            ("enable" if state else "disable")
            if state is not None
            else "remove"
            if not save
            else "edit"
            if object_id is not None
            else "copy"
            if "sourceId" in document
            else "create"
        )
        context = submission.context(
            {
                "family": family,
                "objectId": object_id,
                "action": action,
                "command": document,
            }
        )
        managed = self._configuration_service
        try:
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        except ApiPermissionDenied:
            submission.refuse(managed, context, {"code": "forbidden", "status": 403})
            raise

        result = submission.read(managed, request_digest=context["requestDigest"])
        if result["state"] == "UNRESOLVED":
            try:
                if action == "copy":
                    if not isinstance(source_id, str):
                        raise ValueError("copy requires a sourceId")
                    document.pop("sourceId")
                value, authority = self._command_envelope(
                    document, object_id, object=save, enabled=state
                )
                revision = self._publish(
                    start_response,
                    principal,
                    family=family,
                    object_id=object_id,
                    value=value,
                    authority=authority,
                    state=state,
                    source_id=source_id if action == "copy" else None,
                    audit_id=submission.audit_id,
                    audit_metadata={
                        **context,
                        "family": family,
                        "sourceId": source_id if action == "copy" else None,
                    },
                )
                result = {"state": "COMMITTED", "revisionId": revision.revision_id}
            except (
                RulesWorkspaceSaveError,
                AutomationDefinitionSaveError,
                ConfigurationActivationConflict,
                ConfigurationVersionConflict,
                RuntimeSnapshotUnavailable,
                LookupError,
                ValueError,
            ) as error:
                result = submission.refuse(managed, context, self._submission_failure(error))

        status = {"COMMITTED": 200, "MISMATCH": 409, "UNRESOLVED": 503}.get(result["state"])
        if status is None:
            status = result["failure"]["status"]
        return json_response(
            start_response, status, {**result, "submissionId": submission.submission_id}
        )

    @classmethod
    def _recognition_query(cls, environ: dict) -> tuple[str | None, dict[str, object] | None]:
        """The exact recognition identity or bounded continuation this read addresses.

        The inventory read carries no query; a detail read carries exactly one
        ``id``; a paged read carries bounded ``limit``/``after`` continuation
        fields. An unknown key, a repeated value, a blank value or an
        incompatible combination never reaches the projection, so a malformed
        address cannot be read as another object or another page.
        """

        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if not values:
            return None, None
        if any(len(items) != 1 for items in values.values()):
            raise ValueError("recognition configurations accept each query field once")
        if set(values).difference({"id", "limit", "after"}):
            raise ValueError("recognition configurations accept id, limit and after")
        if "id" in values:
            if set(values) != {"id"}:
                raise ValueError("recognition configuration detail cannot be paged")
            return values["id"][0], None
        limit = parse_bounded_limit(values.get("limit", ["100"])[0], "recognition configurations")
        after = values.get("after", [None])[0]
        if "after" in values and (after is None or not is_canonical_object_id(after)):
            raise ValueError("recognition configuration cursor is invalid")
        return None, {"limit": limit, "after": after}

    def _read_document(self, start_response: Callable, produce: Callable[[], dict]):
        try:
            return json_response(start_response, 200, produce())
        except LookupError:
            return error_response(
                start_response,
                404,
                "not_found",
                "rules object was not found",
                details={
                    "durableState": "active_unchanged",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "refresh the Active rules inventory and choose an existing object"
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
                    "durableState": "no_active_configuration"
                    if error.reason == "active_missing"
                    else "managed_active_unavailable",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "complete first setup in Settings and activate a configuration, then "
                        "return to the rules workspace"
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
        enabled: bool | None = None,
    ) -> tuple[dict | None, tuple[str, int, str]]:
        """Validate the bounded command envelope before it reaches the application.

        Exactly the advertised fields are accepted: the typed object for a Save, the
        boolean intent for a state change, and the observed Active identity for every
        command.  A missing or extra key is rejected rather than ignored, so a stale or
        partially-built browser request can never publish a different successor than
        the operator reviewed.
        """

        fields = {"expectedRevisionId", "expectedVersion", "expectedDigest"}
        if object:
            fields.add("object")
        if enabled is not None:
            fields.add("enabled")
        if set(document) != fields:
            raise ValueError(
                "rules object command requires only the typed command fields and the exact "
                "Active identity"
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
        if enabled is not None and document["enabled"] is not enabled:
            raise ValueError("rules state change does not match the requested verb")
        value = document.get("object") if object else None
        if object and not isinstance(value, dict):
            raise ValueError("rules object command requires a typed object")
        if object and object_id is not None and value.get("id") != object_id:
            raise RulesWorkspaceSaveError(
                "rules_id_immutable",
                "the object ID is immutable; an edit may only address the object it opened",
                status=400,
                object_id=object_id,
                stage="compose",
                durable_state="active_unchanged",
                side_effects="none",
                next_action="keep the object ID and correct the editable fields instead",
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
        family: str,
        object_id: str | None,
        value: dict | None,
        authority: tuple[str, int, str],
        state: bool | None = None,
        source_id: str | None = None,
        audit_id: str | None = None,
        audit_metadata: Mapping[str, object] | None = None,
    ):
        def publish(
            before_publish: Callable[[ManagedConfigurationRevision], None],
        ) -> ManagedConfigurationRevision:
            publication = {
                "audit_id": audit_id,
                "audit_metadata": audit_metadata,
                "before_publish": before_publish,
            }
            revision_id, version, digest = authority
            actor = principal.principal_id
            if state is not None:
                return self._rules_workspace.set_enabled(
                    family,
                    str(object_id),
                    enabled=state,
                    actor=actor,
                    expected_revision_id=revision_id,
                    expected_version=version,
                    expected_digest=digest,
                    **publication,
                )
            if value is None:
                return self._rules_workspace.remove_object(
                    family,
                    str(object_id),
                    actor=actor,
                    expected_revision_id=revision_id,
                    expected_version=version,
                    expected_digest=digest,
                    **publication,
                )
            return self._rules_workspace.save_object(
                family,
                value,
                actor=actor,
                expected_revision_id=revision_id,
                expected_version=version,
                expected_digest=digest,
                object_id=object_id,
                source_id=source_id,
                **publication,
            )

        revision = self._apply_publication(publish, family, object_id)
        if audit_id is not None:
            return revision
        # A create carries its new identity in the typed object rather than in the
        # route, so the echoed subject is resolved from the published successor itself.
        subject_id = object_id
        if subject_id is None and isinstance(value, dict):
            candidate_id = value.get("id")
            if isinstance(candidate_id, str):
                subject_id = candidate_id
        return self._save_response(
            start_response,
            revision,
            family,
            subject_id,
            action="state" if state is not None else ("remove" if value is None else "save"),
        )

    def _save_response(
        self,
        start_response: Callable,
        revision,
        family: str,
        subject_id: str | None,
        *,
        action: str,
    ):
        """One bounded Save document so the page can refresh from the successor it published."""

        published = canonical_objects(revision.document, rules_family_section(family))
        item = next(
            (value for value in published if str(value.get("id")) == str(subject_id)),
            None,
        )
        if action != "remove" and item is None:
            # Publication succeeded but the intended object is absent from the new
            # Active: that is a truth the operator must see, never a silent success.
            raise RulesWorkspaceSaveError(
                "rules_runtime_failed",
                (
                    "the successor was published but does not contain the intended object; "
                    "verify the current Active rules inventory"
                ),
                status=503,
                object_kind=family,
                object_id=subject_id,
                stage="activate",
                durable_state="successor_published",
                side_effects="configuration_only",
                retry_safe=False,
                next_action="refresh the Active rules inventory and verify the current objects",
            )
        if action == "remove" and item is not None:
            raise RulesWorkspaceSaveError(
                "rules_runtime_failed",
                "the successor was published but still contains the object; verify current Active",
                status=503,
                object_kind=family,
                object_id=subject_id,
                stage="activate",
                durable_state="successor_published",
                side_effects="configuration_only",
                retry_safe=False,
                next_action="refresh the Active rules inventory and verify the current objects",
            )
        return json_response(
            start_response,
            200,
            {
                "family": family,
                "action": action,
                "object": item,
                "removed": {"id": subject_id} if action == "remove" else None,
                "active": revision.summary(),
                "configuration": {
                    "authority": "MANAGED",
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "digest": revision.digest,
                },
                "sideEffects": "configuration_only",
                "nextAction": (
                    "refresh the Active rules inventory; the published successor is the "
                    "configuration runtime consumes"
                ),
            },
        )

    def _inventory(self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal):
        query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(query).difference({"family", "q", "enabled", "limit", "after", "id"}) or any(
            len(values) != 1 for values in query.values()
        ):
            raise ValueError(
                "Rules inventory query accepts family, q, enabled, limit, after and id once"
            )
        family = query.get("family", [None])[0] or None
        if family is not None and family not in RULE_INVENTORY_FAMILIES:
            raise ValueError("Rules inventory family is unsupported")
        search = query.get("q", [""])[0]
        if len(search) > 256 or "\0" in search:
            raise ValueError("Rules inventory search must be at most 256 characters")
        enabled_value = query.get("enabled", [None])[0]
        if enabled_value not in {None, "", "true", "false"}:
            raise ValueError("Rules inventory enabled filter must be true or false")
        enabled = None if enabled_value in {None, ""} else enabled_value == "true"
        exact_id: str | None = None
        limit: int | None = None
        after: str | None = None
        if "id" in query:
            if set(query).intersection({"q", "enabled", "limit", "after"}):
                raise ValueError("Rules inventory exact read cannot mix q, enabled or pagination")
            if family is None:
                raise ValueError("Rules inventory exact read requires one family")
            exact_id = query["id"][0]
            if not is_canonical_object_id(exact_id):
                raise ValueError("Rules inventory object id is invalid")
        elif "limit" in query or "after" in query:
            if family is None:
                raise ValueError("Rules inventory pagination requires one family")
            limit = parse_bounded_limit(query.get("limit", ["100"])[0], "Rules inventory")
            after_value = query.get("after", [None])[0]
            if "after" in query and (
                after_value is None or not is_canonical_object_id(after_value)
            ):
                raise ValueError("Rules inventory cursor is invalid")
            after = after_value
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        try:
            document = self._configuration_objects.active_rules_workspace(
                family=family,
                query=search,
                enabled=enabled,
                limit=limit,
                after=after,
                exact_id=exact_id,
            )
        except Exception:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "Rules inventory is unavailable",
                details={
                    "durableState": "Active configuration remains unchanged",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "inspect Settings and refresh after Active is available",
                },
            )
        return json_response(
            start_response,
            200,
            {
                **document,
                # The typed object commands reuse the existing managed-configuration
                # authority; this read only reports whether the connected principal may
                # attempt them, so the page never presents a Save it cannot complete and
                # never decides permissions in the browser.
                "canManage": {
                    ApiPermission.MANAGE_CONFIGURATION,
                    ApiPermission.ACTIVATE_CONFIGURATION,
                }.issubset(principal.permissions),
            },
        )
