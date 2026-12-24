"""HTTP routes for system status and managed Settings."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.system_settings import SystemSettingsService
from mediaflow.domain.configuration_management import RuntimeSnapshotUnavailable
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.system_settings import SystemSettings, SystemSettingsEdit
from mediaflow.infrastructure.configuration_snapshot import (
    ConfigurationSnapshot,
    build_management_configuration_snapshot,
)
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)

PublishSettings = Callable[[Callable[[object], None]], SystemSettings]


class SystemRoutes:
    def __init__(
        self,
        configuration_service: ManagedConfigurationService | None,
        system_settings: SystemSettingsService | None,
        *,
        management_only: bool,
        apply_settings_publication: Callable[[PublishSettings], SystemSettings],
    ) -> None:
        self._configuration_service = configuration_service
        self._system_settings = system_settings
        self._management_only = management_only
        self._apply_settings_publication = apply_settings_publication

    def dispatch(
        self,
        path: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        *,
        system_status: ConfigurationSnapshot | None,
    ) -> list[bytes] | None:
        if path == ["status"]:
            return self._status(method, environ, start_response, principal, system_status)
        if path == ["settings"]:
            if method == "GET":
                return self._read_settings(environ, start_response, principal)
            if method == "PUT":
                return self._publish_settings(environ, start_response, principal)
        if path == ["settings", "reconcile"] and method == "GET":
            return self._reconcile_settings(environ, start_response, principal)
        return None

    def _status(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        system_status: ConfigurationSnapshot | None,
    ) -> list[bytes]:
        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        require_empty_query(environ, "system status")
        require_permission(principal, ApiPermission.READ)
        if system_status is None:
            if self._management_only and self._configuration_service is not None:
                return json_response(
                    start_response,
                    200,
                    build_management_configuration_snapshot(
                        self._configuration_service.status_document()
                    ).as_document(),
                )
            return error_response(
                start_response, 503, "service_unavailable", "system status is unavailable"
            )
        return json_response(start_response, 200, system_status.as_document())

    def _read_settings(
        self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._system_settings is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "system settings service is unavailable",
            )
        query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        revision_id = query.get("revisionId", [None])[0]
        try:
            settings = self._system_settings.read_draft_or_active(revision_id)
        except RuntimeSnapshotUnavailable as error:
            return error_response(
                start_response,
                503,
                "system_settings_unavailable",
                str(error),
                details={
                    "durableState": "system_settings_not_available",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": "activate a managed configuration to access system settings",
                },
            )
        projection = settings.as_projection()
        projection["authority"] = (
            "MANAGED"
            if settings.is_active
            else ("MANAGEMENT_BOOTSTRAP" if self._management_only else "MANAGED")
        )
        projection["consumption"] = self._system_settings.consumption_evidence()
        return json_response(start_response, 200, projection)

    def _reconcile_settings(
        self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._system_settings is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "system settings service is unavailable",
            )
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values) != {"submissionId"} or len(values["submissionId"]) != 1:
            raise ValueError("settings reconciliation requires one submissionId")
        result = self._system_settings.reconcile(
            actor=principal.principal_id,
            submission_id=values["submissionId"][0],
        )
        return json_response(start_response, 200, result)

    def _publish_settings(
        self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._system_settings is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "system settings service is unavailable",
            )
        document = read_json_object(environ)
        retired_draft_fields = {"revisionId", "expectedVersion", "fromActive"}
        if retired_draft_fields.intersection(document):
            raise ValueError(
                "draft settings edit parameters are retired; apply changes to the "
                "current Active configuration instead"
            )
        if not document:
            raise ValueError("system settings apply requires at least one setting")
        submission_id = document.get("submissionId")
        if submission_id is not None and (
            not isinstance(submission_id, str) or not submission_id.strip()
        ):
            raise ValueError("submissionId must be a non-empty string")
        if "reconcile" in document:
            raise ValueError(
                "settings reconciliation is a read-only GET; it is not a publish request"
            )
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
        edits = self._extract_system_settings_edits(document)
        updated = self._apply_settings_publication(
            lambda prepare: self._system_settings.publish(
                edits=edits,
                actor=principal.principal_id,
                expected_active_revision_id=expected_revision_id,
                expected_active_version=expected_version,
                expected_active_digest=expected_digest,
                submission_id=submission_id,
                before_publish=prepare,
            )
        )
        response = updated.as_projection()
        response["authority"] = "MANAGED"
        response["published"] = True
        response["consumption"] = self._system_settings.consumption_evidence()
        return json_response(start_response, 200, response)

    @staticmethod
    def _extract_system_settings_edits(
        document: dict[str, object],
    ) -> tuple[SystemSettingsEdit, ...]:
        if not isinstance(document, dict):
            raise ValueError("request body must be a JSON object")

        if "edits" in document:
            raw_edits = document["edits"]
            if not isinstance(raw_edits, list) or not raw_edits:
                raise ValueError("'edits' must be a non-empty array of objects")
            edits = []
            for item in raw_edits:
                if not isinstance(item, dict):
                    raise ValueError("each edit must be an object")
                field_path = item.get("fieldPath") or item.get("field")
                if not isinstance(field_path, str) or not field_path:
                    raise ValueError("edit fieldPath is required")
                edits.append(SystemSettingsEdit(field_path, item.get("value")))
            return tuple(edits)

        raw_settings = document.get("settings") if "settings" in document else document
        if not isinstance(raw_settings, dict):
            raise ValueError("'settings' must be an object")

        meta_keys = {
            "expectedVersion",
            "expectedActiveVersion",
            "expectedActiveRevisionId",
            "expectedActiveDigest",
            "revisionId",
            "fromActive",
            "settings",
            "submissionId",
            "reconcile",
        }

        edits = []

        def _flatten(d: dict[str, object], prefix: str = "") -> None:
            for key, val in d.items():
                if prefix == "" and key in meta_keys:
                    continue
                path = f"{prefix}.{key}" if prefix else key
                if isinstance(val, dict):
                    _flatten(val, path)
                else:
                    edits.append(SystemSettingsEdit(path, val))

        _flatten(raw_settings)
        if not edits:
            raise ValueError("at least one system setting edit is required")
        return tuple(edits)
