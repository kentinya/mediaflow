#!/usr/bin/env python3
"""Isolated Docker release-security acceptance for Task 29.6 and later Tasks.

This script builds the exact candidate image from a clean committed checkout,
injects harmless private-file and secret canaries into the build context and
deployment environment, inspects image history/filesystem and the rendered
Compose topology, starts the four-service stack on temporary paths, verifies
non-root execution and read-only/read-write mount boundaries, exercises
Bearer-token/RBAC denial and redaction across authenticated API/Web/export
projections, proves the built V2 artifact, its Python static serving, the retired V1
routes staying unknown and the absence of Node/frontend tooling at runtime, and confirms
that no canary value reaches an output surface.

It never reads production configuration, media, credentials or Storage and
never contacts a remote Provider/Storage/registry.  If Docker is unavailable
the harness prints SKIP; a Docker failure is never hidden.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from docker_harness import (
    PROJECT_PREFIX,
    bootstrap_account_session,
    compose_environment,
    free_port,
    prepare_files,
    run,
    wait_for_api,
    wait_for_services_healthy,
    wait_until,
)

ROOT = Path(__file__).resolve().parents[1]
RELEASE_PREFIX = f"{PROJECT_PREFIX}-security"
IMAGE_TAG = "mediaflow:task29.6-local"
EXPECTED_SERVICES = {"api", "worker", "scheduler", "notification-worker"}
SERVICE_COMMANDS = {
    "api": ["api"],
    "worker": ["worker"],
    "scheduler": ["scheduler"],
    "notification-worker": ["notification-worker"],
}


def request_bytes(
    url: str,
    *,
    method: str = "GET",
    token: str | None = None,
    body: bytes | None = None,
    cookie: str | None = None,
):
    """Perform one bounded HTTP request and return (status, body bytes)."""

    headers = {}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    if cookie is not None:
        headers["Cookie"] = cookie
    if body is not None:
        headers["Content-Type"] = "application/json"
    if cookie is not None and method not in {"GET", "HEAD"}:
        parsed = urllib.parse.urlsplit(url)
        headers["Origin"] = f"{parsed.scheme}://{parsed.netloc}"
    request = urllib.request.Request(
        url,
        data=body,
        headers=headers,
        method=method,
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def json_request(
    base: str,
    path: str,
    cookie: str,
    *,
    method: str = "GET",
    body: object | None = None,
) -> tuple[int, dict]:
    payload = None if body is None else json.dumps(body).encode("utf-8")
    status, raw = request_bytes(f"{base}{path}", method=method, cookie=cookie, body=payload)
    return status, json.loads(raw)


def activate_runtime(base: str, cookie: str, config_file: Path) -> dict:
    """Publish one portable configuration through the current direct API."""

    document = json.loads(config_file.read_text(encoding="utf-8"))
    status, active = json_request(
        base,
        "/api/configuration/publish",
        cookie,
        method="POST",
        body={"document": document},
    )
    if status != 200 or active.get("published") is not True or active.get("status") != "active":
        raise RuntimeError(f"managed configuration publication failed: {active}")
    status, configuration = json_request(base, "/api/configuration", cookie)
    current = configuration.get("active") if isinstance(configuration, dict) else None
    if (
        status != 200
        or not isinstance(current, dict)
        or current.get("revisionId") != active.get("revisionId")
        or current.get("digest") != active.get("digest")
    ):
        raise RuntimeError(f"published Active was not readable back: {configuration}")
    return active


def assert_no_canaries(payload: bytes | str, canaries, surface: str) -> None:
    """Fail with only secret-class labels, never canary values."""

    if isinstance(payload, str):
        payload = payload.encode("utf-8", errors="replace")
    found = [label for label, _value in canaries if value_bytes(_value) in payload]
    if found:
        raise RuntimeError(f"{surface} contains canary class(es): {', '.join(found)}")


def value_bytes(value: str) -> bytes:
    return value.encode("utf-8")


#: Every static surface shares the same transport and hardening headers.
STATIC_SAFE_HEADERS = (
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
    ("Permissions-Policy", "camera=(), microphone=(), geolocation=()"),
)

#: The exact CSP the current V2 static artifact must answer with. It adds only
#: the trusted poster host accepted by the Explore contract.
V2_STATIC_CSP = (
    "default-src 'self'; connect-src 'self'; "
    "script-src 'self'; style-src 'self'; img-src 'self' https://image.tmdb.org; "
    "object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'none'"
)


def request_full(url: str, *, method: str = "GET") -> tuple[int, dict[str, str], bytes]:
    """Perform one bounded request and return (status, lower-cased headers, body)."""

    request = urllib.request.Request(url, method=method)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            headers = {key.lower(): value for key, value in response.headers.items()}
            return response.status, headers, response.read()
    except urllib.error.HTTPError as error:
        headers = {key.lower(): value for key, value in error.headers.items()}
        return error.code, headers, error.read()


def assert_v2_static_serving(base: str, canaries) -> None:
    """Prove current V2 static serving, safe headers and fail-closed errors."""

    def probe(
        url: str,
        *,
        method: str = "GET",
        expected: int = 200,
        content_type: str | None = None,
        csp: str | None = V2_STATIC_CSP,
        cache_control: str = "no-store",
    ) -> bytes:
        status, headers, body = request_full(url, method=method)
        assert_no_canaries(body, canaries, f"static response {url}")
        if status != expected:
            raise RuntimeError(f"{url} returned HTTP {status}, expected {expected}")
        if content_type is not None and content_type not in headers.get("content-type", ""):
            raise RuntimeError(
                f"{url} Content-Type is {headers.get('content-type')!r}, expected {content_type!r}"
            )
        if csp is not None:
            for name, value in (
                *STATIC_SAFE_HEADERS,
                ("Content-Security-Policy", csp),
                ("Cache-Control", cache_control),
            ):
                if headers.get(name.lower()) != value:
                    raise RuntimeError(
                        f"{url} header {name} is {headers.get(name.lower())!r}, expected {value!r}"
                    )
        return body

    entry = probe(f"{base}/", content_type="text/html")
    for path in ("/", "/explore", "/unknown-client-route"):
        if probe(f"{base}{path}", content_type="text/html") != entry:
            raise RuntimeError(f"{path} did not serve the V2 entry document")

    document = entry.decode("utf-8", errors="replace")
    references = sorted(set(re.findall(r'(?:src|href)="(/assets/[^"]+)"', document)))
    asset_kinds = {"js": "text/javascript", "css": "text/css"}
    javascript = 0
    styles = 0
    for reference in references:
        suffix = reference.rsplit(".", 1)[-1].lower()
        kind = asset_kinds.get(suffix)
        if kind is None:
            continue
        probe(
            f"{base}{reference}",
            content_type=kind,
            cache_control="public, max-age=31536000, immutable",
        )
        if suffix == "js":
            javascript += 1
        elif suffix == "css":
            styles += 1
    if not javascript or not styles:
        raise RuntimeError(
            f"the V2 entry document does not reference built hashed JS/CSS assets: {references!r}"
        )

    probe(f"{base}/", method="POST", expected=405, csp=None)
    probe(f"{base}/favicon.svg", content_type="image/svg+xml")
    probe(f"{base}/.vite/manifest.json", expected=404, csp=None)
    probe(f"{base}/missing-asset-abc123.js", expected=404, csp=None)
    probe(f"{base}/..%2f..%2fetc%2fpasswd", expected=404, csp=None)

    # A Web deep route (not only the root) is served from the same built
    # artifact, so a refresh or a bookmark never depends on a proxy rewrite.
    if probe(f"{base}/resourcelib/files", content_type="text/html") != entry:
        raise RuntimeError("/resourcelib/files did not serve the V2 entry document")

    # The retired Web prefixes are ordinary unknown client routes: the same
    # entry document renders the ordinary not-found view at the same address,
    # with no redirect, notice page or retained bytes, and their old asset
    # addresses stay plain 404s.
    for retired_path in ("/ui", "/ui/", "/ui-v2", "/ui-v2/", "/ui-v2/explore"):
        if probe(f"{base}{retired_path}", content_type="text/html") != entry:
            raise RuntimeError(f"{retired_path} did not serve the ordinary entry document")
    for retired_asset in ("/ui/app.js", "/ui/style.css", "/ui-v2/app.js"):
        probe(f"{base}{retired_asset}", expected=404, csp=None)

    # A retired versioned API prefix is an unknown JSON route, never the SPA.
    for retired_api in ("/api/v1/tasks", "/api/v2/tasks"):
        status, headers, body = request_full(f"{base}{retired_api}")
        if status != 404 or "application/json" not in headers.get("content-type", ""):
            raise RuntimeError(f"{retired_api} returned HTTP {status}, expected JSON 404")
        if b"<html" in body.lower():
            raise RuntimeError(f"{retired_api} returned the SPA document")

    status, _, _ = request_full(f"{base}/api/auth/principal")
    if status != 401:
        raise RuntimeError(
            "unauthenticated /api/auth/principal is not denied beside V2 static serving"
        )


def make_canaries() -> list[tuple[str, str]]:
    """Create unique deployment-owned canary values by secret class."""

    def value(label: str) -> str:
        return f"release-{label}-{secrets.token_urlsafe(18)}"

    return [
        ("API admin token", value("api-admin")),
        ("API viewer token", value("api-viewer")),
        ("API auditor token", value("api-auditor")),
        ("API operator token", value("api-operator")),
        ("API executor token", value("api-executor")),
        ("TMDB token", value("tmdb")),
        ("OpenList Storage token", value("openlist")),
        ("Webhook secret", value("webhook")),
        ("Authorization canary", value("authorization")),
        ("Cookie canary", value("cookie")),
    ]


def canary_by_env(canaries, env_name: str) -> str:
    return next(value for label, value in canaries if label_env(label) == env_name)


def label_env(label: str) -> str:
    return {
        "API admin token": "MEDIAFLOW_API_TOKEN",
        "API viewer token": "MEDIAFLOW_VIEWER_TOKEN",
        "API auditor token": "MEDIAFLOW_AUDITOR_TOKEN",
        "API operator token": "MEDIAFLOW_OPERATOR_TOKEN",
        "API executor token": "MEDIAFLOW_EXECUTOR_TOKEN",
        "TMDB token": "TMDB_ACCESS_TOKEN",
        "OpenList Storage token": "OPENLIST_TOKEN",
        "Webhook secret": "MEDIAFLOW_WEBHOOK_SECRET",
        "Authorization canary": "MEDIAFLOW_AUTHORIZATION_CANARY",
        "Cookie canary": "MEDIAFLOW_COOKIE_CANARY",
    }[label]


def prepare_deployment_files(
    root: Path,
    canaries,
) -> tuple[Path, Path, Path, Path, Path]:
    """Create the deployment bootstrap, activation input, env file and media roots."""

    admin_token = canary_by_env(canaries, "MEDIAFLOW_API_TOKEN")
    config_file, environment_file, source_root, target_root, activation_file = prepare_files(
        root, admin_token
    )
    document = json.loads(activation_file.read_text(encoding="utf-8"))
    # The source bind is intentionally read-only in this security harness.
    # Use an explicit non-destructive policy for the temporary manual flow.
    for policy in document.get("organizePolicies", []):
        if policy.get("id") == "A":
            policy["operation"] = "COPY"
            break
    for policy in document.get("metadataPolicies", []):
        if policy.get("id") == "A":
            policy["mediaQueryType"] = "none"
        if policy.get("id") == "C":
            # Leave MetadataPolicy C live but bound to a Provider this isolated
            # deployment does not configure.  The Provider bootstrap rejects the
            # unknown id before constructing any HTTP client, so the fail-closed
            # Preview leg below stays completely network-free.
            policy["providerId"] = "release-unconfigured"
    document["storages"].append(
        {
            "id": "release-openlist",
            "name": "Release OpenList canary reference",
            "type": "openlist",
            "rootPath": "/Media",
            "readOnly": True,
            "options": {
                "baseUrl": "https://openlist.example.invalid",
                "tokenEnv": "OPENLIST_TOKEN",
                "connectTimeout": 10,
                "requestTimeout": 60,
                "maxConcurrency": 4,
                "maxRetries": 2,
                "pageSize": 100,
            },
        }
    )
    activation_file.write_text(
        json.dumps(document, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    activation_file.chmod(0o644)

    lines = [f"MEDIAFLOW_API_TOKEN={admin_token}"]
    for label, value in canaries:
        name = label_env(label)
        if name == "MEDIAFLOW_API_TOKEN":
            continue
        lines.append(f"{name}={value}")
    environment_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    environment_file.chmod(0o644)
    return config_file, environment_file, source_root, target_root, activation_file


@contextlib.contextmanager
def clean_release_context():
    """Yield a clean committed checkout plus harmless private canaries."""

    with tempfile.TemporaryDirectory(prefix=f"{RELEASE_PREFIX}-context-") as directory:
        context = Path(directory)
        archive = subprocess.run(
            ["git", "archive", "HEAD"],
            cwd=ROOT,
            check=True,
            capture_output=True,
        )
        subprocess.run(
            ["tar", "-x", "-C", str(context)],
            input=archive.stdout,
            check=True,
        )
        yield context


def seed_private_canaries(context: Path, canaries) -> None:
    """Create ignored/private files inside the build context only."""

    payload = "\n".join(value for _label, value in canaries).encode("utf-8")
    relative = (
        "config/alist.json",
        "config/strategy.json",
        "config/mediaflow.json",
        ".env",
        ".env.mediaflow",
        ".mediaflow/mediaflow.sqlite3",
        ".mediaflow/mediaflow.sqlite3-wal",
        ".mediaflow/history.jsonl",
        "private.sqlite3",
        "private.sqlite3-wal",
        "private.sqlite3-shm",
        "private.sqlite3-journal",
        "backup/private-backup.sqlite3",
        "backups/private-backup.bak",
        "exports/private-config-export.json",
        "export/private-result-export.json",
        "logs/mediaflow.log",
        ".ruff_cache/private-cache",
        "media/incoming/private-canary.mkv",
        "media/organized/private-canary.mkv",
        "tests/test_private_canary.py",
        "docs/private-release.md",
        "Task/private-release.md",
        "deploy/private.env",
        ".git/config",
    )
    for name in relative:
        target = context / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payload)


def compose_command(project: str, context: Path) -> list[str]:
    return [
        "docker",
        "compose",
        "-f",
        str(context / "compose.yaml"),
        "-f",
        str(context / "compose.media-mounts.yaml"),
        "--project-name",
        project,
    ]


def assert_compose_configuration(
    environment: dict[str, str],
    image: str,
    canaries,
    context: Path,
) -> None:
    result = run(
        [
            "docker",
            "compose",
            "-f",
            str(context / "compose.yaml"),
            "-f",
            str(context / "compose.media-mounts.yaml"),
            "config",
            "--format",
            "json",
        ],
        environment=environment,
    )
    assert_no_canaries(result.stdout, canaries, "rendered Compose output")
    document = json.loads(result.stdout)
    services = document["services"]
    if set(services) != EXPECTED_SERVICES:
        raise RuntimeError(
            f"Compose services are {sorted(services)}, expected {sorted(EXPECTED_SERVICES)}"
        )
    images = {value["image"] for value in services.values()}
    if images != {image}:
        raise RuntimeError(f"Compose services do not share one image identity: {sorted(images)}")

    for name, definition in services.items():
        if definition["command"] != SERVICE_COMMANDS[name]:
            raise RuntimeError(f"Compose service {name} command is {definition['command']!r}")
        if definition["user"] != "10001:10001":
            raise RuntimeError(f"Compose service {name} user is {definition['user']!r}")
        for forbidden in ("privileged", "network_mode", "pid", "ipc", "security_opt"):
            if forbidden in definition:
                raise RuntimeError(
                    f"Compose service {name} declares unsupported boundary {forbidden}"
                )
        volume_targets = [item["target"] for item in definition["volumes"]]
        expected_targets = {
            "/data",
            "/config/mediaflow.json",
            "/run/mediaflow/deployment.env",
            "/media/incoming",
            "/media/organized",
        }
        if set(volume_targets) != expected_targets:
            raise RuntimeError(f"Compose service {name} volume targets are {volume_targets!r}")
        by_target = {item["target"]: item for item in definition["volumes"]}
        if by_target["/data"]["type"] != "volume":
            raise RuntimeError(f"Compose service {name} /data is not a named volume")
        read_only_targets = {
            "/config/mediaflow.json",
            "/run/mediaflow/deployment.env",
            "/media/incoming",
        }
        for target in read_only_targets:
            if by_target[target].get("read_only") is not True:
                raise RuntimeError(f"Compose service {name} mount {target} is not read-only")
        if by_target["/media/organized"].get("read_only") is True:
            raise RuntimeError(f"Compose service {name} media target is unexpectedly read-only")
        for item in definition["volumes"]:
            if item["type"] == "bind":
                source = str(item.get("source") or "")
                if source in {"/", "/etc", "/var/run", "/run"} or "docker.sock" in source:
                    raise RuntimeError(f"Compose service {name} has an unsupported host bind")
                if item.get("bind", {}).get("create_host_path") is not False:
                    raise RuntimeError(f"Compose service {name} may auto-create bind paths")

    publishing = [name for name, definition in services.items() if definition.get("ports")]
    if publishing != ["api"]:
        raise RuntimeError(f"published Compose services are {publishing}, expected ['api']")
    for port in services["api"]["ports"]:
        if port.get("host_ip") != "127.0.0.1" or port.get("target") != 8080:
            raise RuntimeError(f"API port is not loopback by default: {port}")


def image_scan_code(canaries) -> str:
    """Build a Python scan that reports canary classes without echoing values."""

    count = len(canaries)
    private_names = [
        "alist.json",
        "strategy.json",
        "mediaflow.json",
        ".env",
        ".env.mediaflow",
        ".mediaflow",
        "private.sqlite3",
        "private-backup.sqlite3",
        "private-config-export.json",
        "private-result-export.json",
        "private-cache",
        "private-canary.mkv",
        "test_private_canary.py",
        "private-release.md",
        "private.env",
        ".git",
    ]
    names_json = json.dumps(private_names)
    return f"""
