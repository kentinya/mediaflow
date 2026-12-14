"""V2 Notification operator journey over the real managed API.

These regressions drive the real ``MediaFlowApi`` against a real managed
configuration runtime and the real Webhook/notification services. They prove
the new ``/api/operations/notifications/*`` read projections are bounded
operator documents — no revision digests, no secret values, no delivery bodies,
no signature material — with backend-authoritative actions and published state;
that the exact-revision signed test sends exactly one request and never
creates a delivery or mutates configuration; that the Webhook-object-scoped
publication applies only the submitted Webhook change; that delivery list/detail truthfully
distinguish every durable status and lease state; that recovery is exact,
optimistically fenced, permission-gated and isolated; and that the existing
``/api/notifications`` and configuration surfaces remain untouched for V1
clients.
"""

from __future__ import annotations

import io
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.notification import NotificationPublisher, NotificationWorker
from mediaflow.domain.configuration_management import ManagedConfigurationStatus
from mediaflow.domain.notification import (
    NotificationDeliveryStatus,
    NotificationEvent,
    NotificationEventType,
    WebhookDefinition,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.infrastructure.local_storage import LocalStorage
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi

ADMIN_TOKEN = "notification-admin-token"
VIEWER_TOKEN = "notification-viewer-token"
MANAGER_TOKEN = "notification-manager-token"
ACTIVATOR_TOKEN = "notification-activator-token"

OPERATIONS_ROUTE = "/api/operations/notifications/webhooks"

WEBHOOK_ID = "operations-webhook"
SECRET_ENV = "MEDIAFLOW_NOTIFICATION_TEST_SECRET"
SECRET_VALUE = "notification-test-secret-value"

_FORBIDDEN_DOCUMENT_KEYS = (
    "digest",
    "configurationRevisionDigest",
    "configurationSnapshotDigest",
    "signature",
)
_FORBIDDEN_SUBSTRINGS = (
    "Bearer ",
    SECRET_VALUE,
    "X-MediaFlow-Signature",
    "authorization:",
)


def _document(root: Path) -> dict:
    value = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
    value["persistence"]["databasePath"] = str(root / "runtime.sqlite3")
    value["historyPath"] = str(root / "history.jsonl")
    for storage in value["storages"]:
        storage["rootPath"] = str(root / storage["id"])
    # The canonical example stores Webhooks at the root; use the journey's
    # exact identity and deployment-owned secret reference.
    for item in value.get("webhooks", []):
        item["id"] = WEBHOOK_ID
        item["secretEnv"] = SECRET_ENV
    return value


def _request(
    api,
    path: str,
    *,
    method: str = "GET",
    body: object | None = None,
    token: str = ADMIN_TOKEN,
    query: str = "",
) -> tuple[int, object]:
    payload = b"" if body is None else json.dumps(body).encode("utf-8")
    statuses: list[str] = []
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "QUERY_STRING": query,
        "CONTENT_LENGTH": str(len(payload)),
        "wsgi.input": io.BytesIO(payload),
        "REMOTE_ADDR": "127.0.0.1",
        "HTTP_AUTHORIZATION": f"Bearer {token}",
    }
    result = b"".join(api(environ, lambda status, _headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(result)


def _assert_operator_document_clean(document: object) -> None:
    """No digest, secret value, signature or credential evidence."""

    text = json.dumps(document, ensure_ascii=False)
    lowered = text.lower()
    for key in _FORBIDDEN_DOCUMENT_KEYS:
        assert f'"{key}"' not in text, f"operator document leaked {key}"
    for substring in _FORBIDDEN_SUBSTRINGS:
        assert substring.lower() not in lowered, f"operator document leaked {substring!r}"
    if isinstance(document, dict):
        for value in document.values():
            _assert_operator_document_clean(value)
    elif isinstance(document, list):
        for value in document:
            _assert_operator_document_clean(value)


def _webhook_document(**changes) -> dict:
    value = {
        "id": WEBHOOK_ID,
        "url": "https://example.invalid/hooks/mediaflow",
        "secretEnv": SECRET_ENV,
        "events": ["task.completed", "task.failed"],
        "enabled": True,
        "timeoutSeconds": 10,
        "maxAttempts": 3,
        "baseRetrySeconds": 2,
        "maxRetrySeconds": 10,
    }
    value.update(changes)
    return value


class FakeTransport:
    def __init__(self, *results) -> None:
        self.results = list(results or (204,))
        self.requests: list[object] = []

    def send(self, request) -> int:
        self.requests.append(request)
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


class NotificationHarness:
    """Managed Draft/Active configuration plus the real API surface."""

    def __init__(self, directory: str, transport: FakeTransport | None = None):
        self.directory = Path(directory)
        self.transport = transport if transport is not None else FakeTransport()
        document = _document(self.directory)
        self.configuration_repository = SQLiteConfigurationRepository(
            self.directory / "configuration.sqlite3"
        )
        self.configuration = ManagedConfigurationService(
            self.configuration_repository,
            bootstrap_database_path=str(self.directory / "runtime.sqlite3"),
        )
        self.objects = ConfigurationObjectService(self.configuration)
        self.draft = self.configuration.import_draft(document, actor="bootstrap")
        validated = self.configuration.validate(self.draft.revision_id, actor="bootstrap")
        self.configuration.activate(
            validated.revision_id,
            expected_version=validated.version,
            actor="bootstrap",
        )
        self.repository = SQLiteTaskRepository(str(self.directory / "runtime.sqlite3"))
        permissions = {
            ADMIN_TOKEN: frozenset(ApiPermission),
            VIEWER_TOKEN: frozenset({ApiPermission.READ}),
            MANAGER_TOKEN: frozenset(
                {
                    ApiPermission.READ,
                    ApiPermission.MANAGE_CONFIGURATION,
                    ApiPermission.SUBMIT_DRY_RUN,
                    ApiPermission.CANCEL_JOB,
                }
            ),
            ACTIVATOR_TOKEN: frozenset(
                {
                    ApiPermission.READ,
                    ApiPermission.ACTIVATE_CONFIGURATION,
                }
            ),
        }
        principals = tuple(
            ResolvedApiPrincipal(token, token, permissions[token]) for token in permissions
        )
        self.bootstrap_document = document
        self.api = MediaFlowApi(
            self.repository,
            principals=principals,
            configuration_service=self.configuration,
            bootstrap_document=document,
            webhook_transport=self.transport,
        )

    def close(self) -> None:
        self.repository.close()
        self.configuration_repository.close()

    # ------------------------------------------------------------------
    # Journey helpers

    def publish_webhook(self, document: dict | None = None):
        """Publish one Webhook object directly and return the new Active identity.

        A definition whose id matches the Active definition uses the
        exact-bound edit route (which also migrates a legacy nested spelling to
        the canonical root section); any other id uses the create route.
        """

        stored = document or _webhook_document()
        active = self.configuration.active()
        version = active.version
        if stored.get("id") == WEBHOOK_ID:
            route = (
                f"/api/configuration/revisions/{active.revision_id}/objects/webhooks/{WEBHOOK_ID}"
            )
            method = "PUT"
        else:
            route = f"/api/configuration/revisions/{active.revision_id}/objects/webhooks"
            method = "POST"
        with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
            status, response = _request(
                self.api,
                route,
                method=method,
                body={"object": stored, "expectedVersion": version},
            )
        assert status == 200, response
        assert response.get("webhook", {}).get("id"), response
        published = self.configuration.active()
        return published.revision_id, published.version

    def active_webhook_definition(self) -> WebhookDefinition:
        document = self.configuration.active().document
        section = document.get("webhooks")
        if not isinstance(section, list):
            section = document.get("notifications", {}).get("webhooks", [])
        raw = next(item for item in section if item.get("id") == WEBHOOK_ID)
        return WebhookDefinition.from_document(raw)

    def publish_delivery(self, event_id: str, *, occurred_at=None):
        definition = self.active_webhook_definition()
        event = NotificationEvent(
            event_id,
            NotificationEventType.TASK_COMPLETED,
            occurred_at or datetime.now(UTC),
            {"jobId": event_id},
        )
        created = NotificationPublisher(self.repository, (definition,)).publish(event)
        assert created, f"delivery for {event_id!r} was not created"
        return created[0]

    def run_worker(self, *, transport=None, attempts=None, clock=None):
        definition = self.active_webhook_definition()
        if attempts is not None:
            definition = WebhookDefinition(
                definition.webhook_id,
                definition.url,
                definition.secret_env,
                definition.events,
                enabled=definition.enabled,
                timeout_seconds=definition.timeout_seconds,
                max_attempts=attempts,
                base_retry_seconds=definition.base_retry_seconds,
                max_retry_seconds=definition.max_retry_seconds,
            )
        return NotificationWorker(
            self.repository,
            {WEBHOOK_ID: (definition, SECRET_VALUE)},
            transport if transport is not None else self.transport,
            **({} if clock is None else {"clock": clock}),
        ).run_next()


class WebhookDefinitionsPageTests(unittest.TestCase):
    def test_list_page_is_bounded_digest_free_and_state_truthful(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                status, page = _request(harness.api, OPERATIONS_ROUTE)
                self.assertEqual(status, 200)
                _assert_operator_document_clean(page)
                self.assertEqual(page["total"], 1)
                self.assertFalse(page["truncated"])
                self.assertNotIn("draftState", page)
                self.assertEqual(
                    page["supportedEvents"],
                    ["task.completed", "task.failed", "task.cancelled", "schedule.emitted"],
                )
                item = page["items"][0]
                self.assertEqual(
                    item["document"]["id"] if "document" in item else item["id"], WEBHOOK_ID
                )
                self.assertNotIn("definitionState", item)
                self.assertNotIn("draftState", item)
                self.assertEqual(
                    item["activeConfiguration"]["revisionId"],
                    harness.configuration.active().revision_id,
                )
                readiness = item["secretReadiness"]
                self.assertEqual(readiness[0]["field"], "secretEnv")
                self.assertEqual(readiness[0]["env"], SECRET_ENV)
                self.assertIn(readiness[0]["state"], {"SET", "UNSET"})
                self.assertTrue(item["structuralValid"])
                for name in (
                    "detail",
                    "test",
                    "edit",
                    "copy",
                    "enable",
                    "disable",
                ):
                    action = item["actions"][name]
                    self.assertIn("available", action)
                    self.assertIn("method", action)
                self.assertEqual(
                    item["actions"]["detail"]["path"], f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}"
                )
                self.assertTrue(item["actions"]["edit"]["available"])
                self.assertEqual(
                    item["actions"]["edit"]["path"],
                    f"/api/configuration/revisions/"
                    f"{harness.configuration.active().revision_id}/objects/"
                    f"webhooks/{WEBHOOK_ID}",
                )
                for retired in ("draftCreate", "createDraft", "activate"):
                    self.assertNotIn(retired, item["actions"])
                self.assertNotIn("createDraft", page["actions"])
            finally:
                harness.close()

    def test_viewer_read_is_permitted_but_management_actions_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                status, page = _request(harness.api, OPERATIONS_ROUTE, token=VIEWER_TOKEN)
                self.assertEqual(status, 200)
                item = page["items"][0]
                self.assertFalse(item["actions"]["test"]["available"])
                self.assertIn("permission", item["actions"]["test"]["reason"])
                self.assertFalse(item["actions"]["edit"]["available"])
                self.assertFalse(item["actions"]["copy"]["available"])
                self.assertFalse(item["actions"]["test"]["available"])
                for retired in ("draftCreate", "activate"):
                    self.assertNotIn(retired, item["actions"])
                self.assertNotIn("createDraft", page["actions"])
                self.assertTrue(item["actions"]["detail"]["available"])

                status, denied = _request(
                    harness.api, OPERATIONS_ROUTE, method="POST", token=VIEWER_TOKEN
                )
                self.assertEqual(status, 405)
            finally:
                harness.close()

    def test_manager_without_publish_permission_only_reads(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                status, page = _request(harness.api, OPERATIONS_ROUTE, token=MANAGER_TOKEN)
                self.assertEqual(status, 200)
                self.assertFalse(page["actions"]["create"]["available"])
                self.assertIn("activate_configuration", page["actions"]["create"]["reason"])
                item = page["items"][0]
                self.assertTrue(item["actions"]["detail"]["available"])
                for name in ("test", "edit", "copy", "enable", "disable"):
                    self.assertFalse(item["actions"][name]["available"], name)
                    self.assertIn("activate_configuration", item["actions"][name]["reason"])

                status, detail = _request(
                    harness.api, f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}", token=MANAGER_TOKEN
                )
                self.assertEqual(status, 200)
                self.assertNotIn("draftState", detail["webhook"])
                self.assertNotIn("definitionState", detail["webhook"])
                self.assertIn("supportedEvents", detail)
                self.assertFalse(detail["webhook"]["actions"]["edit"]["available"])
                self.assertIn(
                    "activate_configuration",
                    detail["webhook"]["actions"]["edit"]["reason"],
                )

                active = harness.configuration.active()
                status, denied = _request(
                    harness.api,
                    f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                    method="POST",
                    token=MANAGER_TOKEN,
                    body={
                        "expectedRevisionId": active.revision_id,
                        "expectedVersion": active.version,
                    },
                )
                self.assertEqual(status, 403)
                self.assertEqual(len(harness.transport.requests), 0)
            finally:
                harness.close()

    def test_definition_list_continues_by_one_stable_cursor(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                document = json.loads(json.dumps(harness.configuration.active().document))
                document["webhooks"] = [
                    _webhook_document(id=f"webhook-{index:03d}") for index in range(105)
                ]
                draft = harness.configuration.import_draft(document, actor="test")
                validated = harness.configuration.validate(draft.revision_id, actor="test")
                harness.configuration.activate(
                    validated.revision_id,
                    expected_version=validated.version,
                    actor="test",
                )

                status, first = _request(harness.api, OPERATIONS_ROUTE)
                self.assertEqual(status, 200, first)
                self.assertEqual(first["total"], 105)
                self.assertEqual(len(first["items"]), 100)
                self.assertTrue(first["truncated"])
                self.assertTrue(first["hasMore"])
                self.assertEqual(first["returned"], 100)
                self.assertEqual(first["nextAfter"], "webhook-099")
                first_ids = [item["id"] for item in first["items"]]
                self.assertEqual(first_ids[0], "webhook-000")
                self.assertEqual(len(set(first_ids)), 100)
                _assert_operator_document_clean(first)

                status, second = _request(
                    harness.api,
                    OPERATIONS_ROUTE,
                    query=f"after={first['nextAfter']}",
                )
                self.assertEqual(status, 200, second)
                self.assertEqual(second["total"], 105)
                self.assertEqual(
                    [item["id"] for item in second["items"]],
                    [f"webhook-{index:03d}" for index in range(100, 105)],
                )
                self.assertFalse(second["truncated"])
                self.assertFalse(second["hasMore"])
                self.assertIsNone(second["nextAfter"])
                self.assertEqual(second["returned"], 5)
                self.assertTrue(set(first_ids).isdisjoint(item["id"] for item in second["items"]))

                status, viewer = _request(
                    harness.api,
                    OPERATIONS_ROUTE,
                    token=VIEWER_TOKEN,
                    query="limit=10&after=webhook-099",
                )
                self.assertEqual(status, 200, viewer)
                self.assertEqual(len(viewer["items"]), 5)
                self.assertFalse(viewer["actions"]["create"]["available"])

                status, invalid = _request(
                    harness.api,
                    OPERATIONS_ROUTE,
                    query="after=not-in-this-active",
                )
                self.assertEqual(status, 400, invalid)
                status, oversized = _request(
                    harness.api,
                    OPERATIONS_ROUTE,
                    query="limit=101",
                )
                self.assertEqual(status, 400, oversized)
            finally:
                harness.close()

    def test_created_definition_is_listed_as_published_active(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                revision_id, _version = harness.publish_webhook(
                    _webhook_document(id="copied-webhook", enabled=False)
                )
                status, page = _request(harness.api, OPERATIONS_ROUTE)
                self.assertEqual(status, 200)
                self.assertEqual(page["total"], 2)
                created = next(item for item in page["items"] if item["id"] == "copied-webhook")
                self.assertNotIn("definitionState", created)
                self.assertNotIn("draftState", created)
                self.assertEqual(created["activeConfiguration"]["revisionId"], revision_id)
                # Direct publication leaves no recoverable Draft.
                self.assertNotIn("draftState", page)
                self.assertFalse(
                    any(
                        revision.status.value in {"draft", "validated"}
                        for revision in harness.configuration_repository.list_revisions()
                    )
                )
                _assert_operator_document_clean(page)
            finally:
                harness.close()


class RetiredWebhookEntryTests(unittest.TestCase):
    def test_retired_draft_entries_are_unknown(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                active = harness.configuration.active()
                version = active.revision_sequence or active.version
                for path, body in (
                    (f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/draft", {}),
                    (
                        f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/activate-draft",
                        {
                            "expectedRevisionId": active.revision_id,
                            "expectedVersion": version,
                        },
                    ),
                    (
                        f"/api/configuration/revisions/{active.revision_id}/successor",
                        {},
                    ),
                    (
                        f"/api/configuration/revisions/{active.revision_id}/validate",
                        {},
                    ),
                ):
                    status, error = _request(harness.api, path, method="POST", body=body)
                    self.assertEqual(status, 404, (path, error))
                    self.assertEqual(error["error"]["code"], "not_found")
                self.assertEqual(harness.configuration.active().revision_id, active.revision_id)
            finally:
                harness.close()


class WebhookMutationJourneyTests(unittest.TestCase):
    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_create_edit_enable_disable_and_copy_publish_directly(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                active = harness.configuration.active()
                revision_id = active.revision_id
                version = active.version
                route = f"/api/configuration/revisions/{revision_id}/objects/webhooks"

                # The exact-bound edit publishes immediately and migrates a
                # legacy nested spelling to the canonical root section.
                edited_form = _webhook_document(maxAttempts=7)
                status, edited = _request(
                    harness.api,
                    f"{route}/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": edited_form,
                        "expectedVersion": version,
                    },
                )
                self.assertEqual(status, 200, edited)
                self.assertEqual(edited["webhook"]["maxAttempts"], 7)
                current = harness.configuration.active()
                self.assertNotEqual(current.revision_id, revision_id)
                self.assertEqual(
                    harness.configuration.require(revision_id).status.value, "superseded"
                )
                revision_id = current.revision_id
                version = current.version
                route = f"/api/configuration/revisions/{revision_id}/objects/webhooks"

                # A stale expectedVersion is rejected atomically.
                stale_form = _webhook_document(enabled=False)
                status, _stale = _request(
                    harness.api,
                    f"{route}/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": stale_form,
                        "expectedVersion": version - 1,
                    },
                )
                self.assertEqual(status, 409)
                self.assertEqual(harness.configuration.active().revision_id, revision_id)

                created_form = _webhook_document(id="created-webhook")
                status, created = _request(
                    harness.api,
                    route,
                    method="POST",
                    body={
                        "object": created_form,
                        "expectedVersion": version,
                    },
                )
                self.assertEqual(status, 200, created)
                self.assertEqual(created["webhook"]["id"], "created-webhook")
                current = harness.configuration.active()
                revision_id = current.revision_id
                version = current.version
                route = f"/api/configuration/revisions/{revision_id}/objects/webhooks"

                duplicate_submission = "duplicate-webhook-creation"
                status, collision = _request(
                    harness.api,
                    route,
                    method="POST",
                    body={
                        "object": {
                            **created_form,
                            "url": "https://example.invalid/hooks/different-receiver",
                        },
                        "expectedVersion": version,
                        "submissionId": duplicate_submission,
                    },
                )
                self.assertEqual(status, 409, collision)
                self.assertEqual(collision["error"]["code"], "webhook_id_already_exists")
                details = collision["error"]["details"]
                self.assertEqual(details["field"], "id")
                self.assertEqual(details["durableState"], "active_preserved")
                self.assertEqual(details["nextAction"], "请更换标识符，再保存。")
                self.assertEqual(harness.configuration.active(), current)
                status, receipt = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query=f"submissionId={duplicate_submission}",
                )
                self.assertEqual(status, 200, receipt)
                self.assertEqual(receipt["state"], "NOT_COMMITTED")

                for action, expected_flag in (("enable", True), ("disable", False)):
                    current = harness.configuration.active()
                    revision_id = current.revision_id
                    version = current.version
                    status, toggled = _request(
                        harness.api,
                        f"/api/configuration/revisions/{revision_id}/objects/webhooks/"
                        f"{WEBHOOK_ID}/{action}",
                        method="POST",
                        body={"expectedVersion": version},
                    )
                    self.assertEqual(status, 200, toggled)
                    self.assertEqual(toggled["object"]["enabled"], expected_flag)

                current = harness.configuration.active()
                revision_id = current.revision_id
                version = current.version
                status, copied = _request(
                    harness.api,
                    f"/api/configuration/revisions/{revision_id}/objects/webhooks/"
                    f"{WEBHOOK_ID}/copy",
                    method="POST",
                    body={"expectedVersion": version},
                )
                self.assertEqual(status, 200, copied)
                self.assertNotEqual(copied["object"]["id"], WEBHOOK_ID)
                self.assertFalse(copied["object"]["enabled"])
                self.assertFalse(
                    any(
                        revision.status.value in {"draft", "validated"}
                        for revision in harness.configuration_repository.list_revisions()
                    )
                )
            finally:
                harness.close()

    def test_webhook_lifecycle_does_not_read_deployment_credentials(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ):
            harness = NotificationHarness(directory)
            new_env = "MEDIAFLOW_NEW_WEBHOOK_SECRET"
            os.environ.pop(new_env, None)
            new_id = "new-webhook"

            def command(method, suffix="", **body):
                active = harness.configuration.active()
                with patch.object(os.environ, "get", wraps=os.environ.get) as lookup:
                    result = _request(
                        harness.api,
                        f"/api/configuration/revisions/{active.revision_id}/objects/webhooks{suffix}",
                        method=method,
                        body={"expectedVersion": active.version, **body},
                    )
                self.assertFalse(
                    {call.args[0] for call in lookup.call_args_list} & {SECRET_ENV, new_env}
                )
                return result

            try:
                harness.publish_webhook()
                os.environ.pop(SECRET_ENV, None)
                new_hook = _webhook_document(id=new_id, secretEnv=new_env)
                status, added = command("POST", object=new_hook)
                self.assertEqual(status, 200, added)
                status, old = _request(harness.api, f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}")
                self.assertEqual(status, 200, old)
                self.assertTrue(old["webhook"]["enabled"])
                self.assertEqual(old["webhook"]["secretEnv"], SECRET_ENV)

                os.environ[new_env] = ""
                status, edited = command(
                    "PUT", f"/{WEBHOOK_ID}", object=_webhook_document(secretEnv=new_env)
                )
                self.assertEqual(status, 200, edited)
                status, copied = command("POST", f"/{new_id}/copy")
                self.assertEqual(status, 200, copied)
                copy_id = copied["object"]["id"]
                self.assertFalse(copied["object"]["enabled"])
                status, enabled = command("POST", f"/{copy_id}/enable")
                self.assertEqual(status, 200, enabled)
                self.assertTrue(enabled["object"]["enabled"])
                status, readback = _request(harness.api, f"{OPERATIONS_ROUTE}/{copy_id}")
                self.assertEqual(status, 200, readback)
                self.assertTrue(readback["webhook"]["enabled"])
                self.assertEqual(readback["webhook"]["secretEnv"], new_env)
                self.assertEqual(readback["webhook"]["secretReadiness"][0]["state"], "UNSET")
                self.assertEqual(harness.configuration.active().revision_id, enabled["revisionId"])
                status, disabled = command("POST", f"/{copy_id}/disable")
                self.assertEqual(status, 200, disabled)
                self.assertFalse(disabled["object"]["enabled"])
                status, removed = command("DELETE", f"/{new_id}")
                self.assertEqual(status, 200, removed)
                status, _not_found = _request(harness.api, f"{OPERATIONS_ROUTE}/{new_id}")
                self.assertEqual(status, 404)
                self.assertEqual(harness.transport.requests, [])
                self.assertEqual(harness.repository.list_deliveries(), ())
                self.assertEqual(harness.repository.list_tasks(), ())
                self.assertNotIn(
                    SECRET_VALUE, json.dumps([added, edited, copied, enabled, disabled, removed])
                )
                audits = harness.configuration_repository.list_recent_command_audits(
                    ("activate",), limit=50
                )
                self.assertNotIn(SECRET_VALUE, repr(audits))
            finally:
                harness.close()

    def test_canonical_validator_rejects_hostile_documents(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                active = harness.configuration.active()
                revision_id = active.revision_id
                route = f"/api/configuration/revisions/{revision_id}/objects/webhooks"
                structural = [
                    _webhook_document(unknownField=1),
                    _webhook_document(secret="value"),
                    _webhook_document(events=[]),
                    _webhook_document(events=["task.completed", "task.completed"]),
                    _webhook_document(maxAttempts=0),
                ]
                for value in structural:
                    status, error = _request(
                        harness.api,
                        route,
                        method="POST",
                        body={
                            "object": value,
                            "expectedVersion": active.version,
                        },
                    )
                    self.assertEqual(status, 400, (value, error))
                probe_count = len(harness.transport.requests)
                for value in (
                    _webhook_document(url="http://example.invalid/x"),
                    _webhook_document(url="https://user:pw@example.invalid/x"),
                    _webhook_document(url="https://example.invalid/x?token=abc"),
                ):
                    with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
                        status, tested = _request(
                            harness.api,
                            f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                            method="POST",
                            body={
                                "webhook": value,
                                "expectedRevisionId": active.revision_id,
                                "expectedVersion": active.version,
                            },
                        )
                    self.assertEqual(status, 200, tested)
                    self.assertEqual(tested["category"], "invalid_definition")
                    self.assertIsNone(tested["testEvidenceId"])
                    status, _rejected = _request(
                        harness.api,
                        route,
                        method="POST",
                        body={
                            "object": value,
                            "expectedVersion": active.version,
                        },
                    )
                    self.assertEqual(status, 400)
                self.assertEqual(len(harness.transport.requests), probe_count)
                self.assertEqual(harness.configuration.active().revision_id, revision_id)
                self.assertFalse(
                    any(
                        revision.status.value in {"draft", "validated"}
                        for revision in harness.configuration_repository.list_revisions()
                    )
                )
            finally:
                harness.close()


class WebhookTestJourneyTests(unittest.TestCase):
    def test_exact_revision_test_sends_one_signed_request_and_no_delivery(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                revision_id, version = harness.publish_webhook()
                status, retired = _request(harness.api, f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/draft")
                self.assertEqual(status, 404)
                self.assertEqual(retired["error"]["code"], "not_found")

                with patch.dict(os.environ, {}, clear=False):
                    os.environ.pop(SECRET_ENV, None)
                    status, result = _request(
                        harness.api,
                        f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                        method="POST",
                        body={
                            "expectedRevisionId": revision_id,
                            "expectedVersion": version,
                        },
                    )
                self.assertEqual(status, 200)
                _assert_operator_document_clean(result)
                self.assertEqual(result["category"], "missing_secret")
                self.assertEqual(result["outcome"], "failure")
                self.assertNotIn("digest", result["revision"])
                self.assertEqual(len(harness.transport.requests), 0)

                with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
                    status, result = _request(
                        harness.api,
                        f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                        method="POST",
                        body={
                            "expectedRevisionId": revision_id,
                            "expectedVersion": version,
                        },
                    )
                self.assertEqual(status, 200)
                _assert_operator_document_clean(result)
                self.assertEqual(result["outcome"], "success")
                self.assertEqual(result["category"], "http_204")
                self.assertEqual(result["responseStatus"], 204)
                self.assertTrue(result["retrySafe"])
                self.assertEqual(
                    result["durableState"], "no_delivery_created_no_configuration_change"
                )
                # Exactly one signed request reached the fake transport.
                self.assertEqual(len(harness.transport.requests), 1)
                request = harness.transport.requests[0]
                self.assertEqual(request.url, "https://example.invalid/hooks/mediaflow")
                self.assertIn("X-MediaFlow-Signature", request.headers)
                self.assertIn("sha256=", request.headers["X-MediaFlow-Signature"])
                self.assertNotIn(SECRET_VALUE, request.headers["X-MediaFlow-Signature"])
                # No delivery exists, no configuration was published and no
                # activation happened.
                status, deliveries = _request(harness.api, "/api/notifications")
                self.assertEqual(status, 200)
                self.assertEqual(deliveries["items"], [])
                self.assertEqual(
                    harness.configuration.active().revision_id,
                    revision_id,
                )
                self.assertEqual(result["revision"]["status"], "active")
            finally:
                harness.close()

    def test_current_form_test_probes_the_unsaved_values_once(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                active = harness.configuration.active()
                form = _webhook_document(
                    url="https://example.invalid/hooks/unsaved",
                    maxAttempts=8,
                )
                with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
                    status, result = _request(
                        harness.api,
                        f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                        method="POST",
                        body={
                            "webhook": form,
                            "expectedRevisionId": active.revision_id,
                            "expectedVersion": active.version,
                        },
                    )
                self.assertEqual(status, 200, result)
                self.assertEqual(result["outcome"], "success")
                self.assertTrue(result["testEvidenceId"])
                self.assertEqual(result["revision"]["revisionId"], active.revision_id)
                self.assertEqual(len(harness.transport.requests), 1)
                self.assertEqual(
                    harness.transport.requests[0].url,
                    "https://example.invalid/hooks/unsaved",
                )
                # The explicit probe changed neither the Active nor media work.
                self.assertEqual(harness.configuration.active().revision_id, active.revision_id)
                status, deliveries = _request(harness.api, "/api/notifications")
                self.assertEqual(status, 200)
                self.assertEqual(deliveries["items"], [])
            finally:
                harness.close()

    def test_stale_revision_is_rejected_before_any_request(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                revision_id, version = harness.publish_webhook()
                with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
                    status, error = _request(
                        harness.api,
                        f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                        method="POST",
                        body={
                            "expectedRevisionId": revision_id,
                            "expectedVersion": version + 3,
                        },
                    )
                self.assertEqual(status, 409)
                self.assertEqual(
                    error["error"]["details"]["durableState"],
                    "no test request was sent",
                )
                self.assertNotIn("digest", json.dumps(error))
                self.assertEqual(len(harness.transport.requests), 0)

                status, missing = _request(
                    harness.api,
                    f"{OPERATIONS_ROUTE}/absent-webhook/test",
                    method="POST",
                    body={
                        "expectedRevisionId": revision_id,
                        "expectedVersion": version,
                    },
                )
                self.assertEqual(status, 404)
                self.assertEqual(len(harness.transport.requests), 0)
            finally:
                harness.close()

    def test_superseded_revision_is_rejected_before_any_request(self) -> None:
        """A valid historical revision never tests, even at its exact version."""

        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                first_revision, first_version = harness.publish_webhook()
                second_revision, _second_version = harness.publish_webhook()
                self.assertNotEqual(first_revision, second_revision)
                self.assertEqual(harness.configuration.active().revision_id, second_revision)

                with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
                    status, error = _request(
                        harness.api,
                        f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                        method="POST",
                        body={
                            "expectedRevisionId": first_revision,
                            "expectedVersion": first_version,
                        },
                    )
                self.assertEqual(status, 409)
                self.assertEqual(
                    error["error"]["details"]["durableState"],
                    "no test request was sent",
                )
                self.assertNotIn("digest", json.dumps(error))
                self.assertEqual(len(harness.transport.requests), 0)

                active = harness.configuration.active()
                with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
                    status, result = _request(
                        harness.api,
                        f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                        method="POST",
                        body={
                            "expectedRevisionId": active.revision_id,
                            "expectedVersion": active.version,
                        },
                    )
                self.assertEqual(status, 200)
                _assert_operator_document_clean(result)
                self.assertEqual(result["revision"]["revisionId"], active.revision_id)
                self.assertEqual(len(harness.transport.requests), 1)
            finally:
                harness.close()

    def test_transport_and_server_failures_return_bounded_categories(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            for index, (transport, expected_category, expected_outcome) in enumerate(
                (
                    (FakeTransport(TimeoutError()), "timeout", "failure"),
                    (FakeTransport(OSError("boom")), "transport", "failure"),
                    (FakeTransport(500), "http_500", "failure"),
                    (FakeTransport(429), "http_429", "failure"),
                    (FakeTransport(400), "http_400", "failure"),
                )
            ):
                with self.subTest(category=expected_category):
                    with tempfile.TemporaryDirectory() as directory:
                        harness = NotificationHarness(directory, transport=transport)
                        try:
                            revision_id, version = harness.publish_webhook()
                            with patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE}):
                                status, result = _request(
                                    harness.api,
                                    f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/test",
                                    method="POST",
                                    body={
                                        "expectedRevisionId": revision_id,
                                        "expectedVersion": version,
                                    },
                                )
                            self.assertEqual(status, 200)
                            self.assertEqual(result["category"], expected_category)
                            self.assertEqual(result["outcome"], expected_outcome)
                            _assert_operator_document_clean(result)
                            self.assertEqual(len(transport.requests), 1)
                            if expected_category == "http_400":
                                self.assertFalse(result["retrySafe"])
                        finally:
                            harness.close()


class WebhookDirectPublicationTests(unittest.TestCase):
    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_direct_edit_publishes_only_the_reviewed_webhook(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook(_webhook_document(id="sibling-webhook", enabled=False))
                before = harness.configuration.active()
                status, published = _request(
                    harness.api,
                    f"/api/configuration/revisions/{before.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": _webhook_document(maxAttempts=9),
                        "expectedVersion": before.version,
                    },
                )
                self.assertEqual(status, 200, published)
                self.assertEqual(published["webhook"]["maxAttempts"], 9)
                self.assertEqual(harness.transport.requests, [])
                active = harness.configuration.active()
                self.assertNotEqual(active.revision_id, before.revision_id)
                self.assertEqual(
                    harness.configuration.require(before.revision_id).status.value,
                    "superseded",
                )
                self.assertEqual(
                    active.document,
                    {
                        **before.document,
                        "webhooks": [
                            published["webhook"] if item["id"] == WEBHOOK_ID else item
                            for item in before.document["webhooks"]
                        ],
                    },
                )
                self.assertEqual(harness.repository.list_deliveries(), ())
                self.assertEqual(harness.repository.list_tasks(), ())
                self.assertFalse(
                    any(
                        revision.status.value in {"draft", "validated"}
                        for revision in harness.configuration_repository.list_revisions()
                    )
                )
            finally:
                harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE, "MEDIAFLOW_NEXT_SIGNING_KEY": SECRET_VALUE})
    def test_save_after_explicit_test_with_changed_address_and_secret_reference(self) -> None:
        for diagnostic, outcome in ((204, "success"), (TimeoutError(), "failure")):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as directory:
                transport = FakeTransport(diagnostic)
                harness = NotificationHarness(directory, transport=transport)
                try:
                    before = harness.configuration.active()
                    create = outcome == "failure"
                    form = _webhook_document(
                        id="saved-webhook" if create else WEBHOOK_ID,
                        url="https://example.invalid/hooks/tested",
                    )
                    status, tested = _request(
                        harness.api,
                        f"{OPERATIONS_ROUTE}/{form['id']}/test",
                        method="POST",
                        body={
                            "webhook": form,
                            "expectedRevisionId": before.revision_id,
                            "expectedVersion": before.version,
                        },
                    )
                    self.assertEqual(status, 200, tested)
                    self.assertEqual(tested["outcome"], outcome)
                    self.assertEqual(harness.configuration.active(), before)
                    self.assertEqual(len(transport.requests), 1)
                    self.assertEqual(transport.requests[0].url, form["url"])
                    self.assertIn("X-MediaFlow-Signature", transport.requests[0].headers)
                    if outcome == "failure":
                        self.assertEqual(tested["category"], "timeout")

                    form["url"] = "https://example.invalid/hooks/saved"
                    form["secretEnv"] = "MEDIAFLOW_NEXT_SIGNING_KEY"
                    route = f"/api/configuration/revisions/{before.revision_id}/objects/webhooks"
                    with patch.object(
                        LocalStorage, "__init__", side_effect=AssertionError
                    ) as storage:
                        status, published = _request(
                            harness.api,
                            route if create else f"{route}/{WEBHOOK_ID}",
                            method="POST" if create else "PUT",
                            body={
                                "object": form,
                                "expectedVersion": before.version,
                                **(
                                    {"testEvidenceId": tested["testEvidenceId"]}
                                    if not create
                                    else {}
                                ),
                            },
                        )
                    storage.assert_not_called()
                    self.assertEqual(status, 200, published)
                    status, detail = _request(harness.api, f"{OPERATIONS_ROUTE}/{form['id']}")
                    self.assertEqual(status, 200, detail)
                    self.assertEqual(
                        detail["activeConfiguration"]["revisionId"], published["revisionId"]
                    )
                    self.assertEqual(detail["webhook"]["url"], form["url"])
                    self.assertEqual(detail["webhook"]["secretEnv"], form["secretEnv"])
                    self.assertEqual(len(transport.requests), 1)
                    self.assertEqual(harness.repository.list_deliveries(), ())
                    self.assertEqual(harness.repository.list_tasks(), ())
                finally:
                    harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_publish_failure_rolls_back_active_and_audit(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                before = harness.configuration.active()
                repo = harness.configuration_repository
                prior = repo.list_revisions()
                route = f"/api/configuration/revisions/{before.revision_id}/objects/webhooks"
                # Fail the activation audit inside the publication transaction;
                # the separate refusal audit can still be written after rollback.
                with closing(sqlite3.connect(repo.database_path)) as connection:
                    connection.execute(
                        """CREATE TRIGGER fail_webhook_activation
                        BEFORE INSERT ON configuration_change_audits
                        WHEN NEW.action = 'activate'
                        BEGIN SELECT RAISE(ABORT, 'test publication rollback'); END"""
                    )
                    connection.commit()
                status, failure = _request(
                    harness.api,
                    f"{route}/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": _webhook_document(maxAttempts=8),
                        "expectedVersion": before.version,
                        "submissionId": "webhook-rollback",
                    },
                )
                self.assertEqual(status, 503, failure)
                self.assertEqual(failure["error"]["code"], "webhook_persistence_failed")
                self.assertEqual(failure["error"]["details"]["durableState"], "active_preserved")
                status, receipt = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query="submissionId=webhook-rollback",
                )
                self.assertEqual(status, 200, receipt)
                self.assertEqual(receipt["state"], "NOT_COMMITTED")
                self.assertEqual(receipt["webhookReceipt"]["code"], "webhook_persistence_failed")
                self.assertEqual(harness.configuration.active(), before)
                self.assertEqual(repo.list_revisions(), prior)
                self.assertEqual(harness.transport.requests, [])
            finally:
                harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_stale_identity_and_version_are_rejected_without_publication(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                first = harness.configuration.active()
                status, published = _request(
                    harness.api,
                    f"/api/configuration/revisions/{first.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": _webhook_document(maxAttempts=4),
                        "expectedVersion": first.version,
                    },
                )
                self.assertEqual(status, 200, published)
                second = harness.configuration.active()
                # Even the latest version paired with the previous URL identity is stale.
                status, stale = _request(
                    harness.api,
                    f"/api/configuration/revisions/{first.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": _webhook_document(maxAttempts=6),
                        "expectedVersion": second.version,
                    },
                )
                self.assertEqual(status, 409, stale)
                self.assertEqual(harness.configuration.active().revision_id, second.revision_id)
                # The current identity with a stale version is also refused.
                status, stale_version = _request(
                    harness.api,
                    f"/api/configuration/revisions/{second.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": _webhook_document(maxAttempts=6),
                        "expectedVersion": first.version,
                    },
                )
                self.assertEqual(status, 409, stale_version)
                self.assertEqual(harness.configuration.active().revision_id, second.revision_id)
            finally:
                harness.close()

    def test_direct_publication_requires_manage_and_activate_permission(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                before = harness.configuration.active()
                for token in (MANAGER_TOKEN, ACTIVATOR_TOKEN, VIEWER_TOKEN):
                    status, denied = _request(
                        harness.api,
                        f"/api/configuration/revisions/{before.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                        method="PUT",
                        body={
                            "object": _webhook_document(maxAttempts=9),
                            "expectedVersion": before.version,
                        },
                        token=token,
                    )
                    self.assertEqual(status, 403, token)
                self.assertEqual(harness.configuration.active().revision_id, before.revision_id)
            finally:
                harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_submission_identity_reconciles_publish_and_not_committed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                before = harness.configuration.active()
                form = _webhook_document(maxAttempts=6)
                status, published = _request(
                    harness.api,
                    f"/api/configuration/revisions/{before.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": form,
                        "expectedVersion": before.version,
                        "submissionId": "webhook-committed-submission",
                    },
                )
                self.assertEqual(status, 200, published)
                committed = harness.configuration.active()
                status, reconciled = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query="submissionId=webhook-committed-submission",
                )
                self.assertEqual(status, 200, reconciled)
                self.assertEqual(reconciled["state"], "COMMITTED")
                self.assertTrue(reconciled["committed"])
                self.assertEqual(reconciled["committedRevisionId"], committed.revision_id)
                self.assertEqual(reconciled["sideEffects"], "none")

                # A later publication makes this exact request SUPERSEDED,
                # while the same request still never publishes again.
                status, later = _request(
                    harness.api,
                    f"/api/configuration/revisions/{committed.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": _webhook_document(maxAttempts=8),
                        "expectedVersion": committed.version,
                    },
                )
                self.assertEqual(status, 200, later)
                status, superseded = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query="submissionId=webhook-committed-submission",
                )
                self.assertEqual(status, 200, superseded)
                self.assertEqual(superseded["state"], "SUPERSEDED")
                self.assertEqual(harness.configuration.active().revision_id, later["revisionId"])

                # Matching the current values does not confirm a refused request.
                status, refused = _request(
                    harness.api,
                    f"/api/configuration/revisions/{later['revisionId']}/objects/webhooks/{WEBHOOK_ID}",
                    method="PUT",
                    body={
                        "object": _webhook_document(maxAttempts=8),
                        "expectedVersion": committed.version,
                        "submissionId": "webhook-not-committed-submission",
                    },
                )
                self.assertEqual(status, 409, refused)
                status, not_committed = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query="submissionId=webhook-not-committed-submission",
                )
                self.assertEqual(status, 200, not_committed)
                self.assertEqual(not_committed["state"], "NOT_COMMITTED")
                self.assertFalse(not_committed["committed"])
                self.assertEqual(harness.configuration.active().revision_id, later["revisionId"])
            finally:
                harness.close()

    def test_whole_candidate_validation_refusal_carries_one_bounded_reason(self) -> None:
        from types import SimpleNamespace

        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                before = harness.configuration.active()
                submission_id = "webhook-candidate-rejected-submission"
                invalid = SimpleNamespace(
                    status=ManagedConfigurationStatus.DRAFT,
                    validation_errors=["reference.candidate.invalid"],
                )
                with patch.object(ManagedConfigurationService, "validate", return_value=invalid):
                    status, refused = _request(
                        harness.api,
                        f"/api/configuration/revisions/{before.revision_id}/objects/webhooks/{WEBHOOK_ID}",
                        method="PUT",
                        body={
                            "object": _webhook_document(maxAttempts=6),
                            "expectedVersion": before.version,
                            "submissionId": submission_id,
                        },
                    )
                self.assertEqual(status, 400, refused)
                self.assertEqual(refused["error"]["code"], "invalid_request")
                self.assertEqual(
                    refused["error"]["details"],
                    {
                        "objectKind": "Webhook",
                        "reason": "candidate_validation_failed",
                    },
                )
                # The raw validator detail and every submitted value stay out of
                # the browser answer.
                self.assertNotIn("reference.candidate.invalid", json.dumps(refused))
                # The same request's durable receipt carries the same bounded
                # classification, so a lost reply is reconciled, not replayed.
                status, receipt = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query=f"submissionId={submission_id}",
                )
                self.assertEqual(status, 200, receipt)
                self.assertEqual(receipt["state"], "NOT_COMMITTED")
                self.assertEqual(
                    receipt["webhookReceipt"]["reason"],
                    "candidate_validation_failed",
                )
                self.assertEqual(receipt["webhookReceipt"]["code"], "invalid_request")
                self.assertEqual(harness.configuration.active().revision_id, before.revision_id)
            finally:
                harness.close()


