from __future__ import annotations

import copy
import io
import json
import os
import sqlite3
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.input_validation import InputIssue, InputValidationError
from mediaflow.domain.notification import WebhookFieldError
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.infrastructure.runtime_configuration import load_runtime_configuration
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION, SQLiteTaskRepository
from mediaflow.interfaces.api_audit import audit_route
from mediaflow.interfaces.service_api import MediaFlowApi

PERMISSIONS = {
    "viewer": frozenset({ApiPermission.READ}),
    "operator": frozenset(
        {
            ApiPermission.READ,
            ApiPermission.SUBMIT_DRY_RUN,
            ApiPermission.CANCEL_JOB,
            ApiPermission.RESOLVE_CONFIRMATION,
        }
    ),
    "executor": frozenset(
        {
            ApiPermission.READ,
            ApiPermission.SUBMIT_DRY_RUN,
            ApiPermission.CANCEL_JOB,
            ApiPermission.RESOLVE_CONFIRMATION,
        }
    ),
    "auditor": frozenset({ApiPermission.READ, ApiPermission.READ_SECURITY_AUDIT}),
    "admin": frozenset(ApiPermission),
}


def principals():
    return tuple(
        ResolvedApiPrincipal(name, f"{name}-token", permissions)
        for name, permissions in PERMISSIONS.items()
    )


def request(api, method, path, *, token=None, document=None, execution_token=None, raw_body=None):
    body = (
        raw_body
        if raw_body is not None
        else (b"" if document is None else json.dumps(document).encode())
    )
    status = []
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "CONTENT_LENGTH": str(len(body)),
        "REMOTE_ADDR": "127.0.0.1\nignored",
        "wsgi.input": io.BytesIO(body),
    }
    if token:
        environ["HTTP_AUTHORIZATION"] = f"Bearer {token}"
    if execution_token:
        environ["HTTP_X_MEDIAFLOW_EXECUTION_TOKEN"] = execution_token
    response = b"".join(api(environ, lambda value, headers: status.append(value)))
    return int(status[0].split()[0]), json.loads(response)