import json
import os
from pathlib import Path

values = [os.environ["RELEASE_CANARY_" + str(index)] for index in range({count})]
private_names = {names_json}
found = []
roots = [
    Path("/usr/local/lib/python3.13/site-packages"),
    Path("/opt/mediaflow"),
    Path("/config"),
    Path("/data"),
    Path("/usr/local/bin"),
]

def scan(path):
    try:
        name = path.name
        if path.is_file() and any(item in name for item in private_names):
            found.append("private-file-name")
        if not path.is_file():
            return
        if path.stat().st_size > 8_000_000:
            return
        data = path.read_bytes()
        for index, value in enumerate(values):
            if value.encode() in data:
                found.append(f"canary-{{index}}")
    except OSError:
        return

for root in roots:
    if root.is_dir():
        for path in root.rglob("*"):
            scan(path)
    elif root.is_file():
        scan(root)

if not (Path("/usr/local/lib/python3.13/site-packages/mediaflow")).is_dir():
    found.append("mediaflow-runtime-missing")
import importlib.util
if importlib.util.find_spec("waitress") is None:
    found.append("waitress-dependency-missing")

import shutil

web_root = Path("/opt/mediaflow/web")
dist = web_root / "dist"
if not dist.is_dir() or not (dist / "index.html").is_file():
    found.append("v2-artifact-missing")