class WebhookCopyFormTests(unittest.TestCase):
    """The editable copy card publishes exactly the reviewed copy."""

    def _copy(self, harness, **body):
        active = harness.configuration.active()
        return _request(
            harness.api,
            f"/api/configuration/revisions/{active.revision_id}/objects/webhooks/{WEBHOOK_ID}/copy",
            method="POST",
            body={"expectedVersion": active.version, **body},
        )

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_edited_copy_publishes_only_the_new_disabled_definition(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook(_webhook_document(id="sibling-webhook", enabled=False))
                before = harness.configuration.active()
                form = _webhook_document(
                    id="reviewed-copy",
                    url="https://example.invalid/hooks/reviewed-copy",
                    events=["task.failed", "schedule.emitted"],
                    maxAttempts=3,
                )
                status, copied = self._copy(
                    harness,
                    newId="reviewed-copy",
                    object=form,
                    submissionId="webhook-copy-submission",
                )
                self.assertEqual(status, 200, copied)
                self.assertEqual(copied["object"]["id"], "reviewed-copy")
                self.assertFalse(copied["object"]["enabled"])
                self.assertEqual(
                    copied["object"]["url"], "https://example.invalid/hooks/reviewed-copy"
                )
                self.assertEqual(copied["object"]["events"], ["task.failed", "schedule.emitted"])
                self.assertEqual(copied["publishedFromRevisionId"], before.revision_id)
                active = harness.configuration.active()
                self.assertEqual(
                    [item["id"] for item in active.document["webhooks"]],
                    [WEBHOOK_ID, "sibling-webhook", "reviewed-copy"],
                )
                # Every other definition is byte-identical to the read baseline.
                self.assertEqual(
                    [item for item in active.document["webhooks"] if item["id"] != "reviewed-copy"],
                    before.document["webhooks"],
                )
                # No delivery, Task, Storage or test request was involved.
                self.assertEqual(harness.transport.requests, [])
                self.assertEqual(harness.repository.list_deliveries(), ())
                self.assertEqual(harness.repository.list_tasks(), ())
                status, reconciled = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query="submissionId=webhook-copy-submission",
                )
                self.assertEqual(status, 200, reconciled)
                self.assertEqual(reconciled["state"], "COMMITTED")
                self.assertEqual(reconciled["committedRevisionId"], active.revision_id)
            finally:
                harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_copy_identity_and_stale_existing_source_have_bounded_refusals(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                before = harness.configuration.active()
                status, copied = self._copy(harness, newId="taken-copy")
                self.assertEqual(status, 200, copied)
                current = harness.configuration.active()
                form = _webhook_document(id="taken-copy")
                status, duplicate = self._copy(harness, newId="taken-copy", object=form)
                self.assertEqual(status, 409, duplicate)
                self.assertEqual(duplicate["error"]["code"], "webhook_id_already_exists")
                self.assertEqual(duplicate["error"]["details"]["durableState"], "active_preserved")
                self.assertEqual(harness.configuration.active(), current)

                active = harness.configuration.active()
                # A stale baseline is still a conflict and publishes nothing:
                # the form names a revision that is no longer the exact Active.
                status, stale = _request(
                    harness.api,
                    f"/api/configuration/revisions/{before.revision_id}/objects/"
                    f"webhooks/{WEBHOOK_ID}/copy",
                    method="POST",
                    body={
                        "expectedVersion": before.version,
                        "newId": "stale-copy",
                        "object": {**form, "id": "stale-copy"},
                    },
                )
                self.assertEqual(status, 409, stale)
                self.assertEqual(stale["error"]["code"], "configuration_version_conflict")
                self.assertEqual(harness.configuration.active(), active)
                self.assertEqual(harness.transport.requests, [])
            finally:
                harness.close()

    def test_copy_form_still_requires_management_permissions(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook()
                active = harness.configuration.active()
                for token in (VIEWER_TOKEN, MANAGER_TOKEN, ACTIVATOR_TOKEN):
                    status, denied = _request(
                        harness.api,
                        f"/api/configuration/revisions/{active.revision_id}/objects/"
                        f"webhooks/{WEBHOOK_ID}/copy",
                        method="POST",
                        token=token,
                        body={
                            "expectedVersion": active.version,
                            "newId": "denied-copy",
                            "object": _webhook_document(id="denied-copy"),
                        },
                    )
                    self.assertEqual(status, 403, token)
                self.assertEqual(harness.configuration.active(), active)
            finally:
                harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_compatible_copy_request_without_a_form_is_unchanged(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook()
                # The historical body keeps working and still stores a disabled
                # server-assembled copy.
                status, legacy = self._copy(harness)
                self.assertEqual(status, 200, legacy)
                self.assertEqual(legacy["object"]["id"], f"{WEBHOOK_ID}-copy")
                self.assertFalse(legacy["object"]["enabled"])
                self.assertEqual(legacy["object"]["url"], "https://example.invalid/hooks/mediaflow")
            finally:
                harness.close()

    def test_both_copy_shapes_prepare_the_runtime_before_publication(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                before = harness.configuration.active()
                build_binding = harness.api._build_runtime_binding

                def reject_successor(**binding):
                    if binding["snapshot_id"] != before.revision_id:
                        raise RuntimeError("test candidate runtime failure")
                    return build_binding(**binding)

                for form in ({}, {"object": _webhook_document(id="reviewed-copy")}):
                    with self.subTest(editable=bool(form)):
                        with patch.object(
                            harness.api, "_build_runtime_binding", side_effect=reject_successor
                        ):
                            status, result = self._copy(harness, **form)
                        self.assertEqual(status, 503, result)
                        self.assertEqual(result["error"]["code"], "webhook_runtime_failed")
                        self.assertEqual(harness.configuration.active(), before)
                self.assertEqual(harness.transport.requests, [])
            finally:
                harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_forms_refuse_a_definition_removed_from_the_exact_read_baseline(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                status, detail = _request(harness.api, f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}")
                self.assertEqual(status, 200, detail)
                baseline = detail["activeConfiguration"]
                route = (
                    f"/api/configuration/revisions/{baseline['revisionId']}/objects/webhooks/"
                    f"{WEBHOOK_ID}"
                )
                status, removed = _request(
                    harness.api,
                    route,
                    method="DELETE",
                    body={"expectedVersion": baseline["version"]},
                )
                self.assertEqual(status, 200, removed)
                winner = harness.configuration.active()
                for method, suffix, action, target in (
                    ("PUT", "", "guided_update", WEBHOOK_ID),
                    ("POST", "/copy", "copy", "removed-source-copy"),
                ):
                    with self.subTest(action=action):
                        submission = f"webhook-removed-{action}"
                        status, refused = _request(
                            harness.api,
                            route + suffix,
                            method=method,
                            body={
                                "expectedVersion": baseline["version"],
                                "object": _webhook_document(id=target, maxAttempts=8),
                                "submissionId": submission,
                            },
                        )
                        self.assertEqual(status, 409, refused)
                        self.assertEqual(refused["error"]["code"], "webhook_definition_not_found")
                        status, receipt = _request(
                            harness.api,
                            "/api/system/settings/reconcile",
                            query=f"submissionId={submission}",
                        )
                        self.assertEqual(status, 200, receipt)
                        self.assertEqual(receipt["state"], "NOT_COMMITTED")
                        self.assertEqual(
                            receipt["webhookReceipt"],
                            {
                                "action": action,
                                "objectId": target,
                                "sourceId": WEBHOOK_ID if suffix else None,
                                "baselineRevisionId": baseline["revisionId"],
                                "baselineVersion": baseline["version"],
                                "code": "webhook_definition_not_found",
                            },
                        )
                        self.assertEqual(harness.configuration.active(), winner)
                self.assertEqual(harness.transport.requests, [])
            finally:
                harness.close()

    @patch.dict(os.environ, {SECRET_ENV: SECRET_VALUE})
    def test_a_changed_active_is_still_a_conflict_not_a_removal(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook()
                before = harness.configuration.active()
                # Another publication moves the Active while the definition is
                # still present: the card must check the current configuration
                # instead of claiming the definition was removed.
                harness.publish_webhook(_webhook_document(id="sibling-webhook"))
                after = harness.configuration.active()
                # The card still submits the exact revision and version it read.
                status, refused = _request(
                    harness.api,
                    f"/api/configuration/revisions/{before.revision_id}/objects/"
                    f"webhooks/{WEBHOOK_ID}/copy",
                    method="POST",
                    body={
                        "expectedVersion": before.version,
                        "newId": "stale-form-copy",
                        "object": _webhook_document(id="stale-form-copy"),
                    },
                )
                self.assertEqual(status, 409, refused)
                self.assertEqual(refused["error"]["code"], "configuration_version_conflict")
                self.assertEqual(harness.configuration.active(), after)
                self.assertNotEqual(after.revision_id, before.revision_id)
            finally:
                harness.close()


class WebhookInLineActionTests(unittest.TestCase):
    """The inventory's in-line enable, disable and delete confirmations.

    Every command is bound to the exact published Active a row was read from,
    records its own durable receipt for the exact operator/object/action pair,
    and changes only the selected definition: no notification, no delivery and
    no media work is created, and stored delivery history is untouched.
    """

    def _toggle(self, harness, action: str, *, submission=None, version=None, token=ADMIN_TOKEN):
        active = harness.configuration.active()
        body = {"expectedVersion": active.version if version is None else version}
        if submission is not None:
            body["submissionId"] = submission
        return _request(
            harness.api,
            f"/api/configuration/revisions/{active.revision_id}/objects/webhooks/"
            f"{WEBHOOK_ID}/{action}",
            method="POST",
            body=body,
            token=token,
        )

    def _delete(
        self,
        harness,
        *,
        submission=None,
        version=None,
        webhook_id=WEBHOOK_ID,
        token=ADMIN_TOKEN,
    ):
        active = harness.configuration.active()
        body = {"expectedVersion": active.version if version is None else version}
        if submission is not None:
            body["submissionId"] = submission
        return _request(
            harness.api,
            f"/api/configuration/revisions/{active.revision_id}/objects/webhooks/{webhook_id}",
            method="DELETE",
            body=body,
            token=token,
        )

    def test_row_carries_the_delete_entry_and_confirmations_beside_its_toggle(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                status, page = _request(harness.api, OPERATIONS_ROUTE)
                self.assertEqual(status, 200, page)
                actions = page["items"][0]["actions"]
                self.assertEqual(
                    set(actions),
                    {"detail", "test", "edit", "copy", "enable", "disable", "delete"},
                )
                for name in ("enable", "disable", "delete"):
                    self.assertTrue(actions[name]["requiresConfirmation"], name)
                active_id = harness.configuration.active().revision_id
                self.assertEqual(
                    actions["delete"]["method"],
                    "DELETE",
                )
                self.assertEqual(
                    actions["delete"]["path"],
                    f"/api/configuration/revisions/{active_id}/objects/webhooks/{WEBHOOK_ID}",
                )
                self.assertEqual(actions["delete"]["sideEffects"], "none")
                _assert_operator_document_clean(page)

                status, viewer = _request(harness.api, OPERATIONS_ROUTE, token=VIEWER_TOKEN)
                self.assertEqual(status, 200)
                for name in ("enable", "disable", "delete"):
                    withheld = viewer["items"][0]["actions"][name]
                    self.assertFalse(withheld["available"], name)
                    self.assertIn("permission", withheld["reason"])
            finally:
                harness.close()

    def test_enable_disable_and_delete_change_only_the_selected_definition(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook(_webhook_document(id="sibling-webhook", enabled=False))
                sibling = next(
                    item
                    for item in harness.configuration.active().document["webhooks"]
                    if item["id"] == "sibling-webhook"
                )
                status, disabled = self._toggle(harness, "disable")
                self.assertEqual(status, 200, disabled)
                self.assertFalse(disabled["object"]["enabled"])
                document = harness.configuration.active().document
                self.assertFalse(
                    next(item for item in document["webhooks"] if item["id"] == WEBHOOK_ID)[
                        "enabled"
                    ]
                )
                self.assertEqual(
                    next(item for item in document["webhooks"] if item["id"] == "sibling-webhook"),
                    sibling,
                )

                status, enabled = self._toggle(harness, "enable")
                self.assertEqual(status, 200, enabled)
                self.assertTrue(enabled["object"]["enabled"])
                self.assertEqual(
                    next(
                        item
                        for item in harness.configuration.active().document["webhooks"]
                        if item["id"] == "sibling-webhook"
                    ),
                    sibling,
                )

                status, removed = self._delete(harness)
                self.assertEqual(status, 200, removed)
                ids = [item["id"] for item in harness.configuration.active().document["webhooks"]]
                self.assertEqual(ids, ["sibling-webhook"])
                self.assertEqual(harness.transport.requests, [])
                self.assertEqual(harness.repository.list_deliveries(), ())
                self.assertEqual(harness.repository.list_tasks(), ())
                revisions = harness.configuration_repository.list_revisions(limit=100)
                self.assertFalse(
                    any(revision.status.value in {"draft", "validated"} for revision in revisions)
                )
            finally:
                harness.close()

    def test_commands_keep_the_historical_request_shapes(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                # The historical enable/disable and DELETE bodies carry only the
                # optimistic version, and still publish exactly one revision.
                status, toggled = self._toggle(harness, "disable")
                self.assertEqual(status, 200, toggled)
                self.assertNotIn("submissionId", toggled)
                status, removed = self._delete(harness)
                self.assertEqual(status, 200, removed)
                self.assertNotIn("submissionId", removed)

                # A changed request shape is refused instead of being guessed.
                status, refused = self._toggle(harness, "enable", version=1)
                self.assertEqual(status, 409, refused)
                active = harness.configuration.active()
                status, refused = _request(
                    harness.api,
                    f"/api/configuration/revisions/{active.revision_id}/objects/"
                    f"webhooks/{WEBHOOK_ID}/enable",
                    method="POST",
                    body={"expectedVersion": active.version, "object": _webhook_document()},
                )
                self.assertEqual(status, 400, refused)
            finally:
                harness.close()

    def test_a_removal_retains_its_own_receipt_and_never_claims_another_request(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                base = harness.configuration.active()
                own = "0c9c1a3f-5b5c-4c6f-9a41-2d59d6f4f001"
                other = "0c9c1a3f-5b5c-4c6f-9a41-2d59d6f4f002"
                status, removed = self._delete(harness, submission=own)
                self.assertEqual(status, 200, removed)
                self.assertEqual(removed["submissionId"], own)

                status, receipt = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query=f"submissionId={own}",
                )
                self.assertEqual(status, 200, receipt)
                self.assertEqual(receipt["state"], "COMMITTED")
                self.assertEqual(
                    receipt["webhookReceipt"],
                    {
                        "action": "guided_delete",
                        "objectId": WEBHOOK_ID,
                        "sourceId": None,
                        "baselineRevisionId": base.revision_id,
                        "baselineVersion": base.version,
                        "code": None,
                    },
                )

                # An identity this deployment never used proves nothing.
                status, unresolved = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query=f"submissionId={other}",
                )
                self.assertEqual(status, 200, unresolved)
                self.assertEqual(unresolved["state"], "UNRESOLVED")
                self.assertNotIn("webhookReceipt", unresolved)
            finally:
                harness.close()

    def test_a_toggle_records_its_own_action_and_baseline(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                base = harness.configuration.active()
                submission = "7f5b0a2e-1c7d-4f39-8f24-a1a0a4c1b001"
                status, toggled = self._toggle(harness, "disable", submission=submission)
                self.assertEqual(status, 200, toggled)
                status, receipt = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query=f"submissionId={submission}",
                )
                self.assertEqual(status, 200, receipt)
                self.assertEqual(receipt["state"], "COMMITTED")
                self.assertEqual(
                    receipt["webhookReceipt"],
                    {
                        "action": "disable",
                        "objectId": WEBHOOK_ID,
                        "sourceId": None,
                        "baselineRevisionId": base.revision_id,
                        "baselineVersion": base.version,
                        "code": None,
                    },
                )
                # The neighbouring enable records under its own action, so one
                # action's receipt is never read as the other's.
                second = "7f5b0a2e-1c7d-4f39-8f24-a1a0a4c1b002"
                status, toggled = self._toggle(harness, "enable", submission=second)
                self.assertEqual(status, 200, toggled)
                status, receipt = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query=f"submissionId={second}",
                )
                self.assertEqual(status, 200, receipt)
                self.assertEqual(receipt["webhookReceipt"]["action"], "enable")
            finally:
                harness.close()

    def test_stale_or_missing_definitions_are_refused_without_publication(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                base = harness.configuration.active()
                stale_revision = base.revision_id
                # Another publication moves the Active away from the row's
                # baseline: the confirmation is refused, never applied.
                harness.publish_webhook(_webhook_document(id="sibling-webhook"))
                winner = harness.configuration.active()
                status, refused = _request(
                    harness.api,
                    f"/api/configuration/revisions/{stale_revision}/objects/webhooks/"
                    f"{WEBHOOK_ID}/disable",
                    method="POST",
                    body={"expectedVersion": base.version, "submissionId": "a" * 8},
                )
                self.assertEqual(status, 409, refused)
                self.assertEqual(refused["error"]["code"], "configuration_version_conflict")
                self.assertEqual(harness.configuration.active(), winner)

                # A definition the exact Active no longer holds is answered with
                # its own bounded not-found code and no winner is replaced.
                status, removed = self._delete(harness)
                self.assertEqual(status, 200, removed)
                current = harness.configuration.active()
                submission = "6d1b9d0c-8f0c-4c25-9f7f-3f0c1a0b0001"
                status, missing = _request(
                    harness.api,
                    f"/api/configuration/revisions/{current.revision_id}/objects/webhooks/"
                    f"{WEBHOOK_ID}/enable",
                    method="POST",
                    body={"expectedVersion": current.version, "submissionId": submission},
                )
                self.assertEqual(status, 404, missing)
                status, receipt = _request(
                    harness.api,
                    "/api/system/settings/reconcile",
                    query=f"submissionId={submission}",
                )
                self.assertEqual(status, 200, receipt)
                self.assertEqual(receipt["state"], "NOT_COMMITTED")
                self.assertEqual(receipt["webhookReceipt"]["code"], "webhook_definition_not_found")
                self.assertEqual(
                    receipt["webhookReceipt"]["action"],
                    "enable",
                )
                self.assertEqual(harness.configuration.active(), current)
                self.assertEqual(harness.transport.requests, [])
            finally:
                harness.close()

    def test_management_and_publication_permissions_are_required(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                for token in (VIEWER_TOKEN, MANAGER_TOKEN, ACTIVATOR_TOKEN):
                    for action in ("enable", "disable"):
                        status, denied = self._toggle(harness, action, token=token)
                        self.assertEqual(status, 403, (token, action, denied))
                    status, denied = self._delete(harness, token=token)
                    self.assertEqual(status, 403, (token, denied))
                self.assertEqual(harness.transport.requests, [])
                self.assertEqual(
                    [item["id"] for item in harness.configuration.active().document["webhooks"]],
                    [WEBHOOK_ID],
                )
            finally:
                harness.close()

    def test_a_removal_keeps_stored_delivery_history_readable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook()
                delivery = harness.publish_delivery("inline-removal-event")
                status, removed = self._delete(harness)
                self.assertEqual(status, 200, removed)
                status, page = _request(harness.api, "/api/notifications")
                self.assertEqual(status, 200, page)
                listed = next(
                    item
                    for item in page["items"]
                    if item.get("deliveryId", item.get("id")) == delivery.delivery_id
                )
                self.assertEqual(listed["webhookId"], WEBHOOK_ID)
                self.assertEqual(listed["status"], delivery.status.value)
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{delivery.delivery_id}",
                )
                self.assertEqual(status, 200, detail)
                _assert_operator_document_clean(detail)
                # The removed definition is no longer a lawful recipient, so a
                # later matching event produces no delivery for it.
                document = harness.configuration.active().document
                self.assertNotIn(
                    WEBHOOK_ID,
                    [str(item.get("id")) for item in document.get("webhooks", [])],
                )
                self.assertEqual(harness.transport.requests, [])
                self.assertEqual(harness.repository.list_tasks(), ())
            finally:
                harness.close()


class DeliveryProjectionTests(unittest.TestCase):
    def prepare_enabled_webhook(self, harness: NotificationHarness) -> None:
        harness.publish_webhook()

    def test_all_durable_statuses_and_lease_states_are_truthful(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                self.prepare_enabled_webhook(harness)
                # delivering with an active lease: claim first so the claim
                # deterministically picks this delivery.
                delivering = harness.publish_delivery("event-delivering")
                now = datetime.now(UTC)
                claimed = harness.repository.claim_next_delivery(now, now - timedelta(seconds=30))
                self.assertIsNotNone(claimed)
                self.assertEqual(claimed.delivery_id, delivering.delivery_id)
                # retry: the worker deterministically claims the oldest due
                # delivery, so each status is produced in publication order.
                retry = harness.publish_delivery("event-retry")
                retried = harness.run_worker(transport=FakeTransport(500), attempts=2)
                self.assertEqual(retried.delivery_id, retry.delivery_id)
                # delivered
                delivered = harness.publish_delivery("event-delivered")
                finished = harness.run_worker(transport=FakeTransport(204))
                self.assertEqual(finished.delivery_id, delivered.delivery_id)
                # dead-letter
                dead = harness.publish_delivery("event-dead")
                dead_lettered = harness.run_worker(transport=FakeTransport(400), attempts=1)
                self.assertEqual(dead_lettered.delivery_id, dead.delivery_id)
                # pending: published last so no worker run claims it.
                pending = harness.publish_delivery("event-pending")

                status, page = _request(
                    harness.api,
                    "/api/notifications",
                    query="limit=50",
                )
                self.assertEqual(status, 200)
                statuses = {item["deliveryId"]: item["status"] for item in page["items"]}
                self.assertEqual(statuses[pending.delivery_id], "pending")
                self.assertEqual(statuses[delivering.delivery_id], "delivering")
                self.assertEqual(statuses[retry.delivery_id], "retry")
                self.assertEqual(statuses[delivered.delivery_id], "delivered")
                self.assertEqual(statuses[dead.delivery_id], "dead-letter")
                _assert_operator_document_clean(page)

                # Status filter is bounded and truthful.
                status, filtered = _request(
                    harness.api,
                    "/api/notifications",
                    query="status=dead-letter",
                )
                self.assertEqual(status, 200)
                self.assertEqual(
                    [item["deliveryId"] for item in filtered["items"]],
                    [dead.delivery_id],
                )
                status, rejected = _request(
                    harness.api,
                    "/api/notifications",
                    query="status=not-a-status",
                )
                self.assertEqual(status, 400)

                # Detail: bounded document, correct lease and recovery evidence.
                status, dead_detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                )
                self.assertEqual(status, 200)
                _assert_operator_document_clean(dead_detail)
                self.assertEqual(dead_detail["lease"], {"state": "not_leased"})
                self.assertEqual(
                    dead_detail["recovery"]["availableActions"], ["requeue-dead-letter"]
                )
                self.assertIn("at-least-once", json.dumps(dead_detail).lower())
                self.assertTrue(dead_detail["actions"]["requeue"]["available"])
                status, viewer_detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                    token=VIEWER_TOKEN,
                )
                self.assertEqual(status, 200)
                self.assertFalse(viewer_detail["actions"]["requeue"]["available"])
                self.assertIn("permission", viewer_detail["actions"]["requeue"]["reason"])

                status, delivering_detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{delivering.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(delivering_detail["lease"]["state"], "active")
                self.assertEqual(delivering_detail["recovery"]["availableActions"], [])

                status, pending_detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{pending.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(pending_detail["lease"], {"state": "not_leased"})
                self.assertEqual(pending_detail["recovery"]["availableActions"], [])

                status, missing = _request(
                    harness.api,
                    "/api/operations/notifications/deliveries/absent-delivery",
                )
                self.assertEqual(status, 404)
            finally:
                harness.close()

    def test_expired_lease_advertises_stale_resolution(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                self.prepare_enabled_webhook(harness)
                now = datetime.now(UTC)
                delivery = harness.publish_delivery(
                    "event-stale", occurred_at=now - timedelta(hours=2)
                )
                claimed = harness.repository.claim_next_delivery(
                    now - timedelta(hours=2), now - timedelta(hours=3)
                )
                self.assertIsNotNone(claimed)
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{delivery.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(detail["lease"]["state"], "expired")
                self.assertEqual(detail["recovery"]["availableActions"], ["resolve-stale"])
                self.assertTrue(detail["actions"]["resolveStale"]["requiresConfirmation"])
            finally:
                harness.close()

    def test_delivery_paging_is_bounded(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                self.prepare_enabled_webhook(harness)
                for index in range(3):
                    harness.publish_delivery(f"event-page-{index}")
                status, first = _request(
                    harness.api,
                    "/api/notifications",
                    query="limit=2",
                )
                self.assertEqual(status, 200)
                self.assertEqual(len(first["items"]), 2)
                self.assertIsNotNone(first["next_cursor"])
                self.assertIsNone(first["previous_cursor"])
                status, second = _request(
                    harness.api,
                    "/api/notifications",
                    query=f"limit=2&cursor={first['next_cursor']}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(len(second["items"]), 1)
                self.assertIsNotNone(second["previous_cursor"])
                first_ids = {item["deliveryId"] for item in first["items"]}
                second_ids = {item["deliveryId"] for item in second["items"]}
                self.assertEqual(len(first_ids | second_ids), 3)
            finally:
                harness.close()


class DeliveryRecoveryTests(unittest.TestCase):
    def prepare_enabled_webhook(self, harness: NotificationHarness) -> None:
        harness.publish_webhook()

    def _dead_letter_and_sibling(self, harness: NotificationHarness):
        dead = harness.publish_delivery("event-recover")
        harness.run_worker(transport=FakeTransport(400), attempts=1)
        sibling = harness.publish_delivery("event-sibling")
        return dead, sibling

    def test_requeue_preserves_identity_and_is_isolated(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                self.prepare_enabled_webhook(harness)
                # The sibling is published after the requeue so the next
                # deterministic worker claim is the requeued delivery itself.
                dead = harness.publish_delivery("event-recover")
                harness.run_worker(transport=FakeTransport(400), attempts=1)
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                    token=ADMIN_TOKEN,
                )
                fence = {
                    "expectedStatus": detail["status"],
                    "expectedUpdatedAt": detail["updatedAt"],
                }
                active_before = harness.configuration.active().revision_id
                status, result = _request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=fence,
                )
                self.assertEqual(status, 200)
                _assert_operator_document_clean(result)
                self.assertEqual(result["action"], "requeue-dead-letter")
                self.assertEqual(result["deliveryId"], dead.delivery_id)
                self.assertEqual(result["previousStatus"], "dead-letter")
                self.assertEqual(result["status"], "pending")
                self.assertEqual(result["attempts"], 0)
                self.assertIn("duplicates", result["atLeastOnce"].lower())
                self.assertEqual(result["durableState"], "dead_letter_requeued_same_identity")

                # The same row identity, no sibling change, no new row, no
                # configuration change and no media effect.
                sibling = harness.publish_delivery("event-sibling")
                status, listing = _request(harness.api, "/api/notifications", query="limit=50")
                self.assertEqual(len(listing["items"]), 2)
                self.assertEqual(harness.configuration.active().revision_id, active_before)
                status, sibling_detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{sibling.delivery_id}",
                )
                self.assertEqual(sibling_detail["status"], "pending")
                self.assertEqual(sibling_detail["attempts"], 0)

                # The requeued delivery can be delivered again.
                delivered = harness.run_worker(transport=FakeTransport(204))
                self.assertEqual(delivered.status, NotificationDeliveryStatus.DELIVERED)
                self.assertEqual(delivered.delivery_id, dead.delivery_id)
            finally:
                harness.close()

    def test_repeated_and_stale_recovery_fails_closed_without_replay(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                self.prepare_enabled_webhook(harness)
                dead, _sibling = self._dead_letter_and_sibling(harness)
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                )
                fence = {
                    "expectedStatus": detail["status"],
                    "expectedUpdatedAt": detail["updatedAt"],
                }
                status, _first = _request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=fence,
                )
                self.assertEqual(status, 200)
                # A repeated submission is stale: the state already moved.
                status, second = _request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=fence,
                )
                self.assertEqual(status, 409)

                # A wrong fence never mutates.
                status, wrong = _request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body={
                        "expectedStatus": "dead-letter",
                        "expectedUpdatedAt": "2000-01-01T00:00:00+00:00",
                    },
                )
                self.assertEqual(status, 409)

                # Wrong action for the current status fails closed.
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                )
                status, wrong_action = _request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/resolve-stale",
                    method="POST",
                    body={
                        "expectedStatus": detail["status"],
                        "expectedUpdatedAt": detail["updatedAt"],
                    },
                )
                self.assertEqual(status, 409)

                # Malformed evidence fails closed.
                status, malformed = _request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body={"expectedStatus": "dead-letter"},
                )
                self.assertEqual(status, 400)

                # The delivery is still exactly once requeued: pending.
                status, final = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                )
                self.assertEqual(final["status"], "pending")
            finally:
                harness.close()

    def test_unexpired_lease_is_not_stale_recoverable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                self.prepare_enabled_webhook(harness)
                delivery = harness.publish_delivery("event-lease")
                # The claim clock is taken after publication so the delivery is
                # deterministically due.
                now = datetime.now(UTC)
                claimed = harness.repository.claim_next_delivery(now, now - timedelta(seconds=60))
                self.assertIsNotNone(claimed)
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{delivery.delivery_id}",
                )
                self.assertEqual(detail["lease"]["state"], "active")
                status, rejected = _request(
                    harness.api,
                    f"/api/notifications/{delivery.delivery_id}/resolve-stale",
                    method="POST",
                    body={
                        "expectedStatus": detail["status"],
                        "expectedUpdatedAt": detail["updatedAt"],
                    },
                )
                self.assertEqual(status, 409)
            finally:
                harness.close()

    def test_recovery_is_permission_gated(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                self.prepare_enabled_webhook(harness)
                dead, _sibling = self._dead_letter_and_sibling(harness)
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                )
                fence = {
                    "expectedStatus": detail["status"],
                    "expectedUpdatedAt": detail["updatedAt"],
                }
                status, denied = _request(
                    harness.api,
                    f"/api/notifications/{dead.delivery_id}/requeue",
                    method="POST",
                    body=fence,
                    token=VIEWER_TOKEN,
                )
                self.assertEqual(status, 403)
                status, still = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                )
                self.assertEqual(still["status"], "dead-letter")
            finally:
                harness.close()


class DeliveryEvidenceTests(unittest.TestCase):
    def test_dead_letter_failure_is_carried_by_the_existing_delivery_reads(self) -> None:
        """Slice 51 Task 51.2: the retired Dashboard aggregation is gone, so the
        dead-letter failure evidence must come from the supported notification
        list/detail reads, keeping the exact delivery identity linkable."""

        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook()
                dead = harness.publish_delivery("event-delivery-evidence")
                harness.run_worker(transport=FakeTransport(400), attempts=1)

                # The supported detail read carries the exact dead delivery.
                status, detail = _request(
                    harness.api,
                    f"/api/operations/notifications/deliveries/{dead.delivery_id}",
                )
                self.assertEqual(status, 200)
                self.assertEqual(detail["status"], "dead-letter")
                _assert_operator_document_clean(detail)

                # The supported list read surfaces exactly this dead letter.
                status, listing = _request(
                    harness.api,
                    "/api/notifications",
                    query="limit=50&status=dead-letter",
                )
                self.assertEqual(status, 200)
                identifiers = [item["deliveryId"] for item in listing["items"]]
                self.assertEqual(identifiers, [dead.delivery_id])

                # The identifier is one bounded URI-safe segment: safe to link
                # through the detail route, which stays bounded for unknown ids.
                self.assertNotIn("/", dead.delivery_id)
                self.assertNotIn("\\", dead.delivery_id)
                status, missing = _request(
                    harness.api,
                    "/api/operations/notifications/deliveries/unknown-delivery",
                )
                self.assertEqual(status, 404, missing)
            finally:
                harness.close()


class RestartPersistenceTests(unittest.TestCase):
    def test_delivery_state_survives_a_repository_restart(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                harness.publish_webhook()
                dead = harness.publish_delivery("event-restart")
                harness.run_worker(transport=FakeTransport(400), attempts=1)
                harness.repository.close()
                reopened = SQLiteTaskRepository(str(harness.directory / "runtime.sqlite3"))
                try:
                    row = reopened.get_delivery(dead.delivery_id)
                    self.assertIsNotNone(row)
                    self.assertEqual(row.status, NotificationDeliveryStatus.DEAD_LETTER)
                    # A repeated publish of the same event never duplicates the
                    # delivery (at-least-once with stable identity).
                    created = NotificationPublisher(
                        reopened, (harness.active_webhook_definition(),)
                    ).publish(
                        NotificationEvent(
                            "event-restart",
                            NotificationEventType.TASK_COMPLETED,
                            datetime.now(UTC),
                            {"jobId": "event-restart"},
                        )
                    )
                    self.assertEqual(created, ())
                finally:
                    reopened.close()
            finally:
                harness.close()


class CompatibilityTests(unittest.TestCase):
    def test_v1_surfaces_remain_available(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                # The V1 notification list keeps its historical document shape.
                status, listing = _request(harness.api, "/api/notifications")
                self.assertEqual(status, 200)
                self.assertIn("limit", listing)
                self.assertIn("next_cursor", listing)
                self.assertIn("previous_cursor", listing)

                # The V1 managed Webhook test route still binds the digest —
                # that surface is the existing authority for CLI/V1 clients.
                active = harness.configuration.active()
                revision = harness.configuration.require(active.revision_id)
                status, result = _request(
                    harness.api,
                    f"/api/configuration/revisions/{active.revision_id}/objects/webhooks/{WEBHOOK_ID}/test",
                    method="POST",
                    body={
                        "expectedVersion": revision.version,
                        "expectedDigest": revision.digest,
                    },
                )
                self.assertEqual(status, 200)
                self.assertIn("digest", result["revision"])

                # Unmatched operations notification routes fail closed.
                status, missing = _request(harness.api, "/api/operations/notifications/unknown")
                self.assertEqual(status, 404)
                status, deep = _request(
                    harness.api,
                    f"{OPERATIONS_ROUTE}/{WEBHOOK_ID}/unknown-segment",
                )
                self.assertEqual(status, 404)
                status, query_rejected = _request(
                    harness.api, OPERATIONS_ROUTE, query="?status=pending"
                )
                self.assertEqual(status, 400)
            finally:
                harness.close()

    def test_delivery_recovery_detail_alias_requires_read_permission(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            harness = NotificationHarness(directory)
            try:
                status, denied = _request(
                    harness.api,
                    "/api/operations/notifications/deliveries/whatever",
                    token=None,
                )
                self.assertEqual(status, 401)
            finally:
                harness.close()


if __name__ == "__main__":
    unittest.main()
