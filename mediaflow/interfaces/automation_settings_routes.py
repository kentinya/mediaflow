"""HTTP interface for checked Automation engine settings and exact request readback."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import Generic, TypeVar

from mediaflow.application.automation_settings import (
    AutomationSettingsPublicationError,
    AutomationSettingsService,
)
from mediaflow.domain.configuration_management import (
    ConfigurationActivationConflict,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)

_Binding = TypeVar("_Binding")
_Audit = Callable[[dict, str | None, ResolvedApiPrincipal, str, str, str, str, int], None]


class AutomationSettingsRoutes(Generic[_Binding]):
    def __init__(
        self,
        service: AutomationSettingsService | None,
        *,
        binding_lock: AbstractContextManager[object],
        refresh_binding: Callable[[], object],
        prepare_binding: Callable[[ManagedConfigurationRevision], _Binding],
        adopt_binding: Callable[[_Binding], None],
        audit: _Audit,
    ) -> None:
        self._service = service
        self._binding_lock = binding_lock
        self._refresh_binding = refresh_binding
        self._prepare_binding = prepare_binding
        self._adopt_binding = adopt_binding
        self._audit = audit

    def dispatch(
        self,
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        """Read, publish or reconcile the focused engine settings."""

        service = self._service
        if service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        if method == "GET":
            require_permission(principal, ApiPermission.READ)
            require_empty_query(environ, "automation engine settings")
            document = service.read()
            document["authority"] = "MANAGED"
            document["canManage"] = ApiPermission.MANAGE_CONFIGURATION in getattr(
                principal, "permissions", frozenset()
            )
            return json_response(start_response, 200, document)
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        document = read_json_object(environ)
        expected: dict[str, object] = {}
        for key in ("expectedRevisionId", "expectedRevisionVersion", "expectedDigest"):
            value = document.pop(key, None)
            if value is None:
                continue
            if key == "expectedRevisionVersion":
                if isinstance(value, bool) or not isinstance(value, int):
                    raise ValueError(f"{key} must be an integer")
            elif not isinstance(value, str):
                raise ValueError(f"{key} must be a string")
            expected[key] = value
        # The client-generated submission identity names exactly this request, so
        # a lost response is reconciled against *its own* durable evidence rather
        # than against equal values that another writer published.
        submission_id = document.pop("submissionId", None)
        # An unknown submission is reconciled by reading durable evidence, never
        # by re-submitting the mutation automatically.
        if document.pop("reconcile", False) is True:
            payload = document.pop("settings", document)
            result = service.reconcile(
                payload,
                actor=principal.principal_id,
                submission_id=submission_id,
            )
            return json_response(start_response, 200, result)
        prepared: list[_Binding] = []
        with self._binding_lock:
            # Pin this process to the same save-time Active the predecessor was
            # observed from, exactly like every other checked Save.
            self._refresh_binding()
            try:
                result = service.save(
                    document,
                    actor=principal.principal_id,
                    expected_revision_id=expected.get("expectedRevisionId"),  # type: ignore[arg-type]
                    expected_version=expected.get("expectedRevisionVersion"),  # type: ignore[arg-type]
                    expected_digest=expected.get("expectedDigest"),  # type: ignore[arg-type]
                    submission_id=submission_id,  # type: ignore[arg-type]
                    before_publish=lambda revision: prepared.append(
                        self._prepare_binding(revision)
                    ),
                )
            except (ConfigurationActivationConflict, ConfigurationVersionConflict):
                # The repository fences concurrency authoritatively: consume the
                # winning Active before returning the stale/conflict result.
                self._refresh_binding()
                raise
            except AutomationSettingsPublicationError as error:
                self._audit(
                    environ,
                    None,
                    principal,
                    method,
                    "/api/operations/automation/settings",
                    "automation-engine-settings",
                    "conflict" if error.status < 500 else "error",
                    error.status,
                )
                return error_response(
                    start_response,
                    error.status,
                    error.code,
                    str(error),
                    details=error.details,
                )
            if result.get("published") is True:
                if len(prepared) != 1:
                    # Publication prepared no binding: this process must not claim
                    # it now serves the new Active.
                    self._refresh_binding()
                    raise AutomationSettingsPublicationError(
                        "automation_settings_runtime_failed",
                        "the successor runtime binding was not prepared; the previous Active "
                        "remains in use",
                        status=503,
                        stage="prepare",
                        durable_state="active_preserved",
                        side_effects=(
                            "successor_draft_and_read_only_evidence_retained; "
                            "Active pointer unchanged"
                        ),
                        next_action=(
                            "correct the runtime configuration, refresh the published values and "
                            "save again"
                        ),
                    )
                # Publish the newly prepared runtime binding exactly like every
                # other checked Save, so this API process then reads the new Active.
                self._adopt_binding(prepared[0])
        result["sideEffects"] = result.get("sideEffects", "none")
        result["readback"] = service.read()
        return json_response(start_response, 201 if result.get("published") else 200, result)