else:
    built = list(dist.rglob("*"))
    if not any(path.is_file() and path.suffix == ".js" for path in built):
        found.append("v2-artifact-javascript-missing")
    if not any(path.is_file() and path.suffix == ".css" for path in built):
        found.append("v2-artifact-styles-missing")
if web_root.is_dir():
    entries = sorted(path.name for path in web_root.iterdir())
    if entries != ["dist"]:
        found.append("unexpected-web-entries")
for path in Path("/opt/mediaflow").rglob("node_modules"):
    if path.is_dir():
        found.append("node_modules-present")
        break
for path in Path("/opt/mediaflow").rglob("*"):
    if path.is_file() and path.suffix in (".ts", ".tsx"):
        found.append("frontend-source-present")
        break
for executable in ("node", "npm", "npx", "vite"):
    if shutil.which(executable) is not None:
        found.append("node-tooling-present-" + executable)
if os.environ.get("MEDIAFLOW_UI_V2_ASSET_ROOT") != "/opt/mediaflow/web/dist":
    found.append("v2-asset-root-unbound")
try:
    from mediaflow.interfaces.v2_ui import v2_ui_assets

    served = v2_ui_assets()
    if not served or "/" not in served:
        found.append("v2-serving-map-empty")
except Exception:
    found.append("v2-serving-map-error")
