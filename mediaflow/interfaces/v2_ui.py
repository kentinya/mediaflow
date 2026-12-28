"""Read-only static serving boundary for the built V2 web artifact.

The V2 frontend is built by Node/Vite from ``web/`` (build-time tooling only).
The Python application serves the deterministic built artifact from the
canonical Web root without a Node production runtime. This module never
touches repositories, Storage, Providers, Tasks, Jobs or execution services;
it only reads files from the built artifact directory.

The artifact root resolves from the ``MEDIAFLOW_UI_V2_ASSET_ROOT`` environment
variable when set (deployment-owned, used by container packaging), otherwise
from the repository checkout's ``web/dist`` next to the ``mediaflow`` package.
"""

from __future__ import annotations

import json
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from mediaflow.application.configuration_values import is_canonical_object_id

# The Web namespace shares the process root with the build artifact: the entry
# document is ``/`` and every emitted asset keeps the URL Vite wrote for it.
WEB_ROOT = "/"
ASSET_ROOT_ENV = "MEDIAFLOW_UI_V2_ASSET_ROOT"
_DEFAULT_ASSET_ROOT = Path(__file__).resolve().parents[2] / "web" / "dist"

_CONTENT_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json",
    ".woff2": "font/woff2",
}

_INDEX_PATHS = (WEB_ROOT,)

# A policy edit URL carries a published object ID, not an asset filename.
_RULES_EDIT_PREFIX = "/rules/edit/"
_RULES_EDIT_FAMILIES = frozenset(
    {
        "metadataPolicies",
        "namingPolicies",
        "classificationPolicies",
        "organizePolicies",
    }
)
_MALFORMED_PERCENT_ESCAPE = re.compile(r"%(?![0-9a-fA-F]{2})")
_VERSIONED_ASSET = re.compile(r"assets/[^/]+-[A-Za-z0-9_-]{8}\.[^/]+")


@dataclass(frozen=True, slots=True)
class WebAsset:
    content_type: str
    body: bytes
    immutable: bool = False


_cache_lock = threading.Lock()
_cache: dict[str, WebAsset] | None = None


def asset_root() -> Path:
    configured = os.environ.get(ASSET_ROOT_ENV)
    if configured:
        return Path(configured).resolve()
    return _DEFAULT_ASSET_ROOT


def _immutable_assets(root: Path) -> set[str]:
    # Public files copied verbatim are not emitted in the Vite manifest.
    try:
        manifest = json.loads((root / ".vite" / "manifest.json").read_bytes())
    except (OSError, ValueError):
        return set()
    if not isinstance(manifest, dict):
        return set()
    paths = set()
    for entry in manifest.values():
        if not isinstance(entry, dict):
            continue
        candidates = [entry.get("file")]
        for key in ("css", "assets"):
            if isinstance(entry.get(key), list):
                candidates.extend(entry[key])
        paths.update(
            name
            for name in candidates
            if isinstance(name, str) and _VERSIONED_ASSET.fullmatch(name)
        )
    return paths


def load_v2_assets(root: Path) -> dict[str, WebAsset]:
    """Load one built V2 artifact as a request-path to asset map.

    Only allowlisted file types from the build output are served; unknown
    file types inside the artifact directory are never exposed. A missing or
    empty artifact yields an empty map so every Web request fails closed.
    """

    index = root / "index.html"
    if not index.is_file():
        return {}
    versioned = _immutable_assets(root)
    assets: dict[str, WebAsset] = {}
    for file in sorted(root.rglob("*")):
        if not file.is_file() or file.is_symlink():
            continue
        content_type = _CONTENT_TYPES.get(file.suffix.lower())
        if content_type is None:
            continue
        relative = file.relative_to(root).as_posix()
        if relative.startswith(".vite/"):
            continue
        assets[f"/{relative}"] = WebAsset(
            content_type,
            file.read_bytes(),
            immutable=relative in versioned and file.suffix.lower() != ".html",
        )
    entry = assets.get("/index.html")
    if entry is None:
        return {}
    for path in _INDEX_PATHS:
        assets[path] = entry
    return assets


def v2_ui_assets() -> dict[str, WebAsset]:
    """Return the process-cached V2 artifact map, loading it on first use.

    Serving keeps the artifact loaded at first request so the boundary stays
    deterministic for the life of the process; rebuilds require a restart.
    """

    global _cache
    with _cache_lock:
        if _cache is None:
            _cache = load_v2_assets(asset_root())
        return _cache


def reset_v2_ui_cache() -> None:
    """Reload the artifact on the next request (deployment/test hook)."""

    global _cache
    with _cache_lock:
        _cache = None


def v2_ui_asset(path: str, *, request_uri: str | None = None) -> WebAsset | None:
    """Resolve one Web request path inside the canonical root namespace.

    Known built asset paths and the entry document are served. Unknown
    client-side routes fall back to the entry document so deep Web routes such
    as ``/explore`` work. A dotted final segment is treated as an unknown
    asset and rejected so only built artifact bytes ever leave the process —
    except the one allowlisted rules edit route whose final segment is a
    backend object identity (dots included), never a filename. Traversal
    attempts are always rejected.
    """

    if ".." in PurePosixPath(path).parts:
        return None
    if path.startswith(_RULES_EDIT_PREFIX):
        parts = path[len(_RULES_EDIT_PREFIX) :].split("/")
        if len(parts) == 2:
            family, object_id = parts
            if family not in _RULES_EDIT_FAMILIES or not is_canonical_object_id(object_id):
                return None
            # Only the raw URL can distinguish a malformed escape from an
            # encoded literal percent in an already decoded PATH_INFO.
            if request_uri and _MALFORMED_PERCENT_ESCAPE.search(request_uri.partition("?")[0]):
                return None
            return v2_ui_assets().get(WEB_ROOT)
    assets = v2_ui_assets()
    asset = assets.get(path)
    if asset is not None:
        return asset
    if path.startswith(("/assets/", "/.vite/")) or PurePosixPath(path).suffix:
        return None
    return assets.get(WEB_ROOT)
