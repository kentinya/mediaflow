"""HTTP routes for managed Storage configuration and explicit read checks."""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol
from urllib.parse import parse_qs

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.configuration_values import canonical_objects
from mediaflow.application.storage_submission import StorageSubmission
from mediaflow.domain.configuration_management import (
    ConfigurationActivationConflict,
    ConfigurationObjectReferenced,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
    ResourceLibrarySaveError,
    RuntimeSnapshotUnavailable,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.pagination import parse_bounded_limit
from mediaflow.interfaces.runtime_publication import PublishSuccessor


class ApplyStoragePublication(Protocol):
    def __call__(
        self, publish: PublishSuccessor, *, refresh_on_conflict: bool
    ) -> ManagedConfigurationRevision: ...


class StorageRoutes:
    """Adapt Storage requests to managed configuration and diagnostics."""

    _STORAGE_INVENTORY_FAMILIES = ("local", "smb", "openlist", "s3", "other")

    def __init__(
        self,
        *,
        configuration_service: ManagedConfigurationService | None,
        configuration_objects: ConfigurationObjectService | None,
        apply_publication: ApplyStoragePublication,
    ) -> None:
        self._configuration_service = configuration_service
        self._configuration_objects = configuration_objects
        self._apply_publication = apply_publication

    def form_authority(
        self, environ: dict, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        require_empty_query(environ, "Storage form authority")
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        return json_response(
            start_response, 200, self._configuration_objects.storage_form_authority()
        )

    def edit_projection(
        self,
        storage_id: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        require_empty_query(environ, "Storage edit projection")
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        return json_response(
            start_response,
            200,
            self._configuration_objects.storage_edit_projection(storage_id),
        )

    def operations(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        if len(parts) == 2:
            return error_response(start_response, 404, "not_found", "route was not found")
        if parts[3:] == ["submission"]:
            if method != "GET":
                return error_response(start_response, 405, "method_not_allowed", "GET required")
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
            if query.keys() != {"submissionId"} or len(query["submissionId"]) != 1:
                raise ValueError("Storage receipt requires one submissionId")
            submission = StorageSubmission(principal.principal_id, query["submissionId"][0])
            managed = self._configuration_service
            if managed is None:
                return error_response(
                    start_response, 503, "service_unavailable", "configuration unavailable"
                )
            result = submission.read(managed)
            return json_response(
                start_response, 200, {**result, "submissionId": submission.submission_id}
            )
        if parts[2] == "storage-management" and len(parts) == 4 and parts[3] == "inventory":
            if method != "GET":
                return error_response(start_response, 405, "method_not_allowed", "GET required")
            require_permission(principal, ApiPermission.READ)
            query, family, limit, after = self._inventory_query(environ)
            return self._inventory(start_response, principal, query, family, limit, after)
        if parts[2] == "storage-management" and len(parts) == 5 and parts[3] == "storage":
            if method != "GET":
                return error_response(start_response, 405, "method_not_allowed", "GET required")
            require_empty_query(environ, "storage management detail")
            require_permission(principal, ApiPermission.READ)
            return self._detail(parts[4], start_response, principal)
        if (
            parts[2] == "storage-management"
            and len(parts) == 6
            and parts[3] == "storage"
            and parts[5] == "check"
        ):
            if method != "POST":
                return error_response(start_response, 405, "method_not_allowed", "POST required")
            require_empty_query(environ, "storage management read check")
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            if self._configuration_objects is None:
                return error_response(
                    start_response,
                    503,
                    "service_unavailable",
                    "managed configuration service is unavailable",
                )
            document = read_json_object(environ)
            if set(document) != {"expectedRevisionId", "expectedVersion"}:
                raise ValueError(
                    "Storage read check requires expectedRevisionId and expectedVersion"
                )
            expected_revision_id = document["expectedRevisionId"]
            if not isinstance(expected_revision_id, str) or not expected_revision_id.strip():
                raise ValueError("expectedRevisionId must be a non-empty string")
            expected_version = document["expectedVersion"]
            if isinstance(expected_version, bool) or not isinstance(expected_version, int):
                raise ValueError("expectedVersion must be an integer")
            return self._check(
                parts[4],
                expected_revision_id,
                expected_version,
                start_response,
                principal,
            )
        return error_response(start_response, 404, "not_found", "route was not found")

    @classmethod
    def _inventory_query(cls, environ: dict) -> tuple[str, str | None, int, str | None]:
        """Parse the bounded Storage inventory search/filter/paging query.

        Only the advertised operator fields are accepted once each; an
        unsupported, repeated or oversized value is rejected instead of being
        silently ignored, so the Web can never believe it filtered a complete
        inventory when it did not.
        """

        query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(query).difference({"q", "family", "limit", "after"}) or any(
            len(value) != 1 for value in query.values()
        ):
            raise ValueError("Storage inventory query accepts q, family, limit and after once")
        search = query.get("q", [""])[0]
        if len(search) > 256 or "\0" in search:
            raise ValueError("Storage inventory search must be at most 256 characters")
        family = query.get("family", [None])[0] or None
        if family is not None and family not in cls._STORAGE_INVENTORY_FAMILIES:
            raise ValueError("Storage inventory family is not a supported provider family")
        limit = parse_bounded_limit(query.get("limit", ["100"])[0], "Storage inventory")
        after = query.get("after", [None])[0]
        if after is not None and (not after or len(after) > 64 or "\0" in after):
            raise ValueError("Storage inventory cursor must be a bounded Storage ID")
        return search, family, limit, after

    def _inventory(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        query: str,
        family: str | None,
        limit: int,
        after: str | None,
    ) -> list[bytes]:
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        try:
            inventory = self._configuration_objects.active_storage_management(
                query=query, family=family, limit=limit, after=after
            )
        except Exception:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        manage = {
            ApiPermission.MANAGE_CONFIGURATION,
            ApiPermission.ACTIVATE_CONFIGURATION,
        }.issubset(principal.permissions)
        if not inventory.get("available"):
            return json_response(
                start_response,
                200,
                {
                    **inventory,
                    "items": [],
                    "total": 0,
                    "matched": 0,
                    "truncated": False,
                    "returned": 0,
                    "hasMore": False,
                    "nextAfter": None,
                    "families": {},
                    "actions": {
                        "check": {
                            "available": False,
                            "reason": self._unavailable_reason(inventory),
                            "method": "POST",
                            "path": None,
                            "sideEffects": "none",
                            "durableOutcome": None,
                            "nextAction": self._unavailable_next_action(inventory),
                            "requiresConfirmation": False,
                        },
                    },
                    "canManage": manage,
                    "canStartSetup": (ApiPermission.MANAGE_CONFIGURATION in principal.permissions),
                },
            )
        return json_response(
            start_response,
            200,
            {
                **inventory,
                "canStartSetup": (ApiPermission.MANAGE_CONFIGURATION in principal.permissions),
                "actions": {
                    "check": {
                        "available": False,
                        "reason": (
                            "a read check binds to exactly one selected Storage; open its "
                            "detail to run it"
                        ),
                        "method": "POST",
                        "path": None,
                        "sideEffects": "none",
                        "durableOutcome": None,
                        "nextAction": "open one Storage detail, then run its read check",
                        "requiresConfirmation": False,
                    },
                },
                "canManage": manage,
            },
        )

    @staticmethod
    def _unavailable_reason(inventory: dict) -> str:
        return {
            "no_active": "no managed Active configuration exists",
            "unavailable": "the managed Active configuration is unavailable",
            "malformed": "the managed Active configuration is unreadable",
        }.get(str(inventory.get("reason")), "the Storage inventory is unavailable")

    @staticmethod
    def _unavailable_next_action(inventory: dict) -> str:
        reason = str(inventory.get("reason"))
        if reason == "no_active":
            return (
                "complete managed configuration setup, validate the Draft, and "
                "activate it; the setup journey remains the recovery path"
            )
        if reason == "malformed":
            return "inspect configuration status and stage an explicit recovery Draft"
        return "inspect configuration status and refresh after the authority is restored"

    def _detail(
        self, storage_id: str, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        try:
            detail = self._configuration_objects.active_storage_detail(storage_id)
        except RuntimeSnapshotUnavailable as error:
            return error_response(
                start_response,
                503,
                "configuration_unavailable",
                str(error),
                details={
                    "durableState": "active_pointer_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "inspect configuration status and refresh after the authority is restored"
                    ),
                },
            )
        except LookupError:
            return error_response(start_response, 404, "not_found", "Storage was not found")
        except Exception:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        manage = ApiPermission.MANAGE_CONFIGURATION in principal.permissions
        storage = detail["storage"]
        active_identity = detail["activeConfiguration"]
        available = storage.get("enabled", True) is not False and active_identity is not None
        check_reason = None
        if not manage:
            check_reason = (
                "the connected API principal cannot run Storage checks "
                "(required permission: manage_configuration)"
            )
        elif not available:
            check_reason = "the selected Storage is disabled in the current Active configuration"
        document = {
            "storage": storage,
            "references": detail["references"],
            "activeConfiguration": active_identity,
            "actions": {
                "check": {
                    "available": manage and available,
                    "reason": check_reason,
                    "method": "POST",
                    "path": (
                        f"/api/operations/storage-management/storage/{storage_id}/check"
                        if manage and available
                        else None
                    ),
                    "sideEffects": "none",
                    "durableOutcome": (
                        "bounded read-only check evidence is persisted for this exact "
                        "revision; no Storage content changes"
                    ),
                    "nextAction": (
                        "run the read-only check after reviewing the bounded configuration"
                        if manage and available
                        else (check_reason or "this check is unavailable")
                    ),
                    "requiresConfirmation": False,
                },
            },
            "writeCapabilityNote": (
                "a read check proves connection/read access only; write access is "
                "never tested by this diagnostic"
            ),
        }
        return json_response(start_response, 200, document)

    def _check(
        self,
        storage_id: str,
        expected_revision_id: str,
        expected_version: int,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        if self._configuration_service is None or self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        active = self._configuration_service.active()
        if active is None:
            return error_response(
                start_response,
                503,
                "configuration_unavailable",
                "no managed Active configuration exists",
                details={
                    "durableState": "active_pointer_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "complete managed configuration setup before running a read check"
                    ),
                },
            )
        if (
            active.revision_id != expected_revision_id
            or (active.revision_sequence or active.version) != expected_version
        ):
            return error_response(
                start_response,
                409,
                "configuration_version_conflict",
                "the Active configuration changed since the inventory was read; "
                "refresh the inventory before retrying",
                details={
                    "durableState": "active_preserved",
                    "candidateState": "not_run",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "refresh the Storage inventory, reopen the detail, then run the check again"
                    ),
                },
            )
        try:
            self._configuration_objects.storage_check(
                active.revision_id,
                storage_id=storage_id,
                expected_version=active.revision_sequence or active.version,
                expected_digest=active.digest,
                actor=principal.principal_id,
            )
        except LookupError:
            return error_response(start_response, 404, "not_found", "Storage was not found")
        except RuntimeSnapshotUnavailable as error:
            return error_response(
                start_response,
                503,
                "configuration_unavailable",
                str(error),
                details={
                    "durableState": "active_pointer_preserved",
                    "sideEffects": "none",
                    "retrySafe": True,
                    "nextAction": (
                        "inspect configuration status and refresh after the authority is restored"
                    ),
                },
            )
        except Exception:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        response = self._configuration_objects.storage_check_evidence(
            active.revision_id, storage_id
        )
        return json_response(start_response, 200, response or {})

    def write_form(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        environ: dict,
        action: str,
        addressed_id: str | None,
    ) -> list[bytes]:
        require_empty_query(
            environ,
            {"add": "Storage Save", "edit": "Storage edit", "copy": "Storage lifecycle command"}[
                action
            ],
        )
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        objects = self._configuration_objects
        managed = self._configuration_service
        if objects is None or managed is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        document = read_json_object(environ)
        submission = None
        context = {}
        if "submissionId" in document:
            submission = StorageSubmission(principal.principal_id, document.pop("submissionId"))
            context = submission.context(
                {"action": action, "addressedId": addressed_id, "command": document}
            )
            result = submission.read(managed, request_digest=context["requestDigest"])
            if result["state"] != "UNRESOLVED":
                return self._submission_response(start_response, submission, result)

        prepared = False
        rolled_back = False

        def record_rollback() -> None:
            nonlocal rolled_back
            rolled_back = True

        try:
            authority_fields = {"expectedRevisionId", "expectedVersion", "expectedDigest"}
            fields = {"name", "type", "rootPath", "readOnly", "enabled", "options"}
            if action == "copy":
                if document.keys() == authority_fields | {"candidate"}:
                    if not isinstance(document["candidate"], dict):
                        raise ValueError("Storage copy candidate must be an object")
                    candidate = {"form_candidate": document["candidate"]}
                elif document.keys() == authority_fields | {"newStorageId", "name"}:
                    candidate = {
                        "new_storage_id": document["newStorageId"],
                        "new_name": document["name"],
                    }
                else:
                    raise ValueError(
                        "Storage copy accepts a complete candidate or newStorageId and name, "
                        "with the exact Active identity"
                    )
            else:
                if document.keys() != authority_fields | fields | {"storageId"} or (
                    action == "edit" and document["storageId"] != addressed_id
                ):
                    raise ValueError(
                        "Storage edit requires immutable matching ID and Active identity"
                        if action == "edit"
                        else "Storage Save requires only storageId, name, type, rootPath, "
                        "readOnly, enabled, options, and exact Active identity"
                    )
                candidate = {"id": document["storageId"], **{key: document[key] for key in fields}}

            options = dict(
                actor=principal.principal_id,
                expected_revision_id=document["expectedRevisionId"],
                expected_version=document["expectedVersion"],
                expected_digest=document["expectedDigest"],
            )
            if submission is not None:
                options.update(
                    audit_id=submission.audit_id,
                    audit_metadata=context,
                    on_rollback=record_rollback,
                )

            def publish(
                prepare: Callable[[ManagedConfigurationRevision], None],
            ) -> ManagedConfigurationRevision:
                def before_publish(successor: ManagedConfigurationRevision) -> None:
                    nonlocal prepared
                    prepare(successor)
                    prepared = True

                if action == "copy":
                    return objects.copy_storage_checked(
                        addressed_id, **candidate, **options, before_publish=before_publish
                    )
                return objects.save_storage(
                    candidate, edit=action == "edit", **options, before_publish=before_publish
                )

            revision = self._apply_publication(publish, refresh_on_conflict=True)
        except Exception as error:
            if submission is None:
                raise
            failure = (
                {"code": "storage_persistence_failed", "status": 503}
                if rolled_back
                else self._submission_refusal(error, publication_started=prepared)
            )
            result = (
                submission.refuse(managed, context, failure)
                if failure is not None
                else submission.read(managed, request_digest=context["requestDigest"])
            )
            return self._submission_response(start_response, submission, result)

        if submission is not None:
            result = submission.read(managed, request_digest=context["requestDigest"])
            return self._submission_response(start_response, submission, result)
        if action == "copy":
            storage_id = (
                document["candidate"]["storageId"]
                if "candidate" in document
                else document["newStorageId"]
            )
        else:
            storage_id = document["storageId"]
        return self._save_response(start_response, revision, storage_id)

    def write_lifecycle(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        environ: dict,
        action: str,
        storage_id: str,
    ) -> list[bytes]:
        removing = action == "remove"
        require_empty_query(environ, "Storage removal" if removing else "Storage lifecycle command")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        objects = self._configuration_objects
        managed = self._configuration_service
        if objects is None or managed is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )

        document = read_json_object(environ)
        submission = None
        context = {}
        if "submissionId" in document:
            submission = StorageSubmission(principal.principal_id, document.pop("submissionId"))
            context = submission.context(
                {"action": action, "addressedId": storage_id, "command": document}
            )
            result = submission.read(managed, request_digest=context["requestDigest"])
            if result["state"] != "UNRESOLVED":
                return self._submission_response(start_response, submission, result)

        prepared = False
        rolled_back = False

        def record_rollback() -> None:
            nonlocal rolled_back
            rolled_back = True

        try:
            required = {"expectedRevisionId", "expectedVersion", "expectedDigest"}
            if removing and document.keys() != required:
                raise ValueError("Storage removal requires the exact Active identity")
            if not removing and (
                document.keys() != required | {"enabled"}
                or (submission is not None and document["enabled"] is not (action == "enable"))
            ):
                raise ValueError("Storage state change requires enabled and exact Active identity")

            options = dict(
                actor=principal.principal_id,
                expected_revision_id=document["expectedRevisionId"],
                expected_version=document["expectedVersion"],
                expected_digest=document["expectedDigest"],
            )
            if submission is not None:
                options.update(
                    audit_id=submission.audit_id,
                    audit_metadata=context,
                    on_rollback=record_rollback,
                )

            def publish(
                prepare: Callable[[ManagedConfigurationRevision], None],
            ) -> ManagedConfigurationRevision:
                def before_publish(successor: ManagedConfigurationRevision) -> None:
                    nonlocal prepared
                    prepare(successor)
                    prepared = True

                if removing:
                    return objects.remove_storage_checked(
                        storage_id, **options, before_publish=before_publish
                    )
                return objects.set_storage_enabled_checked(
                    storage_id,
                    enabled=document["enabled"],
                    **options,
                    before_publish=before_publish,
                )

            revision = self._apply_publication(publish, refresh_on_conflict=False)
        except Exception as error:
            if submission is None:
                raise
            failure = (
                {"code": "storage_persistence_failed", "status": 503}
                if rolled_back
                else self._submission_refusal(error, publication_started=prepared)
            )
            result = (
                submission.refuse(managed, context, failure)
                if failure is not None
                else submission.read(managed, request_digest=context["requestDigest"])
            )
            return self._submission_response(start_response, submission, result)

        if submission is not None:
            return self._submission_response(start_response, submission, submission.read(managed))
        if not removing:
            return self._save_response(start_response, revision, storage_id)
        return json_response(
            start_response,
            200,
            {
                "removed": {"id": storage_id},
                "active": revision.summary(),
                "sideEffects": "configuration_only",
                "nextAction": (
                    "refresh the Active Storage inventory; physical contents remain unchanged"
                ),
            },
        )

    def _save_response(
        self,
        start_response: Callable,
        revision,
        storage_id: str,
    ) -> list[bytes]:
        """One bounded Add/Edit success document for the Storage workspace.

        It echoes the persisted Storage form projection (provider settings and
        approved secret-reference names only — never a secret value), the new
        immutable Active identity and the configuration-only side effect, so
        the page can refresh its inventory from the exact successor it just
        published.
        """

        storage = next(
            item
            for item in canonical_objects(revision.document, "storages")
            if item.get("id") == storage_id
        )
        return json_response(
            start_response,
            200,
            {
                "storage": {
                    **self._configuration_objects.storage_configuration_document(storage),
                    "secretReadiness": [],
                },
                "active": revision.summary(),
                "configuration": {
                    "authority": "MANAGED",
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "digest": revision.digest,
                },
                "sideEffects": "configuration_only",
                "nextAction": (
                    "refresh the Active Storage inventory; the published successor is the "
                    "configuration runtime consumes"
                ),
            },
        )

    @staticmethod
    def _submission_response(
        start_response: Callable, submission: StorageSubmission, result: dict
    ) -> list[bytes]:
        status = {"COMMITTED": 200, "MISMATCH": 409, "UNRESOLVED": 503}.get(result["state"])
        if status is None:
            status = result["failure"]["status"]
        return json_response(
            start_response, status, {**result, "submissionId": submission.submission_id}
        )

    @staticmethod
    def _submission_refusal(error, *, publication_started):
        if isinstance(error, (ConfigurationActivationConflict, ConfigurationVersionConflict)):
            return {"code": "configuration_version_conflict", "status": 409}
        if publication_started:
            return None
        if isinstance(error, ConfigurationObjectReferenced):
            return {"code": "configuration_object_referenced", "status": 409}
        if isinstance(error, ResourceLibrarySaveError):
            failure = {"code": error.code, "status": error.status}
            if error.code == "storage_disable_referenced":
                failure["nextAction"] = error.next_action
            return failure
        if isinstance(error, RuntimeSnapshotUnavailable):
            reason = (
                "active_unavailable"
                if error.reason == "active_missing" and error.revision_id is not None
                else error.reason
            )
            return {"code": "configuration_unavailable", "status": 503, "reason": reason}
        if isinstance(error, ValueError):
            return {"code": "invalid_request", "status": 400}
        return None