print(json.dumps(found))
"""


def assert_image_clean(image: str, canaries) -> None:
    history = run(["docker", "history", "--no-trunc", image])
    assert_no_canaries(history.stdout, canaries, "image history")
    inspect = run(["docker", "image", "inspect", image])
    assert_no_canaries(inspect.stdout, canaries, "image configuration")
    configuration = json.loads(inspect.stdout)
    image_environment = configuration[0]["Config"].get("Env") or []
    if "MEDIAFLOW_UI_V2_ASSET_ROOT=/opt/mediaflow/web/dist" not in image_environment:
        raise RuntimeError(
            "image configuration does not bind MEDIAFLOW_UI_V2_ASSET_ROOT "
            "to the built V2 artifact directory"
        )
    with tempfile.TemporaryDirectory(prefix=f"{RELEASE_PREFIX}-scan-") as directory:
        env_file = Path(directory, "scan.env")
        lines = [
            f"RELEASE_CANARY_{index}={value}" for index, (_label, value) in enumerate(canaries)
        ]
        env_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
        result = run(
            [
                "docker",
                "run",
                "--rm",
                "--env-file",
                str(env_file),
                "--entrypoint",
                "python",
                image,
                "-c",
                image_scan_code(canaries),
            ]
        )
        found = json.loads(result.stdout.strip())
    if found:
        raise RuntimeError(f"image filesystem scan found: {', '.join(found)}")


def assert_runtime_boundaries(command: list[str], environment: dict[str, str]) -> None:
    probe = r"""
import json
import os
import tempfile

def writable(path):
    try:
        descriptor, name = tempfile.mkstemp(prefix=".release-probe-", dir=path)
        os.close(descriptor)
        os.unlink(name)
        return True
    except OSError:
        return False

def file_writable(path):
    try:
        with open(path, "ab"):
            pass
        return True
    except OSError:
        return False

