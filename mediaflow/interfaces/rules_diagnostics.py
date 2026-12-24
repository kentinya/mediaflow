"""Rules preview and analysis HTTP adapters for exact configuration candidates."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.rules_object_analysis import RulesObjectAnalysisService
from mediaflow.application.rules_workspace_commands import (
    RULE_FAMILIES as RULE_WORKSPACE_FAMILIES,
)
from mediaflow.application.rules_workspace_commands import (
    RulesWorkspaceCommandService,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)


class RulesDiagnostics:
    """Project existing Rules checks without changing published configuration."""

    def __init__(
        self,
        configuration_objects: ConfigurationObjectService | None,
        workspace: RulesWorkspaceCommandService | None,
        analysis: RulesObjectAnalysisService | None,
    ) -> None:
        self._configuration_objects = configuration_objects
        self._rules_workspace = workspace
        self._rules_analysis = analysis

    def preview(
        self,
        parts: list[str],
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """V2 typed, exact-revision preview surface.

        The command envelope is deliberately strict. Preview requests carry the
        inspected revision identity, while the application service owns all
        parsing, provider and policy semantics. No route here creates work or
        grants execution authority.
        """
        require_empty_query(environ, "rules preview")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        kind = parts[4]
        allowed = {
            "strategy": {
                "expectedRevisionId",
                "expectedVersion",
                "expectedDigest",
                "candidate",
                "resourceLibraryId",
                "syntheticPath",
                "liveMetadata",
            },
            "metadata": {
                "expectedRevisionId",
                "expectedVersion",
                "expectedDigest",
                "candidate",
                "policyId",
                "resourceLibraryId",
                "syntheticPath",
                "liveMetadata",
            },
            "naming": {
                "expectedRevisionId",
                "expectedVersion",
                "expectedDigest",
                "candidate",
                "policySelection",
                "sample",
            },
            "classification": {
                "expectedRevisionId",
                "expectedVersion",
                "expectedDigest",
                "candidate",
                "policySelection",
                "sample",
            },
            "organize": {
                "expectedRevisionId",
                "expectedVersion",
                "expectedDigest",
                "candidate",
                "recognitionType",
                "resourceLibraryId",
                "syntheticPath",
                "sample",
            },
        }
        if kind not in allowed:
            return error_response(start_response, 404, "not_found", "preview route was not found")
        document = read_json_object(environ)
        if set(document) != allowed[kind]:
            raise ValueError(f"rules {kind} preview contains unsupported or missing fields")
        revision_id = document["expectedRevisionId"]
        version = document["expectedVersion"]
        digest = document["expectedDigest"]
        if not isinstance(revision_id, str) or not revision_id.strip():
            raise ValueError("expectedRevisionId must be a non-empty string")
        if isinstance(version, bool) or not isinstance(version, int) or version < 1:
            raise ValueError("expectedVersion must be a positive integer")
        if not isinstance(digest, str) or not digest.strip():
            raise ValueError("expectedDigest must be a non-empty string")
        candidate = document["candidate"]
        if not isinstance(candidate, dict) or set(candidate) != {"family", "objectId", "values"}:
            raise ValueError("preview candidate requires family, objectId, and values")
        if not isinstance(candidate["family"], str) or not isinstance(candidate["values"], dict):
            raise ValueError("preview candidate family and values are required")
        if candidate["objectId"] is not None and not isinstance(candidate["objectId"], str):
            raise ValueError("preview candidate objectId must be text or null")
        staged = self._rules_workspace.stage_preview_candidate(
            candidate["family"],
            candidate["values"],
            actor=principal.principal_id,
            expected_revision_id=revision_id,
            expected_version=version,
            expected_digest=digest,
            object_id=candidate["objectId"],
        )
        try:
            revision_id = staged.revision_id
            version = staged.version
            digest = staged.digest
            if kind in {"naming", "classification", "organize"} and not isinstance(
                document["sample"], dict
            ):
                raise ValueError("preview sample must be an object")
            policy_selection = None
            if kind in {"naming", "classification"}:
                policy_selection = document["policySelection"]
                if not isinstance(policy_selection, dict):
                    raise ValueError("policySelection must be an object")
                mode = policy_selection.get("mode")
                if mode == "direct":
                    if (
                        set(policy_selection) != {"mode", "policyId"}
                        or not isinstance(policy_selection.get("policyId"), str)
                        or not policy_selection["policyId"].strip()
                    ):
                        raise ValueError("direct policySelection requires policyId")
                elif mode == "binding":
                    if (
                        set(policy_selection) != {"mode", "recognitionType"}
                        or not isinstance(policy_selection.get("recognitionType"), str)
                        or not policy_selection["recognitionType"].strip()
                    ):
                        raise ValueError("binding policySelection requires recognitionType")
                else:
                    raise ValueError("policySelection mode must be direct or binding")
            if kind in {"strategy", "metadata", "organize"}:
                if (
                    not isinstance(document["resourceLibraryId"], str)
                    or not document["resourceLibraryId"].strip()
                ):
                    raise ValueError("resourceLibraryId must be a non-empty string")
                if (
                    not isinstance(document["syntheticPath"], str)
                    or not document["syntheticPath"].strip()
                ):
                    raise ValueError("syntheticPath must be a non-empty string")
                if kind != "organize" and not isinstance(document["liveMetadata"], bool):
                    raise ValueError("liveMetadata must be a boolean")
            if kind == "metadata":
                if not isinstance(document["policyId"], str) or not document["policyId"].strip():
                    raise ValueError("policyId must be a non-empty string")
                evidence = self._rules_workspace.preview_metadata(
                    revision_id,
                    expected_version=version,
                    expected_digest=digest,
                    actor=principal.principal_id,
                    policy_id=document["policyId"],
                    resource_library_id=document["resourceLibraryId"],
                    synthetic_path=document["syntheticPath"],
                    live_metadata=document["liveMetadata"],
                )
            elif kind == "strategy":
                evidence = self._rules_workspace.preview_strategy(
                    revision_id,
                    expected_version=version,
                    expected_digest=digest,
                    actor=principal.principal_id,
                    resource_library_id=document["resourceLibraryId"],
                    synthetic_path=document["syntheticPath"],
                    live_metadata=document["liveMetadata"],
                )
            elif kind == "naming":
                assert isinstance(policy_selection, dict)
                if policy_selection["mode"] == "binding":
                    evidence = self._rules_workspace.preview_naming_for_type(
                        revision_id,
                        expected_version=version,
                        expected_digest=digest,
                        actor=principal.principal_id,
                        recognition_type=policy_selection["recognitionType"],
                        sample=document["sample"],
                    )
                else:
                    evidence = self._rules_workspace.preview_naming(
                        revision_id,
                        expected_version=version,
                        expected_digest=digest,
                        actor=principal.principal_id,
                        policy_id=policy_selection["policyId"],
                        sample=document["sample"],
                    )
            elif kind == "classification":
                assert isinstance(policy_selection, dict)
                if policy_selection["mode"] == "binding":
                    evidence = self._rules_workspace.preview_classification_for_type(
                        revision_id,
                        expected_version=version,
                        expected_digest=digest,
                        actor=principal.principal_id,
                        recognition_type=policy_selection["recognitionType"],
                        sample=document["sample"],
                    )
                else:
                    evidence = self._rules_workspace.preview_classification(
                        revision_id,
                        expected_version=version,
                        expected_digest=digest,
                        actor=principal.principal_id,
                        policy_id=policy_selection["policyId"],
                        sample=document["sample"],
                    )
            else:
                evidence = self._rules_workspace.explain_organize(
                    revision_id,
                    expected_version=version,
                    expected_digest=digest,
                    actor=principal.principal_id,
                    recognition_type=document["recognitionType"],
                    resource_library_id=document["resourceLibraryId"],
                    synthetic_path=document["syntheticPath"],
                    sample=document["sample"],
                )
            response_document = evidence if isinstance(evidence, dict) else evidence.document()
            response_document["candidateState"] = "check_only"
            if kind in {"strategy", "metadata"} and isinstance(
                response_document.get("result"), dict
            ):
                response_document["result"]["source"] = {
                    "resourceLibraryId": document["resourceLibraryId"],
                    "syntheticPath": document["syntheticPath"],
                }
            return json_response(start_response, 200, response_document)
        finally:
            self._configuration_objects._managed.release_transient_revision(staged.revision_id)

    def analyze(
        self,
        parts: list[str],
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """One explicit object-scoped local test of the exact submitted candidate.

        The submitted unsaved object is staged as one non-Active candidate from one
        exact captured Active identity, then analysed by its own family boundary.
        The route creates no executable work, changes no Active revision, mutates no
        Storage and never calls a Provider unless the operator explicitly requested
        the family's live Metadata test.
        """

        require_empty_query(environ, "rules object analysis")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._rules_analysis is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        family = parts[4]
        if family not in RULE_WORKSPACE_FAMILIES:
            return error_response(start_response, 404, "not_found", "preview route was not found")
        allowed = {
            "expectedRevisionId",
            "expectedVersion",
            "expectedDigest",
            "candidate",
            "sample",
            "liveMetadata",
            "diagnostic",
        }
        document = read_json_object(environ)
        if set(document) != allowed:
            # `diagnostic` is optional for existing API/CLI/DryRun callers; the
            # historical six-field envelope keeps working unchanged.
            if set(document) != allowed - {"diagnostic"}:
                raise ValueError("rules object analysis contains unsupported or missing fields")
            document = {**document, "diagnostic": None}
        revision_id = document["expectedRevisionId"]
        version = document["expectedVersion"]
        digest = document["expectedDigest"]
        if not isinstance(revision_id, str) or not revision_id.strip():
            raise ValueError("expectedRevisionId must be a non-empty string")
        if isinstance(version, bool) or not isinstance(version, int) or version < 1:
            raise ValueError("expectedVersion must be a positive integer")
        if not isinstance(digest, str) or not digest.strip():
            raise ValueError("expectedDigest must be a non-empty string")
        candidate = document["candidate"]
        if not isinstance(candidate, dict) or set(candidate) != {"family", "objectId", "values"}:
            raise ValueError("analysis candidate requires family, objectId, and values")
        if candidate["family"] != family:
            raise ValueError("analysis candidate family must match the requested family")
        if not isinstance(candidate["values"], dict):
            raise ValueError("analysis candidate values are required")
        if candidate["objectId"] is not None and not isinstance(candidate["objectId"], str):
            raise ValueError("analysis candidate objectId must be text or null")
        sample = document["sample"]
        if sample is not None and not isinstance(sample, dict):
            raise ValueError("analysis sample must be an object or null")
        live_metadata = document["liveMetadata"]
        if not isinstance(live_metadata, bool):
            raise ValueError("liveMetadata must be a boolean")
        diagnostic = document["diagnostic"]
        if diagnostic is not None:
            if diagnostic not in {"connectivity", "query"}:
                raise ValueError("diagnostic must be connectivity, query or null")
            if family != "metadataPolicies":
                raise ValueError("diagnostic is only available for the MetadataPolicy test")
        # A live Provider test is the only analysis that may construct a Provider,
        # and only for the MetadataPolicy family.
        if live_metadata and family != "metadataPolicies":
            raise ValueError("liveMetadata is only available for the MetadataPolicy test")
        staged = self._rules_workspace.stage_analysis_candidate(
            family,
            candidate["values"],
            actor=principal.principal_id,
            expected_revision_id=revision_id,
            expected_version=version,
            expected_digest=digest,
            object_id=candidate["objectId"],
        )
        try:
            result = self._rules_analysis.analyze(
                family,
                revision_id=staged.revision_id,
                object_id=candidate["objectId"],
                sample=sample,
                live_metadata=live_metadata,
                diagnostic=diagnostic,
            )
            response_document = result.document()
            response_document["revisionId"] = staged.revision_id
            response_document["revisionVersion"] = staged.version
            response_document["revisionDigest"] = staged.digest
            response_document["testedAt"] = datetime.now(UTC).isoformat()
            response_document["testedObject"] = {
                "family": family,
                "objectId": candidate["objectId"],
            }
            return json_response(start_response, 200, response_document)
        finally:
            self._configuration_objects._managed.release_transient_revision(staged.revision_id)

    def complete_flow(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """The separately labelled complete-flow check from Rules Overview.

        It reuses the complete Python chain and reports truthful missing-stage
        blockers. It never grants execution authority, starts work or mutates
        media; a live Metadata identity stays separately explicit.
        """

        require_empty_query(environ, "rules complete flow")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._rules_analysis is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        allowed = {
            "expectedRevisionId",
            "expectedVersion",
            "expectedDigest",
            "resourceLibraryId",
            "syntheticPath",
            "liveMetadata",
            "syntheticIdentity",
        }
        document = read_json_object(environ)
        if set(document) != allowed:
            raise ValueError("rules complete flow contains unsupported or missing fields")
        revision_id = document["expectedRevisionId"]
        version = document["expectedVersion"]
        digest = document["expectedDigest"]
        if not isinstance(revision_id, str) or not revision_id.strip():
            raise ValueError("expectedRevisionId must be a non-empty string")
        if isinstance(version, bool) or not isinstance(version, int) or version < 1:
            raise ValueError("expectedVersion must be a positive integer")
        if not isinstance(digest, str) or not digest.strip():
            raise ValueError("expectedDigest must be a non-empty string")
        library_id = document["resourceLibraryId"]
        synthetic_path = document["syntheticPath"]
        if not isinstance(library_id, str) or not library_id.strip() or len(library_id) > 128:
            raise ValueError("resourceLibraryId must be a bounded non-empty string")
        if (
            not isinstance(synthetic_path, str)
            or not synthetic_path.strip()
            or len(synthetic_path) > 4096
            or "\x00" in synthetic_path
        ):
            raise ValueError("syntheticPath must be bounded, non-empty, and NUL-free")
        live_metadata = document["liveMetadata"]
        if not isinstance(live_metadata, bool):
            raise ValueError("liveMetadata must be a boolean")
        identity = document["syntheticIdentity"]
        if identity is not None and not isinstance(identity, dict):
            raise ValueError("syntheticIdentity must be an object or null")
        if identity is not None and live_metadata:
            raise ValueError("syntheticIdentity cannot be combined with liveMetadata")
        # The complete-flow entry deliberately analyses the *current Active*
        # configuration graph rather than a staged object candidate: it is the
        # combined processing check, not one object's local test.  It therefore
        # only verifies the observed Active identity and performs no publication.
        active = self._configuration_objects._managed.active()
        if active is None:
            return error_response(
                start_response,
                409,
                "no_active_configuration",
                "no Active configuration exists; complete-flow analysis is unavailable",
                details={
                    "durableState": "active_unchanged",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "publish an Active configuration, then run the complete-flow check"
                    ),
                },
            )
        observed_version = active.revision_sequence or active.version
        if (
            revision_id != active.revision_id
            or version != observed_version
            or digest != active.digest
        ):
            return error_response(
                start_response,
                409,
                "configuration_version_conflict",
                "complete-flow analysis requires the exact current Active; reload before checking",
                details={
                    "currentRevisionId": active.revision_id,
                    "currentVersion": observed_version,
                    "currentDigest": active.digest,
                    "durableState": "active_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "reload the Active configuration, then explicitly rerun",
                },
            )
        result = self._rules_analysis.complete_flow(
            revision_id=active.revision_id,
            resource_library_id=library_id,
            synthetic_path=synthetic_path,
            live_metadata=live_metadata,
            synthetic_identity=identity,
        )
        response_document = result.document()
        response_document["revisionId"] = active.revision_id
        response_document["revisionVersion"] = observed_version
        response_document["revisionDigest"] = active.digest
        response_document["testedAt"] = datetime.now(UTC).isoformat()
        response_document["entry"] = "complete_flow_check"
        response_document["executionAuthorityGranted"] = "none"
        return json_response(start_response, 200, response_document)
