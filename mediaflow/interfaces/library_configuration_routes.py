"""HTTP routes for ResourceLibrary and MediaLibrary configuration."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_values import canonical_objects
from mediaflow.domain.configuration_management import (
    ManagedConfigurationRevision,
    ResourceLibrarySaveError,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.runtime_publication import BindingPreparationError, PublishSuccessor


class LibraryConfigurationRoutes:
    """Serve library forms and reference-checked configuration publications."""

    _RESOURCE_LIBRARY_POLICY_KEYS = ("includeRules", "excludeRules", "stability")

    def __init__(
        self,
        configuration_objects: ConfigurationObjectService | None,
        apply_publication: Callable[
            [PublishSuccessor, BindingPreparationError], ManagedConfigurationRevision
        ],
    ) -> None:
        self._configuration_objects = configuration_objects
        self._apply_publication = apply_publication

    def dispatch(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes] | None:
        if (
            len(parts) == 4
            and parts[:2] == ["api", "resource-libraries"]
            and parts[3] == "edit"
            and method == "GET"
        ):
            return self._resource_edit(environ, start_response, principal, parts[2])
        if len(parts) == 3 and parts[:2] == ["api", "resource-libraries"] and method == "PUT":
            return self._save_resource(environ, start_response, principal, parts[2])
        if parts == ["api", "resource-libraries"] and method == "POST":
            return self._create_resource(environ, start_response, principal)
        if (
            len(parts) == 4
            and parts[:2] == ["api", "resource-libraries"]
            and parts[3] == "removal-preview"
            and method == "GET"
        ):
            return self._resource_removal_preview(environ, start_response, principal, parts[2])
        if len(parts) == 3 and parts[:2] == ["api", "resource-libraries"] and method == "DELETE":
            return self._remove_resource(environ, start_response, principal, parts[2])
        if (
            len(parts) == 4
            and parts[:2] == ["api", "media-libraries"]
            and parts[3] == "edit"
            and method == "GET"
        ):
            return self._media_edit(environ, start_response, principal, parts[2])
        if len(parts) == 3 and parts[:2] == ["api", "media-libraries"] and method == "PUT":
            return self._save_media(environ, start_response, principal, parts[2])
        if parts == ["api", "media-libraries"] and method == "POST":
            return self._create_media(environ, start_response, principal)
        if (
            len(parts) == 4
            and parts[:2] == ["api", "media-libraries"]
            and parts[3] == "removal-preview"
            and method == "GET"
        ):
            return self._media_removal_preview(environ, start_response, principal, parts[2])
        if len(parts) == 3 and parts[:2] == ["api", "media-libraries"] and method == "DELETE":
            return self._remove_media(environ, start_response, principal, parts[2])
        return None

    def _resource_edit(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_empty_query(environ, "ResourceLibrary edit projection")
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
            self._configuration_objects.resource_library_edit_projection(library_id),
        )

    def _save_resource(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_empty_query(environ, "ResourceLibrary edit")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        document = read_json_object(environ)
        policy_keys = set(self._RESOURCE_LIBRARY_POLICY_KEYS)
        allowed = {
            "resourceLibraryId",
            "name",
            "enabled",
            "storageId",
            "storagePath",
            "expectedRevisionId",
            "expectedVersion",
            "expectedDigest",
        } | policy_keys
        required = allowed.difference(policy_keys)
        if (
            not required.issubset(document)
            or set(document).difference(allowed)
            or document["resourceLibraryId"] != library_id
        ):
            raise ValueError(
                "ResourceLibrary edit requires immutable matching ID and Active identity"
            )
        candidate = {
            "id": library_id,
            "name": document["name"],
            "enabled": document["enabled"],
            "storageId": document["storageId"],
            "storagePath": document["storagePath"],
        }
        for key in policy_keys:
            if key in document:
                candidate[key] = document[key]
        revision = self._apply_publication(
            lambda prepare: self._configuration_objects.save_resource_library(
                candidate,
                actor=principal.principal_id,
                before_publish=prepare,
                expected_revision_id=document["expectedRevisionId"],
                expected_version=document["expectedVersion"],
                expected_digest=document["expectedDigest"],
                edit=True,
            ),
            lambda _revision: ResourceLibrarySaveError(
                "resource_library_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
            ),
        )
        resource = next(
            item
            for item in canonical_objects(revision.document, "resourceLibraries")
            if item.get("id") == library_id
        )
        return json_response(
            start_response,
            200,
            {
                "resourceLibrary": {
                    key: resource.get(key)
                    for key in ("id", "name", "storageId", "storagePath", "enabled")
                }
                | {
                    key: resource.get(key)
                    for key in self._RESOURCE_LIBRARY_POLICY_KEYS
                    if key in resource
                },
                "active": revision.summary(),
                "configuration": {
                    "authority": "MANAGED",
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "digest": revision.digest,
                },
                "sideEffects": "configuration_only",
            },
        )

    def _create_resource(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        require_empty_query(environ, "Files ResourceLibrary Save")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        document = read_json_object(environ)
        policy_keys = set(self._RESOURCE_LIBRARY_POLICY_KEYS)
        required = {
            "resourceLibraryId",
            "name",
            "enabled",
            "storageId",
            "storagePath",
        }
        allowed = required | policy_keys
        if not required.issubset(document) or not set(document).issubset(allowed):
            raise ValueError(
                "ResourceLibrary Save requires resourceLibraryId, name, enabled, storageId, "
                "storagePath, and the optional includeRules/excludeRules/stability policy"
            )
        candidate = {
            "id": document["resourceLibraryId"],
            "name": document["name"],
            "enabled": document["enabled"],
            "storageId": document["storageId"],
            "storagePath": document["storagePath"],
        }
        for key in policy_keys:
            if key in document:
                candidate[key] = document[key]
        revision = self._apply_publication(
            lambda prepare: self._configuration_objects.save_resource_library(
                candidate,
                actor=principal.principal_id,
                before_publish=prepare,
            ),
            lambda revision: ResourceLibrarySaveError(
                "resource_library_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                revision_id=revision.revision_id,
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry Save",
            ),
        )
        resource = next(
            item
            for item in canonical_objects(revision.document, "resourceLibraries")
            if item.get("id") == candidate["id"]
        )
        return json_response(
            start_response,
            200,
            {
                "resourceLibrary": {
                    "id": resource["id"],
                    "name": resource["name"],
                    "storageId": resource["storageId"],
                    "storagePath": resource.get("storagePath", ""),
                    "enabled": resource["enabled"],
                }
                | {
                    key: resource.get(key)
                    for key in self._RESOURCE_LIBRARY_POLICY_KEYS
                    if key in resource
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
                    "refresh the Active ResourceLibrary list and browse the selected library"
                    if resource["enabled"]
                    else "refresh the Active ResourceLibrary list; this disabled library "
                    "is not browseable"
                ),
            },
        )

    def _resource_removal_preview(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        require_empty_query(environ, "ResourceLibrary removal preview")
        document = self._configuration_objects.resource_library_removal_evidence(library_id)
        return json_response(start_response, 200, document)

    def _remove_resource(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_empty_query(environ, "ResourceLibrary removal")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        # The removal confirmation must carry the exact Active revision
        # identity the operator previewed; the backend rejects stale,
        # mismatched, missing or disabled selections before any successor
        # work begins.
        confirmation = read_json_object(environ)
        required_confirmation = {
            "expectedRevisionId",
            "expectedVersion",
            "expectedDigest",
            "expectedLibraryId",
        }
        if set(confirmation) != required_confirmation:
            raise ValueError(
                "ResourceLibrary removal requires the previewed Active revision "
                "evidence and the selected library identity"
            )
        revision = self._apply_publication(
            lambda prepare: self._configuration_objects.remove_resource_library(
                library_id,
                actor=principal.principal_id,
                expected_revision_id=confirmation["expectedRevisionId"],
                expected_version=confirmation["expectedVersion"],
                expected_digest=confirmation["expectedDigest"],
                expected_library_id=confirmation["expectedLibraryId"],
                before_publish=prepare,
            ),
            lambda revision: ResourceLibrarySaveError(
                "resource_library_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                revision_id=revision.revision_id,
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry removal",
            ),
        )
        return json_response(
            start_response,
            200,
            {
                "removed": {"id": library_id},
                "active": revision.summary(),
                "configuration": {
                    "authority": "MANAGED",
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "digest": revision.digest,
                },
                "sideEffects": "configuration_only",
                "nextAction": (
                    "refresh the Active ResourceLibrary list and select another enabled library"
                ),
            },
        )

    def _media_edit(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_empty_query(environ, "MediaLibrary edit projection")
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
            self._configuration_objects.media_library_edit_projection(library_id),
        )

    def _save_media(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_empty_query(environ, "MediaLibrary edit")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        document = read_json_object(environ)
        allowed = {
            "mediaLibraryId",
            "name",
            "enabled",
            "storageId",
            "rootPath",
            "expectedRevisionId",
            "expectedVersion",
            "expectedDigest",
        }
        if set(document) != allowed or document["mediaLibraryId"] != library_id:
            raise ValueError("MediaLibrary edit requires immutable matching ID and Active identity")
        candidate = {
            "id": library_id,
            "name": document["name"],
            "enabled": document["enabled"],
            "storageId": document["storageId"],
            "rootPath": document["rootPath"],
        }
        revision = self._apply_publication(
            lambda prepare: self._configuration_objects.save_media_library(
                candidate,
                actor=principal.principal_id,
                before_publish=prepare,
                expected_revision_id=document["expectedRevisionId"],
                expected_version=document["expectedVersion"],
                expected_digest=document["expectedDigest"],
                edit=True,
            ),
            lambda _revision: ResourceLibrarySaveError(
                "media_library_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
            ),
        )
        library = next(
            item
            for item in canonical_objects(revision.document, "mediaLibraries")
            if item.get("id") == library_id
        )
        return json_response(
            start_response,
            200,
            {
                "mediaLibrary": {
                    key: library.get(key)
                    for key in ("id", "name", "storageId", "rootPath", "enabled")
                },
                "active": revision.summary(),
                "configuration": {
                    "authority": "MANAGED",
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "digest": revision.digest,
                },
                "sideEffects": "configuration_only",
            },
        )

    def _create_media(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        require_empty_query(environ, "MediaLibrary Save")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        document = read_json_object(environ)
        allowed = {"mediaLibraryId", "name", "enabled", "storageId", "rootPath"}
        if set(document) != allowed:
            raise ValueError(
                "MediaLibrary Save requires only mediaLibraryId, name, enabled, "
                "storageId, and rootPath"
            )
        candidate = {
            "id": document["mediaLibraryId"],
            "name": document["name"],
            "enabled": document["enabled"],
            "storageId": document["storageId"],
            "rootPath": document["rootPath"],
        }
        revision = self._apply_publication(
            lambda prepare: self._configuration_objects.save_media_library(
                candidate,
                actor=principal.principal_id,
                before_publish=prepare,
            ),
            lambda revision: ResourceLibrarySaveError(
                "media_library_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                revision_id=revision.revision_id,
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry Save",
            ),
        )
        library = next(
            item
            for item in canonical_objects(revision.document, "mediaLibraries")
            if item.get("id") == candidate["id"]
        )
        return json_response(
            start_response,
            200,
            {
                "mediaLibrary": {
                    "id": library["id"],
                    "name": library["name"],
                    "storageId": library["storageId"],
                    "rootPath": library.get("rootPath", ""),
                    "enabled": library["enabled"],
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
                    "refresh the Active MediaLibrary list and browse the selected library"
                    if library["enabled"]
                    else "refresh the Active MediaLibrary list; this disabled library "
                    "is not browseable"
                ),
            },
        )

    def _media_removal_preview(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        require_empty_query(environ, "MediaLibrary removal preview")
        document = self._configuration_objects.media_library_removal_evidence(library_id)
        return json_response(start_response, 200, document)

    def _remove_media(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        library_id: str,
    ) -> list[bytes]:
        require_empty_query(environ, "MediaLibrary removal")
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration object service is unavailable",
            )
        # The removal confirmation must carry the exact Active revision
        # identity the operator previewed; the backend rejects stale,
        # mismatched, missing or disabled selections before any successor
        # work begins.
        confirmation = read_json_object(environ)
        required_confirmation = {
            "expectedRevisionId",
            "expectedVersion",
            "expectedDigest",
            "expectedLibraryId",
        }
        if set(confirmation) != required_confirmation:
            raise ValueError(
                "MediaLibrary removal requires the previewed Active revision "
                "evidence and the selected library identity"
            )
        revision = self._apply_publication(
            lambda prepare: self._configuration_objects.remove_media_library(
                library_id,
                actor=principal.principal_id,
                expected_revision_id=confirmation["expectedRevisionId"],
                expected_version=confirmation["expectedVersion"],
                expected_digest=confirmation["expectedDigest"],
                expected_library_id=confirmation["expectedLibraryId"],
                before_publish=prepare,
            ),
            lambda revision: ResourceLibrarySaveError(
                "media_library_runtime_failed",
                "the successor runtime binding was not prepared; the previous Active "
                "remains in use",
                status=503,
                revision_id=revision.revision_id,
                durable_state="active_preserved",
                next_action="refresh the current Active configuration and retry removal",
            ),
        )
        return json_response(
            start_response,
            200,
            {
                "removed": {"id": library_id},
                "active": revision.summary(),
                "configuration": {
                    "authority": "MANAGED",
                    "revisionId": revision.revision_id,
                    "version": revision.version,
                    "digest": revision.digest,
                },
                "sideEffects": "configuration_only",
                "nextAction": (
                    "refresh the Active MediaLibrary list and select another enabled library"
                ),
            },
        )