print(json.dumps({
    "uid": os.getuid(),
    "gid": os.getgid(),
    "data": writable("/data"),
    "target": writable("/media/organized"),
    "source": writable("/media/incoming"),
    "config": file_writable("/config/mediaflow.json"),
    "environment": file_writable("/run/mediaflow/deployment.env"),
    "docker_socket": os.path.exists("/var/run/docker.sock"),
}))
"""
    for service in sorted(EXPECTED_SERVICES):
        result = run(
            [*command, "exec", "-T", service, "python", "-c", probe],
            environment=environment,
        )
        state = json.loads(result.stdout.strip())
        expected = {
            "uid": 10001,
            "gid": 10001,
            "data": True,
            "target": True,
            "source": False,
            "config": False,
            "environment": False,
            "docker_socket": False,
        }
        if state != expected:
            raise RuntimeError(f"container {service} boundary probe failed: {state}")

        container_id = run([*command, "ps", "-q", service], environment=environment).stdout.strip()
        inspect = run(["docker", "inspect", container_id]).stdout
        command_value = json.loads(inspect)[0]["Config"]["Cmd"]
        if command_value != SERVICE_COMMANDS[service]:
            raise RuntimeError(
                f"container {service} runs command {command_value!r}, expected "
                f"{SERVICE_COMMANDS[service]!r}"
            )


def assert_rbac_and_no_side_effects(
    base: str,
    canaries,
    admin_cookie: str,
) -> None:
    """Verify current account-session denial and zero Task/notification creation."""

    def get(
        path: str,
        *,
        cookie: str | None = None,
        token: str | None = None,
        expected: int,
    ) -> bytes:
        status, body = request_bytes(f"{base}{path}", cookie=cookie, token=token)
        assert_no_canaries(body, canaries, f"HTTP response {path}")
        if status != expected:
            raise RuntimeError(f"{path} returned HTTP {status}, expected {expected}")
        return body

    get("/health", expected=200)
    get("/api/tasks?limit=100", expected=401)
    get("/api/tasks?limit=100", token="invalid-canary-token", expected=401)
    for retired_env in (
        "MEDIAFLOW_API_TOKEN",
        "MEDIAFLOW_VIEWER_TOKEN",
        "MEDIAFLOW_AUDITOR_TOKEN",
        "MEDIAFLOW_OPERATOR_TOKEN",
        "MEDIAFLOW_EXECUTOR_TOKEN",
    ):
        get(
            "/api/tasks?limit=100",
            token=canary_by_env(canaries, retired_env),
            expected=401,
        )

    body = get("/api/tasks?limit=100", cookie=admin_cookie, expected=200)
    if json.loads(body)["items"]:
        raise RuntimeError("the release preflight unexpectedly found durable Tasks")
    get("/api/tasks?limit=100", cookie=admin_cookie, expected=200)
    get("/api/security-audit", cookie=admin_cookie, expected=200)

    status, body = request_bytes(
        f"{base}/api/tasks",
        method="POST",
        cookie=admin_cookie,
        body=json.dumps({"command": "organize", "limit": 1}).encode("utf-8"),
    )
    assert_no_canaries(body, canaries, "retired Task submission response")
    if status != 404:
        raise RuntimeError(f"retired remote Task submission returned HTTP {status}, expected 404")

    for path in (
        "/api/configuration/status",
        "/api/system/status",
    ):
        get(path, cookie=admin_cookie, expected=200)

    for path in ("/api/tasks?limit=100", "/api/notifications?limit=100"):
        body = get(path, cookie=admin_cookie, expected=200)
        document = json.loads(body)
        items = (
            document.get("items") or document.get("tasks") or document.get("notifications") or []
        )
        if items:
            raise RuntimeError(f"denied/read-only probes created {path} state: {items[:1]}")

    # The retired Job collection is an ordinary bounded not-found: no list,
    # submission, stale projection or requeue alias may still accept work.
    for path in ("/api/jobs", "/api/jobs/stale", "/api/operations/jobs"):
        body = get(path, cookie=admin_cookie, expected=404)
        if b"token" in body.lower():
            raise RuntimeError(f"retired Job route {path} echoed credential-like content")


def assert_projection_exports(
    base: str,
    admin_cookie: str,
    canaries,
) -> None:
    paths = (
        "/api/configuration",
        "/api/configuration/packages",
        "/api/configuration/packages/export/configuration",
        "/api/configuration/packages/export/results?taskId=release-security-task&limit=10",
        "/api/logs?limit=100",
        "/api/notifications?limit=100",
        "/api/system/status",
    )
    for path in paths:
        status, body = request_bytes(f"{base}{path}", cookie=admin_cookie)
        assert_no_canaries(body, canaries, f"API/Web projection {path}")
        if status != 200:
            raise RuntimeError(f"{path} returned HTTP {status}")

    status, body = request_bytes(f"{base}/api/security-audit", cookie=admin_cookie)
    assert_no_canaries(body, canaries, "security audit projection")
    if status != 200:
        raise RuntimeError(f"security audit returned HTTP {status}")

    cookie_value = canary_by_env(canaries, "MEDIAFLOW_COOKIE_CANARY")
    status, body = request_bytes(
        f"{base}/api/tasks?limit=100",
        cookie=f"{admin_cookie}; mediaflow_untrusted={cookie_value}",
    )
    assert_no_canaries(body, canaries, "cookie-bearing Tasks response")
    if status != 200:
        raise RuntimeError(f"cookie-bearing Tasks request returned HTTP {status}")


def _request_intent_plan_via_durable_analysis(
    base: str, admin: str, intent: dict
) -> tuple[dict, dict]:
    """Run the durable intent-page analysis and return its exact plan and run.

    The exact plan is the resident Task Worker's output over the intent's own
    admitted organizing Task; the API request only records the versioned
    durable stage.  No production path creates a plan inline, so neither does
    this release harness.
    """

    status, analysis = json_request(
        base,
        f"/api/operations/organize/intents/{intent['intentId']}/previews",
        admin,
        method="POST",
        body={"expectedVersion": intent["version"]},
    )
    if status != 201:
        raise RuntimeError(f"manual Organize analysis returned HTTP {status}: {analysis}")
    analysis_run = analysis.get("analysis") or {}
    discovery_id = analysis_run.get("discoveryId")
    if not discovery_id or analysis_run.get("phase") != "analyzing":
        raise RuntimeError(f"manual Organize analysis did not enter its durable stage: {analysis}")

    def plan_linked() -> bool:
        status, run = json_request(
            base,
            f"/api/operations/organize/discoveries/{discovery_id}",
            admin,
        )
        return status == 200 and run.get("previewId") is not None

    wait_until(plan_linked, timeout=120.0, description="manual Organize durable analysis")
    status, run = json_request(
        base,
        f"/api/operations/organize/discoveries/{discovery_id}",
        admin,
    )
    preview_id = run.get("previewId")
    status, preview = json_request(
        base,
        f"/api/operations/organize/previews/{preview_id}",
        admin,
    )
    if status != 200:
        raise RuntimeError(f"manual Organize plan read returned HTTP {status}: {preview}")
    task_id = run.get("organizeTaskId")
    if not isinstance(task_id, str) or not task_id:
        raise RuntimeError(f"manual Organize analysis was not owned by a durable Task: {run}")
    return preview, run


def assert_v2_manual_organize(
    base: str,
    admin: str,
    source_root: Path,
    target_root: Path,
    command: list[str],
    environment: dict[str, str],
) -> None:
    """Exercise API admission and the resident Worker's exact mutation once."""

    source = source_root / "Release Manual Organize.2001.mkv"
    source.write_bytes(b"release-security-manual-organize" * 8)
    # A second source that stays deliberately un-seeded: no captured evidence grounds
    # a metadata identity for it, so it carries the fail-closed legs below.
    unseeded = source_root / "Release Fail Closed.2001.mkv"
    unseeded.write_bytes(b"release-security-fail-closed" * 8)
    status, refused = json_request(
        base,
        "/api/operations/scans",
        admin,
        method="POST",
        body={"scopeKind": "resourceLibrary", "resourceLibraryId": "source", "mode": "full"},
    )
    if status != 404 or refused.get("error", {}).get("code") != "not_found":
        raise RuntimeError("unknown Scan route did not return ordinary not-found")
    # The isolated release harness has no live Provider. Seed only a bounded,
    # source-linked metadata evidence so the normal API intent authority can use
    # an already reviewed identity without contacting an external service.
    seed = r"""
from datetime import UTC, datetime
from mediaflow.application.task_runtime import PersistentTaskCoordinator
from mediaflow.domain.media_evidence import EvidenceSection, PipelineEvidence
from mediaflow.domain.task_persistence import PersistentResultRecord, PersistentTaskStatus
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository

with SQLiteTaskRepository("/data/mediaflow.sqlite3") as repository:
    coordinator = PersistentTaskCoordinator(repository, repository)
    task = coordinator.create(
        "organize", execute_authorized=False, status=PersistentTaskStatus.COMPLETED,
    )
    item = coordinator.record_discovered(
        task.task_id, "source-storage", "source",
        "Release Manual Organize.2001.mkv", "Release Manual Organize.2001.mkv",
    )
    repository.append_evidence(PipelineEvidence(
        evidence_id="release-manual-evidence", task_id=task.task_id,
        item_id=item.item_id, attempts=1,
        source_storage_id="source-storage", source_path="Release Manual Organize.2001.mkv",
        captured_at=datetime.now(UTC), configuration_snapshot_id=None,
        configuration_snapshot_digest=None, outcome="planned",
        sections={"metadata": EvidenceSection(True, value={
            "provider": "tmdb", "providerId": "603", "mediaType": "movie",
            "title": "Release Manual Organize",
        })},
    ))
    repository.append_result(PersistentResultRecord(
        "release-manual-result", task.task_id, item.item_id,
        "source-storage", "Release Manual Organize.2001.mkv", "media-target",
        "Movies/Release Manual Organize/Release Manual Organize (2001).mkv",
        "A", "tmdb", "603", "A", "A", "A", "A", "MOVE", "dry_run",
        datetime.now(UTC), title="Release Manual Organize",
    ))
"""
    seeded = subprocess.run(
        [*command, "exec", "-T", "api", "python", "-"],
        cwd=ROOT,
        env=environment,
        input=seed,
        text=True,
        capture_output=True,
        check=False,
    )
    if seeded.returncode != 0:
        raise RuntimeError(f"manual Organize source-linked fixture failed: {seeded.stderr[:500]}")

    status, intent = json_request(
        base,
        "/api/resource-libraries/source/files/organize",
        admin,
        method="POST",
        body={"paths": [source.name]},
    )
    if status != 201:
        raise RuntimeError(f"manual Organize intent returned HTTP {status}")
    assert_manual_organize_fails_closed(
        base,
        admin,
        seeded_path=source.name,
        unseeded_path=unseeded.name,
        resource_library_id="source",
    )
    intent_item = intent["items"][0]
    status, intent = json_request(
        base,
        f"/api/operations/organize/intents/{intent['intentId']}"
        f"/items/{intent_item['itemId']}/choice",
        admin,
        method="POST",
        body={
            "expectedVersion": intent["version"],
            "expectedItemVersion": intent_item["version"],
            "recognitionTypeId": "A",
            # The current supported Choice contract names the bounded metadata
            # identity `metadata`; the superseded `metadataIdentity` request
            # shape is rejected with HTTP 400 by the current API.
            "metadata": {
                "provider": "tmdb",
                "providerId": "603",
                "mediaType": "movie",
                "title": "Release Manual Organize",
            },
            "namingPolicyId": "A",
            "classificationPolicyId": "A",
            "organizePolicyId": "A",
        },
    )
    if status != 200:
        raise RuntimeError(f"manual Organize choice returned HTTP {status}: {intent}")
    preview, analysis_run = _request_intent_plan_via_durable_analysis(base, admin, intent)
    analysis_task_id = analysis_run["organizeTaskId"]
    if not preview.get("zeroMutation"):
        raise RuntimeError("manual Organize Preview was not exact zero-mutation evidence")
    preview_item = next(
        (
            value
            for value in preview.get("items", [])
            if value.get("itemId") == intent_item["itemId"]
        ),
        None,
    )
    if preview_item is None:
        raise RuntimeError("manual Organize Preview omitted the selected item")
    if preview_item.get("status") != "previewed":
        # The pinned MetadataPolicy is offline (`mediaQueryType=none`) and the
        # Choice identity is grounded in the source-linked metadata evidence seeded
        # above, so this isolated harness must reach the real success path with
        # no network and no TMDB credential.  A Provider failure here is a hard
        # regression, never an accepted outcome.
        raise RuntimeError(
            "manual Organize Preview item did not reach the offline source-linked "
            f"success path: {preview_item}"
        )
    if not preview_item.get("plan"):
        raise RuntimeError("manual Organize Preview item did not produce an exact plan")
    status, execution = json_request(
        base,
        f"/api/operations/organize/previews/{preview['previewId']}/execute",
        admin,
        method="POST",
        body={
            "confirmation": True,
            "itemIds": [intent_item["itemId"]],
            "expectedIntentVersion": intent["version"],
        },
    )
    if status != 202:
        raise RuntimeError(
            f"manual Organize execution admission returned HTTP {status}: {execution}"
        )
    if execution.get("taskId") != analysis_task_id:
        raise RuntimeError(
            f"manual Organize execution did not continue the admitted analysis Task: {execution}"
        )

    def execution_complete() -> bool:
        current_status, detail = json_request(
            base,
            f"/api/operations/organize/executions/{execution['executionId']}",
            admin,
        )
        return current_status == 200 and detail.get("status") in {
            "completed",
            "partial_success",
            "failed",
        }

    wait_until(execution_complete, timeout=120.0, description="manual Organize Worker completion")
    status, detail = json_request(
        base,
        f"/api/operations/organize/executions/{execution['executionId']}",
        admin,
    )
    if status != 200 or detail.get("status") != "completed":
        raise RuntimeError(f"manual Organize execution did not complete successfully: {detail}")
    if detail.get("taskId") != analysis_task_id:
        raise RuntimeError(f"manual Organize completion was not the admitted Task: {detail}")
    items = detail.get("items") or []
    if len(items) != 1 or items[0].get("status") != "success":
        raise RuntimeError(f"manual Organize item did not complete successfully: {items}")
    if not source.exists():
        raise RuntimeError("manual Organize COPY unexpectedly removed the source")
    moved = list(target_root.rglob("Release Manual Organize*.mkv"))
    if len(moved) != 1:
        raise RuntimeError(f"manual Organize expected one target effect, found {len(moved)}")


