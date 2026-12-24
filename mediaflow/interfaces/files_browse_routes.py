"""HTTP routes for live ResourceLibrary, MediaLibrary and Storage browsing."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.storage_browser import RuntimeFilesBrowserService
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.pagination import parse_bounded_limit


def browse_files(
    browser: RuntimeFilesBrowserService | None,
    parts: list[str],
    environ: dict,
    start_response: Callable,
    principal: ResolvedApiPrincipal,
) -> list[bytes] | None:
    """Serve matching live reads using the request's captured Active browser."""

    if len(parts) == 4 and parts[:2] == ["api", "resource-libraries"] and parts[3] == "files":
        require_permission(principal, ApiPermission.READ)
        if browser is None:
            return _browser_unavailable(start_response)
        query = _resource_files_query(environ, parts[2])
        return json_response(
            start_response,
            200,
            browser.browse_resource_library(**query),
        )
    if parts == ["api", "resource-libraries", "files"]:
        require_permission(principal, ApiPermission.READ)
        if browser is None:
            return _browser_unavailable(start_response)
        require_empty_query(environ, "ResourceLibrary Files list")
        return json_response(start_response, 200, browser.list_resource_libraries())
    if parts == ["api", "media-libraries"]:
        require_permission(principal, ApiPermission.READ)
        if browser is None:
            return _browser_unavailable(start_response)
        require_empty_query(environ, "MediaLibrary list")
        return json_response(start_response, 200, browser.list_media_libraries())
    if len(parts) == 4 and parts[:2] == ["api", "media-libraries"] and parts[3] == "files":
        require_permission(principal, ApiPermission.READ)
        if browser is None:
            return _browser_unavailable(start_response)
        query = _media_files_query(environ, parts[2])
        return json_response(
            start_response,
            200,
            browser.browse_media_library(**query),
        )
    if parts == ["api", "storage", "files"] or parts == ["api", "files", "browse"]:
        require_permission(principal, ApiPermission.READ)
        if browser is None:
            return _browser_unavailable(start_response)
        query = _storage_files_query(environ)
        return json_response(
            start_response,
            200,
            browser.browse(**query),
        )
    return None


def _browser_unavailable(start_response: Callable):
    return error_response(
        start_response,
        503,
        "configuration_unavailable",
        "managed Active runtime is unavailable for Files browsing",
        details={
            "authority": "MANAGED",
            "runtimeReady": False,
            "durableState": "managed_active_unavailable",
            "sideEffects": "none",
            "retrySafe": True,
            "nextAction": (
                "inspect configuration status and restore or activate a valid Active runtime"
            ),
        },
    )


def _resource_files_query(environ: dict, resource_library_id: str) -> dict[str, object]:
    query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"path", "limit", "cursor"}
    if set(query).difference(allowed) or any(len(value) != 1 for value in query.values()):
        raise ValueError("ResourceLibrary Files query contains unsupported or repeated fields")
    if not resource_library_id:
        raise ValueError("ResourceLibrary Files route requires resourceLibraryId")
    cursor = query.get("cursor", [None])[0]
    if cursor == "":
        raise ValueError("ResourceLibrary Files cursor must not be empty")
    return {
        "resource_library_id": resource_library_id,
        "path": query.get("path", [""])[0],
        "limit": parse_bounded_limit(query.get("limit", ["50"])[0], "Files"),
        "cursor": cursor,
    }


def _media_files_query(environ: dict, media_library_id: str) -> dict[str, object]:
    query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"path", "limit", "cursor"}
    if set(query).difference(allowed) or any(len(value) != 1 for value in query.values()):
        raise ValueError("MediaLibrary Files query contains unsupported or repeated fields")
    if not media_library_id:
        raise ValueError("MediaLibrary Files route requires mediaLibraryId")
    cursor = query.get("cursor", [None])[0]
    if cursor == "":
        raise ValueError("MediaLibrary Files cursor must not be empty")
    return {
        "media_library_id": media_library_id,
        "path": query.get("path", [""])[0],
        "limit": parse_bounded_limit(query.get("limit", ["50"])[0], "Files"),
        "cursor": cursor,
    }


def _storage_files_query(environ: dict) -> dict[str, object]:
    query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
    allowed = {"storageId", "resourceLibrary", "path", "limit", "cursor"}
    if set(query).difference(allowed) or any(len(value) != 1 for value in query.values()):
        raise ValueError("Files query contains unsupported or repeated fields")
    storage_id = query.get("storageId", [""])[0]
    if not storage_id:
        raise ValueError("Files storageId is required")
    cursor = query.get("cursor", [None])[0]
    if cursor == "":
        raise ValueError("Files cursor must not be empty")
    return {
        "storage_id": storage_id,
        "resource_library_id": query.get("resourceLibrary", [None])[0],
        "path": query.get("path", [""])[0],
        "limit": parse_bounded_limit(query.get("limit", ["50"])[0], "Files"),
        "cursor": cursor,
    }