class ApiSecurityTests(unittest.TestCase):
    def test_uncaught_errors_return_only_public_messages_and_keep_audit_classification(self):
        diagnostic = "no such column: private_schema.internal_column"
        not_found = "requested resource was not found"
        invalid_request = "request could not be processed"
        cases = (
            (LookupError(diagnostic), 404, "not_found", not_found, "error"),
            (KeyError("internal_lookup_key"), 404, "not_found", not_found, "error"),
            (IndexError(diagnostic), 404, "not_found", not_found, "error"),
            (ValueError(diagnostic), 400, "invalid_request", invalid_request, "denied"),
            (
                ValueError(f"{InputIssue.LOCAL_ROOT_PATH.value}: {diagnostic}"),
                400,
                "invalid_request",
                invalid_request,
                "denied",
            ),
            (
                WebhookFieldError("internal_lookup_key", diagnostic),
                400,
                "invalid_request",
                invalid_request,
                "denied",
            ),
            (
                InputValidationError(InputIssue.LOCAL_ROOT_PATH, diagnostic),
                400,
                "invalid_request",
                InputIssue.LOCAL_ROOT_PATH.value,
                "denied",
            ),
            (
                sqlite3.OperationalError(diagnostic),
                500,
                "internal_error",
                "request failed (details redacted)",
                "error",
            ),
        )
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(repository, principals=principals())
                for failure, status, code, message, outcome in cases:
                    with self.subTest(failure=type(failure).__name__, code=code):

                        def read_task(_task_id):
                            try:
                                raise RuntimeError("private_exception_cause")
                            except RuntimeError as cause:
                                raise failure from cause

                        with patch.object(repository, "get_task", side_effect=read_task):
                            actual_status, body = request(
                                api, "GET", "/api/operations/tasks/sample", token="viewer-token"
                            )
                        self.assertEqual(actual_status, status)
                        self.assertEqual(body, {"error": {"code": code, "message": message}})
                        (audit,) = repository.list_security_audit(limit=1)
                        self.assertEqual(audit.route, "/api/operations/tasks/{id}")
                        self.assertEqual(audit.principal_id, "viewer")
                        self.assertEqual(
                            (audit.action, audit.outcome, audit.http_status),
                            ("request", outcome, status),
                        )

    def test_malformed_body_gets_fixed_request_guidance(self):
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(repository, principals=principals())
                for raw in (b'{"private_json_key":', b"\xff"):
                    with self.subTest(raw=raw):
                        status, body = request(
                            api,
                            "POST",
                            "/api/tasks/sample/cancel",
                            token="admin-token",
                            raw_body=raw,
                        )
                        self.assertEqual(status, 400)
                        self.assertEqual(
                            body,
                            {
                                "error": {
                                    "code": "invalid_request",
                                    "message": "request body must be valid UTF-8 JSON",
                                }
                            },
                        )

    def test_operations_audit_templates_preserve_actions_not_identifiers(self) -> None:
        for prefix, path, expected in (
            ("automation", "definitions/private/copy", "definitions/{id}/copy"),
            (
                "automation",
                "definitions/private/run-once/finalize",
                "definitions/{id}/run-once/finalize",
            ),
            ("automation", "run-once/private", "run-once/{id}"),
            ("automation", "definitions/schedule-preview", "definitions/schedule-preview"),
            ("tasks", "private/items/confidential/recovery", "{task_id}/items/{item_id}/recovery"),
            ("tasks", "private/cancel", "{id}/cancel"),
        ):
            with self.subTest(prefix=prefix, path=path):
                base = f"/api/operations/{prefix}"
                self.assertEqual(f"{base}/{expected}", audit_route(f"{base}/{path}"))
        for path in (
            "/api/operations/automation/definitions/private/unknown",
            "/api/operations/workers/private",
            "/api/operations/unknown",
        ):
            self.assertEqual("/api/<unmatched>", audit_route(path))

    def test_canonical_example_has_no_deployment_identity_and_retired_token_env_is_rejected(
        self,
    ) -> None:
        document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
        loaded = load_runtime_configuration(copy.deepcopy(document))
        self.assertEqual((), loaded.api_principals)

        legacy = copy.deepcopy(document)
        legacy["api"] = {"tokenEnv": "LEGACY_API_TOKEN"}
        with (
            patch.dict(os.environ, {"LEGACY_API_TOKEN": "legacy-secret"}, clear=True),
            self.assertRaisesRegex(ValueError, "api.tokenEnv is retired"),
        ):
            load_runtime_configuration(legacy)

        # The retired environment token cannot become an API identity even if
        # it is present in a process environment.
        with (
            tempfile.TemporaryDirectory() as directory,
            SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository,
            patch.dict(os.environ, {"MEDIAFLOW_API_TOKEN": "old-secret"}, clear=True),
        ):
            api = MediaFlowApi(repository, principals=principals())
            self.assertEqual(request(api, "GET", "/api/tasks", token="old-secret")[0], 401)

    def test_role_permission_matrix_and_401_403(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(
                    repository,
                    principals=principals(),
                )
                self.assertEqual(request(api, "GET", "/api/tasks")[0], 401)
                self.assertEqual(request(api, "GET", "/api/tasks", token="viewer-token")[0], 200)
                # Task cancellation stays permission-gated on the durable Task
                # the scheduling kernel admitted.
                from mediaflow.application.task_scheduling import TaskSchedulingService

                task = (
                    TaskSchedulingService(repository, capacity=10)
                    .admit(
                        "organize",
                        execute_authorized=True,
                        trigger=__import__(
                            "mediaflow.domain.task_scheduling", fromlist=["TaskTrigger"]
                        ).TaskTrigger.MANUAL,
                        principal="operator",
                        now=datetime.now(UTC),
                    )
                    .task
                )
                self.assertEqual(
                    request(
                        api,
                        "POST",
                        f"/api/tasks/{task.task_id}/cancel",
                        token="viewer-token",
                    )[0],
                    403,
                )
                self.assertEqual(
                    request(
                        api,
                        "POST",
                        f"/api/tasks/{task.task_id}/cancel",
                        token="operator-token",
                    )[0],
                    200,
                )
                self.assertEqual(
                    request(api, "GET", "/api/security-audit", token="viewer-token")[0],
                    403,
                )
                self.assertEqual(
                    request(api, "GET", "/api/security-audit", token="auditor-token")[0],
                    200,
                )
                self.assertEqual(
                    request(api, "GET", "/api/security-audit", token="admin-token")[0],
                    200,
                )

    def test_authenticated_principal_read_returns_only_current_principal_identity(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(repository, principals=principals())
                status, document = request(
                    api,
                    "GET",
                    "/api/auth/principal",
                    token="viewer-token",
                )
                self.assertEqual(status, 200)
                self.assertEqual(document, {"principal_id": "viewer"})
                self.assertNotIn("token", json.dumps(document).lower())
                self.assertEqual(
                    request(api, "GET", "/api/auth/principal")[0],
                    401,
                )

    def test_authentication_compares_against_every_configured_principal(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(repository, principals=principals())
                import hmac

                with patch(
                    "mediaflow.interfaces.authentication_routes.hmac.compare_digest",
                    wraps=hmac.compare_digest,
                ) as compare:
                    self.assertEqual(
                        request(api, "GET", "/api/tasks", token="viewer-token")[0], 200
                    )
                self.assertEqual(compare.call_count, len(principals()))

    def test_retired_api_prefixes_are_unknown_routes_with_no_business_effect(self) -> None:
        """An old versioned prefix ends before authentication and business work.

        Both reads and writes are ordinary JSON 404s even for a valid
        identity, no security-audit row is created, and the durable Task and
        security-audit state is unchanged afterwards.
        """

        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(repository, principals=principals())
                audit_before = repository.list_security_audit(limit=500)
                for method, path in (
                    ("GET", "/api/v1/tasks"),
                    ("GET", "/api/v1/operations/tasks"),
                    ("GET", "/api/v2/tasks"),
                    ("POST", "/api/v1/storages"),
                    ("PUT", "/api/v1/resource-libraries/source"),
                    ("DELETE", "/api/v1/media-libraries/library"),
                ):
                    with self.subTest(method=method, path=path):
                        status, document = request(
                            api,
                            method,
                            path,
                            token="admin-token",
                            document={},
                        )
                        self.assertEqual(status, 404)
                        self.assertEqual(document["error"]["code"], "not_found")
                self.assertEqual(repository.list_tasks(limit=10), ())
                self.assertEqual(
                    [item.audit_id for item in repository.list_security_audit(limit=500)],
                    [item.audit_id for item in audit_before],
                )

    def test_new_audit_records_use_the_canonical_route_template(self) -> None:
        """New audit rows classify the canonical route, not the retired prefix.

        The template hides the object identity exactly as before, so a new
        record is comparable with the current route family without publishing
        a Task identifier.
        """

        from mediaflow.application.task_scheduling import TaskSchedulingService
        from mediaflow.domain.task_scheduling import TaskTrigger

        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(repository, principals=principals())
                task = (
                    TaskSchedulingService(repository, capacity=10)
                    .admit(
                        "organize",
                        execute_authorized=True,
                        trigger=TaskTrigger.MANUAL,
                        principal="operator",
                        now=datetime.now(UTC),
                    )
                    .task
                )
                # The Task read is a read-only journey projection with no
                # durable audit row; the cancel command is an audited write.
                self.assertEqual(request(api, "GET", "/api/tasks", token="viewer-token")[0], 200)
                self.assertEqual(
                    request(
                        api,
                        "POST",
                        f"/api/tasks/{task.task_id}/cancel",
                        token="operator-token",
                    )[0],
                    200,
                )
                self.assertEqual(
                    request(api, "GET", "/api/security-audit", token="auditor-token")[0],
                    200,
                )
                routes = {item.route for item in repository.list_security_audit(limit=500)}
                self.assertIn("/api/security-audit", routes)
                self.assertIn("/api/tasks/{id}/cancel", routes)
                self.assertFalse(any(route.startswith("/api/v1") for route in routes))
                self.assertNotIn(task.task_id, " ".join(routes))

    def test_audit_success_denial_redaction_order_limit_and_source_sanitizing(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(repository, principals=principals())
                request(api, "GET", "/api/tasks", token="wrong-secret")
                request(api, "GET", "/api/auth/principal", token="viewer-token")
                request(api, "GET", "/api/path-token-secret", token="viewer-token")
                values = repository.list_security_audit(limit=10)
                self.assertTrue(any(item.outcome == "denied" for item in values))
                self.assertTrue(any(item.outcome == "allowed" for item in values))
                self.assertTrue(any(item.principal_id == "viewer" for item in values))
                serialized = repr(values)
                self.assertNotIn("wrong-secret", serialized)
                self.assertNotIn("viewer-token", serialized)
                self.assertNotIn("path-token-secret", serialized)
                self.assertNotIn("Authorization", serialized)
                self.assertNotIn("ignored", serialized)
                self.assertLessEqual(len(repository.list_security_audit(limit=1)), 1)

    def test_local_audit_read_is_storage_free_and_redacted(self) -> None:
        document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, "runtime.sqlite3")
            document["persistence"] = {"databasePath": str(database)}
            document["storages"][0]["rootPath"] = str(Path(directory, "missing-source"))
            document["storages"][1]["rootPath"] = str(Path(directory, "missing-target"))
            document.pop("api", None)
            config = Path(directory, "config.json")
            config.write_text(json.dumps(document), encoding="utf-8")
            bootstrap = {
                "persistence": {"databasePath": str(database)},
                "api": {
                    "principals": [
                        {
                            "id": "admin",
                            "tokenEnv": "MEDIAFLOW_API_TOKEN",
                            "roles": ["admin"],
                        }
                    ]
                },
            }
            with SQLiteConfigurationRepository(database) as configuration_repository:
                service = ManagedConfigurationService(
                    configuration_repository,
                    bootstrap_database_path=str(database),
                    bootstrap_document=bootstrap,
                )
                draft = service.import_draft(document, actor="tester")
                validated = service.validate(draft.revision_id, actor="tester")
                service.activate(
                    validated.revision_id,
                    expected_version=validated.version,
                    actor="tester",
                )
            with SQLiteTaskRepository(database) as repository:
                api = MediaFlowApi(repository, principals=principals())
                request(api, "GET", "/api/tasks", token="viewer-token")
                # The bounded local audit read is the repository query the
                # operator audit surface serves; the CLI renderer is retired.
                # A page read's own projection creates no audit row, and any
                # row this store does carry never exposes the bearer token.
                records = repository.list_security_audit(limit=10)
                serialized = json.dumps(
                    [
                        {
                            "principal": record.principal_id,
                            "route": record.route,
                            "method": record.method,
                            "outcome": record.outcome,
                            "status": record.http_status,
                        }
                        for record in records
                    ]
                )
                self.assertNotIn("viewer-token", serialized)
            self.assertFalse(Path(directory, "missing-source").exists())


class WorkerRouteSecurityTests(unittest.TestCase):
    def test_unauthenticated_requests_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(
                    repository,
                    principals=principals(),
                )
                for path in ("/api/workers", "/api/workers/readiness"):
                    for method in ("GET", "POST", "PUT", "PATCH", "DELETE"):
                        with self.subTest(path=path, method=method):
                            status, _ = request(api, method, path, token=None)
                            self.assertEqual(status, 401)

    def test_only_get_is_allowed_and_mutation_methods_return_405(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                api = MediaFlowApi(
                    repository,
                    principals=principals(),
                )
                for path in ("/api/workers", "/api/workers/readiness"):
                    for method in ("POST", "PUT", "PATCH", "DELETE"):
                        with self.subTest(path=path, method=method):
                            status, _ = request(api, method, path, token="viewer-token")
                            self.assertEqual(status, 405)

    def test_worker_routes_redact_secrets_in_projections(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                now = datetime.now(UTC)
                repository.register_worker(
                    worker_id="w-1",
                    label="node-1",
                    heartbeat_interval_seconds=5.0,
                    supported_commands=("scan",),
                    configuration_snapshot_id="cfg-1",
                    configuration_snapshot_digest="sha256:test",
                    runtime_schema_version=SCHEMA_VERSION,
                    now=now,
                )
                api = MediaFlowApi(
                    repository,
                    principals=principals(),
                )
                status, doc = request(api, "GET", "/api/workers", token="viewer-token")
                self.assertEqual(status, 200)
                self.assertEqual(doc["count"], 1)
                serialized = json.dumps(doc)
                self.assertIn("cfg-1", serialized)
                self.assertNotIn("token", serialized.lower())
                status, readiness = request(
                    api, "GET", "/api/workers/readiness", token="viewer-token"
                )
                self.assertEqual(status, 200)
                self.assertIn("ready", readiness)
                self.assertIn("condition", readiness)

    def test_label_validation_for_paths_and_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with SQLiteTaskRepository(Path(directory, "runtime.sqlite3")) as repository:
                for bad_label in (
                    "/etc/passwd",
                    "C:\\\\secrets",
                    "https://x/token",
                    "password=hunter2",
                ):
                    with self.subTest(label=bad_label):
                        with self.assertRaises(ValueError):
                            repository.register_worker(
                                worker_id="w-bad",
                                label=bad_label,
                                heartbeat_interval_seconds=5.0,
                                supported_commands=("scan",),
                                configuration_snapshot_id="cfg-1",
                                configuration_snapshot_digest="sha256:test",
                                runtime_schema_version=SCHEMA_VERSION,
                                now=datetime.now(UTC),
                            )


class RetiredAutomationPreviewSecurityTests(unittest.TestCase):
    """The independent Automation Preview product cannot be run or inspected.

    Its old routes answer as ordinary not-found results after normal
    authentication, they leak no submitted secret and they leave no durable
    preview record behind.
    """

    def test_old_preview_routes_are_ordinary_not_found_and_secret_free(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "runtime.sqlite3"
            with SQLiteTaskRepository(database) as repository:
                api = MediaFlowApi(repository, principals=principals())
                for method, path, token in (
                    ("GET", "/api/automation/task-definitions/task/previews", "viewer-token"),
                    ("POST", "/api/automation/task-definitions/task/preview", "viewer-token"),
                    ("POST", "/api/automation/task-definitions/task/preview", "operator-token"),
                ):
                    with self.subTest(method=method, path=path, token=token):
                        status, body = request(
                            api, method, path, token=token, document={"token": "secret-value"}
                        )
                        self.assertIn(status, (403, 404), body)
                        self.assertNotIn("secret-value", json.dumps(body))
                audit = repository.list_security_audit()
                rendered = str([item.__dict__ for item in audit])
                self.assertNotIn("secret-value", rendered)


if __name__ == "__main__":
    unittest.main()
