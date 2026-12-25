"""HTTP routes for managed configuration, whole-document publication and package exchange."""

from __future__ import annotations

import json
from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.package_exchange import PackageExchangeService
from mediaflow.application.system_settings import SystemSettingsService
from mediaflow.domain.configuration_management import (
    ManagedConfigurationRevision,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.package_exchange import MAX_CONFIGURATION_PACKAGE_BYTES, PackageExchangeError
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.configuration_diagnostic_routes import ConfigurationDiagnosticRoutes
from mediaflow.interfaces.configuration_object_routes import ConfigurationObjectRoutes
from mediaflow.interfaces.runtime_publication import PublishSuccessor


class ConfigurationRoutes:
    def __init__(
        self,
        *,
        configuration_service: ManagedConfigurationService | None,
        configuration_objects: ConfigurationObjectService | None,
        package_exchange: PackageExchangeService | None,
        system_settings: SystemSettingsService | None,
        objects: ConfigurationObjectRoutes,
        status_document: Callable[[ResolvedApiPrincipal], dict[str, object]],
        apply_document_publication: Callable[[PublishSuccessor], ManagedConfigurationRevision],
    ) -> None:
        self._configuration_service = configuration_service
        self._configuration_objects = configuration_objects
        self._package_exchange = package_exchange
        self._system_settings = system_settings
        self._objects = objects
        self._diagnostics = ConfigurationDiagnosticRoutes(configuration_objects)
        self._configuration_status_document = status_document
        self._apply_document_publication = apply_document_publication

    def dispatch(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes] | None:
        path = parts[2:]
        if path in ([], ["status"]):
            return self._status(method, environ, start_response, principal, check_query=bool(path))
        if path == ["publish"]:
            return self._publish(method, environ, start_response, principal)
        if path[:1] == ["packages"]:
            return self._packages(path[1:], method, environ, start_response, principal)
        if len(path) >= 2 and path[0] == "revisions":
            revision_id = path[1]
            resource = path[2:]
            if method == "GET":
                if not resource:
                    return self._revision(start_response, principal, revision_id)
                if resource == ["settings"]:
                    return self._revision_settings(start_response, principal, revision_id)
            if resource[:1] == ["objects"]:
                response = self._objects.dispatch(
                    resource[1:], method, environ, start_response, principal, revision_id
                )
                if response is not None:
                    return response
            response = self._diagnostics.dispatch(
                resource, method, environ, start_response, principal, revision_id
            )
            if response is not None:
                return response
        return None

    def _status(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        *,
        check_query: bool,
    ) -> list[bytes]:
        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        if check_query:
            require_empty_query(environ, "configuration status")
        require_permission(principal, ApiPermission.READ)
        if self._configuration_service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        return json_response(
            start_response,
            200,
            self._configuration_status_document(principal),
        )

    def _publish(
        self, method: str, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        if method != "POST":
            return error_response(start_response, 405, "method_not_allowed", "POST required")
        require_empty_query(environ, "configuration publication")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_service is None or self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ, max_bytes=MAX_CONFIGURATION_PACKAGE_BYTES)
        allowed = {
            "document",
            "expectedActiveRevisionId",
            "expectedActiveVersion",
            "expectedActiveDigest",
            "replaceActive",
            "submissionId",
        }
        if set(document).difference(allowed) or not isinstance(document.get("document"), dict):
            raise ValueError(
                "configuration publication requires a document and the exact Active identity"
            )
        submission_id = document.get("submissionId")
        if submission_id is not None and (
            not isinstance(submission_id, str) or not submission_id.strip()
        ):
            raise ValueError("submissionId must be a non-empty string")
        expected_revision_id = document.get("expectedActiveRevisionId")
        if expected_revision_id is not None and not isinstance(expected_revision_id, str):
            raise ValueError("expectedActiveRevisionId must be a string")
        expected_version = document.get("expectedActiveVersion")
        if expected_version is not None and (
            isinstance(expected_version, bool) or not isinstance(expected_version, int)
        ):
            raise ValueError("expectedActiveVersion must be an integer")
        expected_digest = document.get("expectedActiveDigest")
        if expected_digest is not None and not isinstance(expected_digest, str):
            raise ValueError("expectedActiveDigest must be a string")
        replace_active = document.get("replaceActive", False)
        if not isinstance(replace_active, bool):
            raise ValueError("replaceActive must be boolean")
        try:
            revision = self._apply_document_publication(
                lambda prepare: self._configuration_objects.publish_document(
                    document["document"],
                    actor=principal.principal_id,
                    expected_active_revision_id=expected_revision_id,
                    expected_active_version=expected_version,
                    expected_active_digest=expected_digest,
                    replace_active=replace_active,
                    audit_context=(
                        {
                            "kind": "configuration_document",
                            "objectId": "configuration",
                            "action": "configuration_publish",
                            "submissionId": submission_id,
                        }
                        if submission_id is not None
                        else None
                    ),
                    before_publish=prepare,
                )
            )
        except Exception as error:
            if submission_id is not None and self._system_settings is not None:
                self._system_settings.record_submission_outcome(
                    actor=principal.principal_id,
                    submission_id=submission_id,
                    stage="publish",
                    next_action=(
                        "review the reported condition and the current Active, "
                        "then publish the intended document again deliberately"
                    ),
                    kind="configuration_document",
                    object_id="configuration",
                    action="configuration_publish",
                    extra={"code": type(error).__name__},
                )
            raise
        response = revision.summary()
        response["published"] = True
        if submission_id is not None:
            response["submissionId"] = submission_id
        response["nextAction"] = "当前运行时已按新 Active 重新绑定"
        return json_response(start_response, 200, response)

    def _packages(
        self,
        path: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        if self._package_exchange is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "configuration package exchange service is unavailable",
                details={
                    "durableState": "no_package_state_changed",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": ("restore the managed configuration service, then retry"),
                },
            )
        if not path:
            if method == "GET":
                require_empty_query(environ, "package exchange status")
                require_permission(principal, ApiPermission.READ)
                return json_response(
                    start_response,
                    200,
                    self._package_exchange.status_document(),
                )
            if method == "POST":
                require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
                require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
                package_value, _recovery, submission_id = self._package_import_request(environ)
                try:
                    result = self._package_exchange.import_configuration(
                        package_value,
                        actor=principal.principal_id,
                        submission_id=submission_id,
                    )
                except Exception as error:
                    if submission_id is not None and self._system_settings is not None:
                        self._system_settings.record_submission_outcome(
                            actor=principal.principal_id,
                            submission_id=submission_id,
                            stage="import",
                            next_action=(
                                "review the reported condition and the current Active, "
                                "then import an appropriate package deliberately"
                            ),
                            kind="configuration_package",
                            object_id="configuration",
                            action="configuration_package_import",
                            extra={"code": type(error).__name__},
                        )
                    raise
                return json_response(
                    start_response,
                    201 if result.get("action") == "created" else 200,
                    result,
                )
            return error_response(start_response, 405, "method_not_allowed", "GET or POST required")
        if path == ["export", "configuration"] and method == "GET":
            require_permission(principal, ApiPermission.READ)
            values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if set(values).difference({"revisionId"}) or any(
                len(value) != 1 for value in values.values()
            ):
                raise ValueError("configuration package export accepts one optional revisionId")
            revision_id = values.get("revisionId", [None])[0]
            if revision_id is not None and (
                not isinstance(revision_id, str) or not revision_id.strip()
            ):
                raise ValueError("configuration package revisionId must be non-empty")
            package = self._package_exchange.export_configuration(
                actor=principal.principal_id,
                revision_id=revision_id,
            )
            return json_response(start_response, 200, package)
        if path == ["export", "results"] and method == "GET":
            require_permission(principal, ApiPermission.READ)
            values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if set(values).difference({"taskId", "limit"}) or any(
                len(value) != 1 for value in values.values()
            ):
                raise ValueError("result package export accepts taskId and one limit field")
            task_id = values.get("taskId", [None])[0]
            if not isinstance(task_id, str) or not task_id.strip():
                raise ValueError("result package export requires a non-empty taskId")
            try:
                limit = int(values.get("limit", ["100"])[0])
            except ValueError as error:
                raise ValueError("result package limit must be an integer") from error
            package = self._package_exchange.export_results(
                actor=principal.principal_id,
                task_id=task_id,
                limit=limit,
            )
            return json_response(start_response, 200, package)
        return error_response(start_response, 404, "not_found", "package route was not found")

    def _revision(
        self, start_response: Callable, principal: ResolvedApiPrincipal, revision_id: str
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        return json_response(
            start_response,
            200,
            self._configuration_service.detail(revision_id),
        )

    def _revision_settings(
        self, start_response: Callable, principal: ResolvedApiPrincipal, revision_id: str
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._system_settings is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "system settings service is unavailable",
            )
        try:
            settings = self._system_settings.read_draft_or_active(revision_id)
        except RuntimeSnapshotUnavailable as error:
            return error_response(
                start_response,
                404 if "not found" in str(error).lower() else 503,
                "system_settings_unavailable",
                str(error),
                details={
                    "durableState": "revision_not_available",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "check the revision ID and try again",
                },
            )
        projection = settings.as_projection()
        projection["authority"] = "MANAGED"
        projection["consumption"] = self._system_settings.consumption_evidence()
        return json_response(start_response, 200, projection)

    @staticmethod
    def _package_import_request(
        environ: dict,
    ) -> tuple[object, dict[str, object] | None, str | None]:
        raw_length = environ.get("CONTENT_LENGTH", "0") or "0"
        try:
            length = int(raw_length)
        except ValueError as error:
            raise PackageExchangeError(
                "package import Content-Length is invalid",
                code="invalid_request",
                status=400,
                durable_state="no_configuration_changed",
                next_action="resend the package with a valid Content-Length",
            ) from error
        if length <= 0 or length > MAX_CONFIGURATION_PACKAGE_BYTES:
            raise PackageExchangeError(
                "package import body exceeds the bounded package size",
                code="package_too_large",
                status=413,
                durable_state="no_configuration_changed",
                next_action="import a supported bounded configuration package",
            )
        raw = environ["wsgi.input"].read(length)
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise PackageExchangeError(
                "package import body is not valid JSON",
                code="invalid_schema",
                status=422,
                durable_state="no_configuration_changed",
                next_action="import an unmodified JSON configuration package",
            ) from error
        if not isinstance(value, dict):
            raise PackageExchangeError(
                "package import body must be a JSON object",
                code="invalid_schema",
                status=422,
                durable_state="no_configuration_changed",
                next_action="import an unmodified JSON configuration package",
            )
        if "package" in value:
            allowed = {"package", "submissionId"}
            if set(value).difference(allowed):
                raise PackageExchangeError(
                    "package import request contains unsupported fields",
                    code="invalid_request",
                    status=422,
                    durable_state="no_configuration_changed",
                    next_action="send only the exact configuration package",
                )
            package_value = value["package"]
            recovery = value.get("recovery")
            submission_id = value.get("submissionId")
            if submission_id is not None and (
                not isinstance(submission_id, str) or not submission_id.strip()
            ):
                raise PackageExchangeError(
                    "package import submissionId must be a non-empty string",
                    code="invalid_request",
                    status=422,
                    durable_state="no_configuration_changed",
                    next_action="resend the package with a valid request identity",
                )
        else:
            package_value = value
            recovery = None
            submission_id = None
        if not isinstance(package_value, dict):
            raise PackageExchangeError(
                "configuration package must be an object",
                code="invalid_schema",
                status=422,
                durable_state="no_configuration_changed",
                next_action="import a supported configuration package",
            )
        if recovery is not None:
            raise PackageExchangeError(
                "package import does not accept recovery/draft authority",
                code="invalid_request",
                status=422,
                durable_state="no_configuration_changed",
                next_action="send only the exact configuration package",
            )
        return package_value, recovery, submission_id