def assert_manual_organize_fails_closed(
    base: str,
    admin: str,
    *,
    seeded_path: str,
    unseeded_path: str,
    resource_library_id: str,
) -> None:
    """A genuine Provider failure must stay an unavailable/fail-closed Preview.

    The offline success above must not have become a blanket fallback: a bounded
    identity that no source evidence grounds is still rejected, and a live
    MetadataPolicy with no reachable Provider still reports `unavailable`
    instead of being relabeled as success.
    """

    # The captured source-linked evidence legitimately grounds provider id 603, so an
    # invented identity must remain unverified at Choice admission.
    status, intent = json_request(
        base,
        f"/api/resource-libraries/{resource_library_id}/files/organize",
        admin,
        method="POST",
        body={"paths": [seeded_path]},
    )
    if status != 201:
        raise RuntimeError(f"manual Organize negative intent returned HTTP {status}")
    intent_item = intent["items"][0]
    status, body = json_request(
        base,
        f"/api/operations/organize/intents/{intent['intentId']}"
        f"/items/{intent_item['itemId']}/choice",
        admin,
        method="POST",
        body={
            "expectedVersion": intent["version"],
            "expectedItemVersion": intent_item["version"],
            "recognitionTypeId": "A",
            "metadata": {
                "provider": "tmdb",
                "providerId": "999999",
                "mediaType": "movie",
                "title": "Not Grounded By Any Source Evidence",
            },
            "namingPolicyId": "A",
            "classificationPolicyId": "A",
            "organizePolicyId": "A",
        },
    )
    if status != 400 or (body.get("error") or {}).get("code") != "metadata_unverified":
        raise RuntimeError(
            "manual Organize accepted an ungrounded metadata identity instead of "
            f"failing closed: HTTP {status} {body}"
        )

    # A live MetadataPolicy has no reachable Provider in this isolated harness, so
    # its Preview must remain an unavailable Provider failure, never a success.
    # This uses the deliberately un-seeded source, whose absence of durable source
    # authority leaves the offline pinned-identity path inapplicable.
    status, intent = json_request(
        base,
        f"/api/resource-libraries/{resource_library_id}/files/organize",
        admin,
        method="POST",
        body={"paths": [unseeded_path]},
    )
    if status != 201:
        raise RuntimeError(f"manual Organize live-policy intent returned HTTP {status}")
    intent_item = intent["items"][0]
    status, intent = json_request(
        base,
        f"/api/operations/organize/intents/{intent['intentId']}"
        f"/items/{intent_item['itemId']}/choice",
        admin,
        method="POST",
        body={
            "expectedVersion": intent["version"],
            "expectedItemVersion": intent_item["version"],
            # RecognitionType C pins MetadataPolicy C, which this harness leaves
            # live while pointing it at a Provider this deployment does not
            # configure.  The Provider bootstrap rejects that id before any HTTP
            # client exists, so the leg proves fail-closed behaviour without
            # contacting a remote Provider.
            "recognitionTypeId": "C",
            "namingPolicyId": "A",
            "classificationPolicyId": "A",
            "organizePolicyId": "A",
        },
    )
    if status != 200:
        raise RuntimeError(f"manual Organize live-policy choice returned HTTP {status}: {intent}")
    preview, _analysis_run = _request_intent_plan_via_durable_analysis(base, admin, intent)
    if not preview.get("zeroMutation"):
        raise RuntimeError("manual Organize live-policy Preview was not zero-mutation evidence")
    live_item = next(
        (
            value
            for value in preview.get("items", [])
            if value.get("itemId") == intent_item["itemId"]
        ),
        None,
    )
    if live_item is None:
        raise RuntimeError("manual Organize live-policy Preview omitted the selected item")
    if live_item.get("status") != "unavailable" or live_item.get("plan"):
        raise RuntimeError(
            f"a live MetadataPolicy without a reachable Provider was not fail-closed: {live_item}"
        )
    failure = live_item.get("failure") or {}
    if failure.get("category") != "provider_failure":
        raise RuntimeError(
            f"manual Organize live-policy failure was not a Provider failure: {failure}"
        )
    for surface in json.dumps(live_item):
        if "api.themoviedb.org" in surface:
            raise RuntimeError("manual Organize failure leaked a remote Provider endpoint")


