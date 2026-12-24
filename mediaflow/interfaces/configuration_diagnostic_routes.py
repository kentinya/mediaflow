"""HTTP routes for exact-revision configuration checks, previews and browsing."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_permission,
)
from mediaflow.interfaces.pagination import parse_bounded_limit


class ConfigurationDiagnosticRoutes:
    def __init__(self, configuration_objects: ConfigurationObjectService | None) -> None:
        self._configuration_objects = configuration_objects

    def dispatch(
        self,
        path: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes] | None:
        if method == "POST":
            checks = {
                ("naming-preview",): self._naming_preview,
                ("destination-precheck",): self._destination_precheck,
                ("classification-preview",): self._classification_preview,
                ("organize-authority",): self._organize_authority,
                ("destination-preview",): self._destination_preview,
                ("recognition-strategy-test", "metadata-correction"): self._metadata_correction,
                ("recognition-strategy-test", "candidate-selection"): self._candidate_selection,
                ("storage-check",): self._check_storage,
                ("storage-browser", "select"): self._select_storage_directory,
                ("local-setup-check",): self._local_setup_check,
                ("recognition-strategy-test",): self._recognition_strategy_test,
            }
            check = checks.get(tuple(path))
            if check is not None:
                return check(environ, start_response, principal, revision_id)
        if len(path) == 4 and path[:2] == ["objects", "storages"] and path[3] == "check":
            if method == "POST":
                return self._check_storage_object(
                    environ, start_response, principal, revision_id, path[2]
                )
            if method == "GET":
                return self._storage_object_evidence(
                    start_response, principal, revision_id, path[2]
                )
        if method == "GET":
            if path == ["storage-checks"]:
                return self._storage_checks(start_response, principal, revision_id)
            if len(path) == 2 and path[0] == "storage-checks":
                return self._storage_check_detail(start_response, principal, revision_id, path[1])
            if path == ["storage-browser"]:
                return self._browse_storage(environ, start_response, principal, revision_id)
        return None

    def _naming_preview(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) != {"expectedVersion", "expectedDigest", "policyId", "sample"}:
            raise ValueError(
                "naming preview requires expectedVersion, expectedDigest, policyId, and sample"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        if not isinstance(document["policyId"], str):
            raise ValueError("NamingPolicy ID is required")
        if not isinstance(document["sample"], dict):
            raise ValueError("naming preview sample must be an object")
        evidence = self._configuration_objects.naming_preview(
            revision_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
            policy_id=document["policyId"],
            sample=document["sample"],
        )
        return json_response(start_response, 200, evidence.document())

    def _destination_precheck(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) not in (
            {
                "expectedVersion",
                "expectedDigest",
                "recognitionType",
                "sample",
            },
            {
                "expectedVersion",
                "expectedDigest",
                "recognitionType",
                "samples",
            },
        ):
            raise ValueError(
                "destination precheck requires expectedVersion, expectedDigest, "
                "recognitionType, and exactly one of sample or samples"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        if not isinstance(document["recognitionType"], str):
            raise ValueError("destination precheck RecognitionType is required")
        if "sample" in document:
            if not isinstance(document["sample"], dict):
                raise ValueError("destination precheck sample must be an object")
            evidence = self._configuration_objects.destination_precheck(
                revision_id,
                expected_version=expected,
                expected_digest=document["expectedDigest"],
                actor=principal.principal_id,
                recognition_type=document["recognitionType"],
                sample=document["sample"],
            )
        else:
            raw_samples = document["samples"]
            if not isinstance(raw_samples, list):
                raise ValueError("destination precheck samples must be an array")
            if not 1 <= len(raw_samples) <= 8:
                raise ValueError("destination precheck accepts one to eight samples")
            if any(not isinstance(value, dict) for value in raw_samples):
                raise ValueError("destination precheck sample must be an object")
            evidence = self._configuration_objects.destination_precheck(
                revision_id,
                expected_version=expected,
                expected_digest=document["expectedDigest"],
                actor=principal.principal_id,
                recognition_type=document["recognitionType"],
                samples=raw_samples,
            )
        return json_response(start_response, 200, evidence.document())

    def _classification_preview(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) != {"expectedVersion", "expectedDigest", "policyId", "sample"}:
            raise ValueError(
                "classification preview requires expectedVersion, expectedDigest, "
                "policyId, and sample"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        if not isinstance(document["policyId"], str):
            raise ValueError("ClassificationPolicy ID is required")
        if not isinstance(document["sample"], dict):
            raise ValueError("classification preview sample must be an object")
        evidence = self._configuration_objects.classification_preview(
            revision_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
            policy_id=document["policyId"],
            sample=document["sample"],
        )
        return json_response(start_response, 200, evidence.document())

    def _organize_authority(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) != {"expectedVersion", "expectedDigest", "recognitionType"}:
            raise ValueError(
                "organize authority requires expectedVersion, expectedDigest, and recognitionType"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        if not isinstance(document["recognitionType"], str):
            raise ValueError("organize authority RecognitionType is required")
        evidence = self._configuration_objects.organize_authority(
            revision_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
            recognition_type=document["recognitionType"],
        )
        return json_response(start_response, 200, evidence.document())

    def _destination_preview(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) != {
            "expectedVersion",
            "expectedDigest",
            "recognitionType",
            "sample",
        }:
            raise ValueError(
                "destination preview requires expectedVersion, expectedDigest, "
                "recognitionType, and sample"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        if not isinstance(document["recognitionType"], str):
            raise ValueError("destination preview RecognitionType is required")
        if not isinstance(document["sample"], dict):
            raise ValueError("destination preview sample must be an object")
        evidence = self._configuration_objects.destination_preview(
            revision_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
            recognition_type=document["recognitionType"],
            sample=document["sample"],
        )
        return json_response(start_response, 200, evidence.document())

    def _metadata_correction(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        required = {"expectedVersion", "expectedDigest", "expectedTestedAt", "mediaType"}
        allowed = required | {"query", "year", "providerId"}
        if not required.issubset(document) or set(document).difference(allowed):
            raise ValueError(
                "Metadata correction requires expectedVersion, expectedDigest, "
                "expectedTestedAt, mediaType, and exactly one query or providerId"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        evidence = self._configuration_objects.recognition_strategy_correct_metadata(
            revision_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            expected_tested_at=document["expectedTestedAt"],
            media_type=document["mediaType"],
            query=document.get("query"),
            year=document.get("year"),
            provider_id=document.get("providerId"),
            actor=principal.principal_id,
        )
        return json_response(start_response, 200, evidence.document())

    def _candidate_selection(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        required = {
            "expectedVersion",
            "expectedDigest",
            "expectedTestedAt",
            "candidateRank",
        }
        if set(document) != required:
            raise ValueError(
                "candidate confirmation requires expectedVersion, expectedDigest, "
                "expectedTestedAt, and candidateRank"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        evidence = self._configuration_objects.recognition_strategy_select_candidate(
            revision_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            expected_tested_at=document["expectedTestedAt"],
            candidate_rank=document["candidateRank"],
            actor=principal.principal_id,
        )
        return json_response(start_response, 200, evidence.document())

    def _check_storage(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) != {"storageId", "expectedVersion", "expectedDigest"}:
            raise ValueError("Storage check requires storageId, expectedVersion and expectedDigest")
        storage_id = document["storageId"]
        if not isinstance(storage_id, str) or not storage_id.strip():
            raise ValueError("Storage check storageId is required")
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        evidence = self._configuration_objects.storage_check(
            revision_id,
            storage_id=storage_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
        )
        response = self._configuration_objects.storage_check_evidence(revision_id, storage_id)
        return json_response(start_response, 200, response or evidence.document())

    def _browse_storage(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        query = _storage_browser_query(environ)
        return json_response(
            start_response,
            200,
            self._configuration_objects.browse_storage(revision_id, **query),
        )

    def _select_storage_directory(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        required = {
            "storageId",
            "path",
            "target",
            "libraryId",
            "field",
            "expectedVersion",
            "expectedDigest",
        }
        if set(document) != required:
            raise ValueError(
                "Storage directory selection requires storageId, path, target, libraryId, "
                "field, expectedVersion and expectedDigest"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str) or not document["expectedDigest"]:
            raise ValueError("configuration expectedDigest is required")
        for field in ("storageId", "path", "target", "libraryId", "field"):
            if not isinstance(document[field], str):
                raise ValueError(f"Storage directory selection {field} must be text")
        result = self._configuration_objects.select_storage_directory(
            revision_id,
            storage_id=document["storageId"],
            path=document["path"],
            target=document["target"],
            library_id=document["libraryId"],
            field=document["field"],
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
        )
        return json_response(start_response, 200, result)

    def _local_setup_check(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        allowed = {"expectedVersion", "expectedDigest", "resourceLibraryId", "mediaLibraryId"}
        if set(document).difference(allowed):
            raise ValueError("Local setup check contains unsupported fields")
        expected = document.get("expectedVersion")
        digest = document.get("expectedDigest")
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(digest, str):
            raise ValueError("configuration expectedDigest is required")
        evidence = self._configuration_objects.local_check(
            revision_id,
            expected_version=expected,
            expected_digest=digest,
            actor=principal.principal_id,
            resource_library_id=document.get("resourceLibraryId"),
            media_library_id=document.get("mediaLibraryId"),
        )
        return json_response(start_response, 200, evidence.document())

    def _recognition_strategy_test(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        required = {
            "expectedVersion",
            "expectedDigest",
            "resourceLibraryId",
            "syntheticPath",
        }
        allowed = required | {"liveMetadata"}
        if not required.issubset(document) or set(document).difference(allowed):
            raise ValueError(
                "Recognition Strategy Test requires expectedVersion, expectedDigest, "
                "resourceLibraryId, syntheticPath, and optional liveMetadata"
            )
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        live_metadata = document.get("liveMetadata", False)
        if not isinstance(live_metadata, bool):
            raise ValueError("Recognition Strategy Test liveMetadata must be a boolean")
        evidence = self._configuration_objects.recognition_strategy_test(
            revision_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
            resource_library_id=document["resourceLibraryId"],
            synthetic_path=document["syntheticPath"],
            live_metadata=live_metadata,
        )
        return json_response(start_response, 200, evidence.document())

    def _check_storage_object(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        storage_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) != {"expectedVersion", "expectedDigest"}:
            raise ValueError("Storage check requires expectedVersion and expectedDigest")
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("configuration expectedDigest is required")
        evidence = self._configuration_objects.storage_check(
            revision_id,
            storage_id=storage_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
        )
        response = self._configuration_objects.storage_check_evidence(revision_id, storage_id)
        return json_response(start_response, 200, response or evidence.document())

    def _storage_checks(
        self, start_response: Callable, principal: ResolvedApiPrincipal, revision_id: str
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        detail = self._configuration_objects.revision_detail(revision_id)
        items = detail.get("storageChecks", [])
        return json_response(
            start_response,
            200,
            {**detail, "items": items, "total": len(items)},
        )

    def _storage_check_detail(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        storage_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        evidence = self._configuration_objects.storage_check_evidence(revision_id, storage_id)
        if evidence is None:
            raise LookupError(f"Storage check evidence for {storage_id!r} was not found")
        detail = self._configuration_objects.revision_detail(revision_id)
        return json_response(
            start_response,
            200,
            {**detail, "storageCheck": evidence},
        )

    def _storage_object_evidence(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        storage_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        evidence = self._configuration_objects.storage_check_evidence(revision_id, storage_id)
        if evidence is None:
            raise LookupError(f"Storage check evidence for {storage_id!r} was not found")
        return json_response(start_response, 200, evidence)


def _storage_browser_query(environ: dict) -> dict[str, object]:
    query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"storageId", "path", "limit", "cursor", "expectedVersion", "expectedDigest"}
    if set(query).difference(allowed) or any(len(value) != 1 for value in query.values()):
        raise ValueError("Storage browser query contains unsupported or repeated fields")
    storage_id = query.get("storageId", [""])[0]
    if not storage_id:
        raise ValueError("Storage browser storageId is required")
    path = query.get("path", [""])[0]
    limit = parse_bounded_limit(query.get("limit", ["50"])[0], "Storage browser")
    cursor = query.get("cursor", [None])[0]
    if cursor == "":
        raise ValueError("Storage browser cursor must not be empty")
    has_version = "expectedVersion" in query
    has_digest = "expectedDigest" in query
    if has_version != has_digest:
        raise ValueError("Storage browser expectedVersion and expectedDigest must be paired")
    expected_version = None
    expected_digest = None
    if has_version:
        try:
            expected_version = int(query["expectedVersion"][0])
        except ValueError as error:
            raise ValueError("Storage browser expectedVersion must be an integer") from error
        expected_digest = query["expectedDigest"][0]
        if not expected_digest:
            raise ValueError("Storage browser expectedDigest is required")
    return {
        "storage_id": storage_id,
        "path": path,
        "limit": limit,
        "cursor": cursor,
        "expected_version": expected_version,
        "expected_digest": expected_digest,
    }