def seed_release_state(command: list[str], environment: dict[str, str], canaries) -> None:
    authorization = canary_by_env(canaries, "MEDIAFLOW_AUTHORIZATION_CANARY")
    cookie = canary_by_env(canaries, "MEDIAFLOW_COOKIE_CANARY")
    code = r"""
import os
from datetime import UTC, datetime

from mediaflow.domain.logging import LogLevel, OperationalLogRecord
from mediaflow.domain.task_persistence import (
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    TaskItemStatus,
)
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository

DATABASE = "/data/mediaflow.sqlite3"
NOW = datetime.now(UTC)

with SQLiteConfigurationRepository(DATABASE) as configuration:
    active = configuration.get_active_revision()
    if active is None:
        raise RuntimeError("no Active managed revision is present")

with SQLiteTaskRepository(DATABASE) as repository:
    if repository.get_task("release-security-task") is not None:
        raise SystemExit(0)
    repository.create_task(
        PersistentTask(
            "release-security-task",
            "release-security-preview",
            PersistentTaskStatus.COMPLETED,
            True,
            NOW,
            NOW,
            NOW,
            NOW,
            total_items=1,
            completed_items=0,
            failed_items=1,
            configuration_snapshot_id=active.revision_id,
            configuration_snapshot_digest=active.digest,
        )
    )
    repository.upsert_item(
        PersistentTaskItem(
            "release-security-item",
            "release-security-task",
            "source-storage",
            "source",
            "release-security.mkv",
            "release-security.mkv",
            TaskItemStatus.FAILED,
            "failed",
            1,
            NOW,
            NOW,
            error="release security fixture",
        )
    )
    repository.append_result(
        PersistentResultRecord(
            "release-security-result",
            "release-security-task",
            "release-security-item",
            "source-storage",
            "release-security.mkv",
            "media-target",
            "Movies/Release Security/Release Security.mkv",
            "C",
            "tmdb",
            "999",
            "metadata-c",
            "naming-a",
            "classification-a",
            "organize-move",
            "MOVE",
            "failed",
            NOW,
            title="Release Security",
            error=(
                "Authorization: Bearer " + os.environ["RELEASE_SEED_AUTHORIZATION"] +
                " password=" + os.environ["RELEASE_SEED_COOKIE"]
            ),
        )
    )
    repository.append_operational_log(
        OperationalLogRecord(
            "release-security-log",
            NOW,
            LogLevel.INFO,
            "release-security",
            "release security fixture completed without secret values",
            task_id="release-security-task",
        )
    )
"""
    result = subprocess.run(
        [
            *command,
            "exec",
            "-T",
            "-e",
            f"RELEASE_SEED_AUTHORIZATION={authorization}",
            "-e",
            f"RELEASE_SEED_COOKIE={cookie}",
            "api",
            "python",
            "-",
        ],
        cwd=ROOT,
        env=environment,
        input=code,
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise RuntimeError(f"release security state fixture failed: {detail[:2000]}")


def assert_logs_and_database_clean(
    command: list[str],
    environment: dict[str, str],
    canaries,
) -> None:
    logs = run([*command, "logs", "--no-color", "--tail", "1000"], environment=environment)
    assert_no_canaries(logs.stdout + logs.stderr, canaries, "Compose service logs")
    code = r"""
import os
import pathlib

values = [
    os.environ[f"RELEASE_CANARY_{index}"]
    for index in range(int(os.environ["RELEASE_CANARY_COUNT"]))
]
found = []
for name in (
    "/data/mediaflow.sqlite3",
    "/data/mediaflow.sqlite3-wal",
    "/data/mediaflow.sqlite3-shm",
    "/data/mediaflow.sqlite3-journal",
):
    path = pathlib.Path(name)
    if not path.exists():
        continue
    data = path.read_bytes()
    for index, value in enumerate(values):
        if value.encode() in data:
            found.append(index)
print(" ".join(str(index) for index in found))
"""
    result = subprocess.run(
        [
            *command,
            "exec",
            "-T",
            "-e",
            f"RELEASE_CANARY_COUNT={len(canaries)}",
            *[
                option
                for index, (_label, value) in enumerate(canaries)
                for option in ("-e", f"RELEASE_CANARY_{index}={value}")
            ],
            "api",
            "python",
            "-c",
            code,
        ],
        cwd=ROOT,
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise RuntimeError(f"durable SQLite scan failed: {detail[:2000]}")
    found = [int(value) for value in result.stdout.split() if value.strip().isdigit()]
    if found:
        labels = [canaries[index][0] for index in found]
        raise RuntimeError(f"durable SQLite evidence contains: {', '.join(labels)}")


def release_security_smoke(project: str, image: str, keep: bool, canaries) -> None:
    api_port = free_port()
    with tempfile.TemporaryDirectory(prefix=f"{RELEASE_PREFIX}-") as directory:
        root = Path(directory)
        os.chmod(root, 0o755)
        config_file, environment_file, source_root, target_root, activation_file = (
            prepare_deployment_files(root, canaries)
        )
        with clean_release_context() as context:
            seed_private_canaries(context, canaries)
            environment = compose_environment(
                root,
                image,
                config_file=config_file,
                environment_file=environment_file,
                source_root=source_root,
                target_root=target_root,
                api_port=api_port,
            )
            command = compose_command(project, context)
            try:
                print("Building the exact candidate image from a clean checkout...")
                build = run(
                    [
                        "docker",
                        "build",
                        "--no-cache",
                        "--progress",
                        "plain",
                        "--file",
                        str(context / "Dockerfile"),
                        "--tag",
                        image,
                        str(context),
                    ],
                    environment=environment,
                )
                assert_no_canaries(build.stdout + build.stderr, canaries, "Docker build output")

                print("Inspecting image history, configuration and filesystem...")
                assert_image_clean(image, canaries)

                print("Rendering and inspecting Compose topology...")
                assert_compose_configuration(environment, image, canaries, context)

                print("Starting the isolated four-service stack...")
                run([*command, "up", "-d", "--no-build"], environment=environment)
                wait_for_services_healthy(
                    command,
                    environment,
                    expected=EXPECTED_SERVICES,
                )
                base = f"http://127.0.0.1:{api_port}"
                wait_for_api(base)
                print("Creating the first administrator from a host-issued setup code...")
                admin_cookie, _admin_username, _admin_password = bootstrap_account_session(
                    command, environment, base
                )
                wait_for_api(base, admin_cookie)

                print("Verifying non-root execution, mounts and process commands...")
                assert_runtime_boundaries(command, environment)

                print("Proving current V2 static serving and retired V1 routes...")
                assert_v2_static_serving(base, canaries)

                print("Activating the managed runtime snapshot...")
                activate_runtime(base, admin_cookie, activation_file)

                def management_ready() -> bool:
                    status, management = json_request(
                        base, "/api/management/readiness", admin_cookie
                    )
                    return (
                        status == 200
                        and management.get("managementReady") is True
                        and bool((management.get("active") or {}).get("revisionId"))
                    )

                wait_until(management_ready, timeout=90.0, description="managed runtime ready")

                print("Probing account-session authentication and zero-side-effect denial...")
                assert_rbac_and_no_side_effects(base, canaries, admin_cookie)

                print("Restarting Worker against the exact Active snapshot...")
                run([*command, "restart", "worker"], environment=environment)
                wait_for_services_healthy(
                    command,
                    environment,
                    expected=EXPECTED_SERVICES,
                )
                wait_for_api(base, admin_cookie)

                print("Admitting V2 manual Organize and observing resident Worker completion...")
                assert_v2_manual_organize(
                    base,
                    admin_cookie,
                    source_root,
                    target_root,
                    command,
                    environment,
                )

                print("Seeding durable Task/Result and scanning projections/exports...")
                seed_release_state(command, environment, canaries)
                assert_projection_exports(base, admin_cookie, canaries)

                print("Scanning service logs and durable SQLite evidence...")
                assert_logs_and_database_clean(command, environment, canaries)
                print("Release-security smoke acceptance passed.")
            finally:
                if not keep:
                    run(
                        [*command, "down", "-v", "--remove-orphans"],
                        environment=environment,
                        check=False,
                    )


def unsupported_host_access_failure(image: str, canaries) -> None:
    """Prove an unsupported host root fails closed without a fallback."""

    admin_token = canary_by_env(canaries, "MEDIAFLOW_API_TOKEN")
    with tempfile.TemporaryDirectory(prefix=f"{RELEASE_PREFIX}-hostroot-") as directory:
        root = Path(directory)
        os.chmod(root, 0o755)
        data = root / "data"
        data.mkdir()
        config = root / "unsafe.json"
        document = json.loads(
            subprocess.check_output(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "make_deployment_config.py"),
                    "--configuration",
                ],
                cwd=ROOT,
                text=True,
            )
        )
        document["storages"][0]["rootPath"] = "/"
        config.write_text(json.dumps(document), encoding="utf-8")
        environment = root / "deployment.env"
        environment.write_text(f"MEDIAFLOW_API_TOKEN={admin_token}\n", encoding="utf-8")
        result = subprocess.run(
            [
                "docker",
                "run",
                "--rm",
                "-v",
                f"{data}:/data",
                "-v",
                f"{config}:/config/mediaflow.json:ro",
                "-v",
                f"{environment}:/run/mediaflow/deployment.env:ro",
                "-e",
                "MEDIAFLOW_CONFIG=/config/mediaflow.json",
                "-e",
                "MEDIAFLOW_DATA_DIR=/data",
                "-e",
                "MEDIAFLOW_ENV_FILE=/run/mediaflow/deployment.env",
                image,
                "api",
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        detail = result.stderr + result.stdout
        assert_no_canaries(detail, canaries, "unsupported-host failure output")
        if result.returncode == 0 or "unsupported" not in detail:
            raise RuntimeError("unsupported host root did not fail closed with a bounded message")


def retired_identity_input_failure(image: str, canaries) -> None:
    """Prove retired startup identity fields fail closed before any store opens."""

    admin_token = canary_by_env(canaries, "MEDIAFLOW_API_TOKEN")
    with tempfile.TemporaryDirectory(prefix=f"{RELEASE_PREFIX}-retired-") as directory:
        root = Path(directory)
        os.chmod(root, 0o755)
        data = root / "data"
        data.mkdir()
        config = root / "retired.json"
        document = json.loads(
            subprocess.check_output(
                [sys.executable, str(ROOT / "scripts" / "make_deployment_config.py")],
                cwd=ROOT,
                text=True,
            )
        )
        document["api"] = {
            "principals": [{"id": "admin", "tokenEnv": "MEDIAFLOW_API_TOKEN", "roles": ["admin"]}],
            "tokenEnv": "MEDIAFLOW_API_TOKEN",
        }
        config.write_text(json.dumps(document), encoding="utf-8")
        environment = root / "deployment.env"
        environment.write_text(f"MEDIAFLOW_API_TOKEN={admin_token}\n", encoding="utf-8")
        result = subprocess.run(
            [
                "docker",
                "run",
                "--rm",
                "-v",
                f"{data}:/data",
                "-v",
                f"{config}:/config/mediaflow.json:ro",
                "-v",
                f"{environment}:/run/mediaflow/deployment.env:ro",
                "-e",
                "MEDIAFLOW_CONFIG=/config/mediaflow.json",
                "-e",
                "MEDIAFLOW_DATA_DIR=/data",
                "-e",
                "MEDIAFLOW_ENV_FILE=/run/mediaflow/deployment.env",
                image,
                "api",
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        detail = result.stderr + result.stdout
        assert_no_canaries(detail, canaries, "retired-identity failure output")
        if result.returncode == 0:
            raise RuntimeError("retired startup identity fields did not fail closed")
        if "api.principals is retired" not in detail or "api.tokenEnv is retired" not in detail:
            raise RuntimeError("retired startup identity fields did not name the keys to remove")
        if (data / "mediaflow.sqlite3").exists():
            raise RuntimeError("retired startup identity fields created a database")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default=IMAGE_TAG)
    parser.add_argument("--keep", action="store_true", help="keep containers for inspection")
    arguments = parser.parse_args()
    if shutil.which("docker") is None:
        print("Docker engine is unavailable; release-security smoke acceptance SKIP")
        return 0
    suffix = f"{os.getpid()}-{int(time.time())}"
    canaries = make_canaries()
    release_security_smoke(
        f"{RELEASE_PREFIX}-{suffix}",
        arguments.image,
        keep=arguments.keep,
        canaries=canaries,
    )
    unsupported_host_access_failure(arguments.image, canaries)
    retired_identity_input_failure(arguments.image, canaries)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
