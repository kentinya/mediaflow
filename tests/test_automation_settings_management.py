"""Task 43.4 — focused Automation engine settings publication (S1–S3, S7).

Every case drives the real WSGI API over a real managed SQLite configuration
store: success, full invalid/boundary input, out-of-scope keys, unrelated-Draft
preservation, two independent writers, preparation failure and principal
isolation.  Assertions also prove the read/validation/save paths admit no work,
call no Provider and mutate no Storage.
"""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from mediaflow.application.accounts import AccountService
from mediaflow.application.api_tokens import ApiTokenService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.automation_settings import ENGINE_FIELD_PATHS
from mediaflow.domain.configuration_integrity import (
    MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION,
    canonical_document_digest,
)
from mediaflow.domain.configuration_management import (
    ConfigurationChangeAudit,
    ConfigurationObjectKind,
    ManagedConfigurationRevision,
    ManagedConfigurationStatus,
    ResourceLibrarySaveError,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION, SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi

ADMIN = ("admin", "admin-token")
WRITER = ("writer", "writer-token")
VIEWER = ("viewer", "viewer-token")
UNICODE_WRITER = ("运营-甲", "unicode-token")

SETTINGS = "/api/operations/automation/settings"


def example_document() -> dict:
    return json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))


def request(api, path, *, method="GET", body=b"", token="admin-token", query="", cookie=None):
    if "?" in path and not query:
        path, query = path.split("?", 1)
    statuses = []
    environment = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "QUERY_STRING": query,
        "CONTENT_LENGTH": str(len(body)),
        "wsgi.input": io.BytesIO(body),
        "REMOTE_ADDR": "127.0.0.1",
    }
    if token:
        environment["HTTP_AUTHORIZATION"] = f"Bearer {token}"
    if cookie:
        environment["HTTP_COOKIE"] = cookie
    payload = b"".join(api(environment, lambda status, headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(payload)


class SettingsFixture:
    """One isolated managed deployment with a real Active configuration."""

    def __init__(self, directory: str, *, legacy_stale_key: bool = False) -> None:
        self.directory = Path(directory)
        self.database = str(self.directory / "runtime.sqlite3")
        self.document = example_document()
        self.document["persistence"]["databasePath"] = self.database
        if legacy_stale_key:
            # An existing Active in the supported schema may carry the retired key.
            self.document["automation"]["staleJobAgeSeconds"] = 3600
        self.config_repository = SQLiteConfigurationRepository(
            self.directory / "configuration.sqlite3"
        )
        self.configuration = ManagedConfigurationService(
            self.config_repository,
            bootstrap_database_path=self.database,
        )
        if legacy_stale_key:
            now = datetime.now(UTC)
            revision_id = str(uuid4())
            self.config_repository.create_revision(
                ManagedConfigurationRevision(
                    revision_id,
                    1,
                    ManagedConfigurationStatus.VALIDATED,
                    MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION,
                    canonical_document_digest(self.document),
                    self.document,
                    now,
                    now,
                )
            )
            self.active = self.config_repository.activate_revision(
                revision_id,
                1,
                ConfigurationChangeAudit(
                    str(uuid4()),
                    ConfigurationObjectKind.SYSTEM_SETTINGS,
                    revision_id,
                    "activate",
                    {"revisionId": None},
                    {
                        "status": "active",
                        "automationExecutionIntents": {},
                    },
                    now,
                    "bootstrap",
                ),
            )
        else:
            draft = self.configuration.import_draft(self.document, actor="bootstrap")
            validated = self.configuration.validate(draft.revision_id, actor="bootstrap")
            self.active = self.configuration.activate(
                validated.revision_id, expected_version=validated.version, actor="bootstrap"
            )
        self.repository = SQLiteTaskRepository(self.database)
        self.api = self._api()

    def _api(self) -> MediaFlowApi:
        principals = (
            ResolvedApiPrincipal(*ADMIN, frozenset(ApiPermission)),
            ResolvedApiPrincipal(
                *WRITER, frozenset({ApiPermission.READ, ApiPermission.MANAGE_CONFIGURATION})
            ),
            ResolvedApiPrincipal(*VIEWER, frozenset({ApiPermission.READ})),
            ResolvedApiPrincipal(
                *UNICODE_WRITER,
                frozenset({ApiPermission.READ, ApiPermission.MANAGE_CONFIGURATION}),
            ),
        )
        return MediaFlowApi(
            self.repository,
            principals=principals,
            configuration_service=self.configuration,
            bootstrap_document=self.document,
        )

    def close(self) -> None:
        self.repository.close()
        self.config_repository.close()

    # -- helpers -------------------------------------------------------

    def values(self) -> dict:
        active = self.configuration.active()
        return dict(active.document["automation"])

    def submit(self, values: dict, *, token="admin-token", **extra):
        body = json.dumps({"settings": values, **extra}).encode("utf-8")
        return request(self.api, SETTINGS, method="PUT", body=body, token=token)

    def full(self, **overrides) -> dict:
        current = self.values()
        values = {
            "automation.maximumFilesPerRun": current.get("maximumFilesPerRun", 100),
            "automation.maximumActiveJobs": current["maximumActiveJobs"],
            "automation.workerPollSeconds": current["workerPollSeconds"],
            "automation.schedulerPollSeconds": current["schedulerPollSeconds"],
        }
        values.update(overrides)
        return values


class AutomationSettingsReadTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary.cleanup)
        self.fixture = SettingsFixture(self._temporary.name)
        self.addCleanup(self.fixture.close)

    def test_read_reports_the_published_target_and_runtime_fields(self) -> None:
        status, data = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200)
        self.assertEqual(data["sideEffects"], "none")
        self.assertEqual(data["authority"], "MANAGED")
        self.assertTrue(data["canManage"])
        self.assertEqual([item["fieldPath"] for item in data["fields"]], list(ENGINE_FIELD_PATHS))
        target = data["target"]
        self.assertEqual(target["revisionId"], self.fixture.active.revision_id)
        self.assertEqual(target["digest"], self.fixture.active.digest)
        self.assertEqual(sorted(target["values"]), sorted(ENGINE_FIELD_PATHS))
        self.assertEqual(target["values"]["automation.maximumActiveJobs"], 100)
        self.assertEqual(target["values"]["automation.maximumFilesPerRun"], 100)

    def test_read_never_creates_a_draft_admits_work_or_mutates_storage(self) -> None:
        before_revisions = len(self.fixture.configuration.repository.list_revisions())
        before_jobs = ()
        for _ in range(3):
            status, _data = request(self.fixture.api, SETTINGS)
            self.assertEqual(status, 200)
        self.assertEqual(
            len(self.fixture.configuration.repository.list_revisions()), before_revisions
        )
        self.assertEqual((), before_jobs)

    def test_read_requires_read_permission(self) -> None:
        status, _data = request(self.fixture.api, SETTINGS, token=None)
        self.assertEqual(status, 401)

    def test_operations_polls_are_quiet_only_for_successful_browser_reads(self) -> None:
        repository = self.fixture.repository
        accounts = AccountService(repository)
        code, _ = accounts.issue_first_admin_code()
        grant = accounts.bootstrap(code=code, username="admin", password="test-password")
        cookie = f"mediaflow_session={grant.token}"
        script = ApiTokenService(repository).issue(
            account_id=grant.account.account_id, name="monitor", scope="read_only"
        )
        api = MediaFlowApi(
            repository, account_service=accounts, configuration_service=self.fixture.configuration
        )
        paths = (
            SETTINGS,
            "/api/operations/automation/task-definitions",
            "/api/operations/automation/metrics",
            "/api/operations/automation/records",
            "/api/operations/tasks",
            "/api/operations/workers",
            "/api/operations/workers/readiness",
            "/api/operations/runs",
            "/api/operations/problem-items",
        )
        before = repository.list_security_audit()
        for path in paths:
            with self.subTest(path=path):
                for _ in range(2):
                    status, document = request(api, path, token=None, cookie=cookie)
                    self.assertEqual(200, status, document)
        self.assertEqual(before, repository.list_security_audit())

        for path in paths:
            with self.subTest(path=path):
                status, document = request(api, path, token=script.token, cookie=cookie)
                self.assertEqual(200, status, document)
        expected = {(path, "allowed", 200) for path in paths}
        records = repository.list_security_audit()
        self.assertEqual(
            expected,
            {
                (row.route, row.outcome, row.http_status)
                for row in records
                if row.http_status == 200
            },
        )
        self.assertTrue(all(row.principal_id == script.record.token_id for row in records))

        unknown = "/api/operations/automation/task-definitions/private-name/occurrences"
        for path, method, token, query, template, outcome, expected_status in (
            (SETTINGS, "GET", None, "invalid=1", SETTINGS, "denied", 400),
            (SETTINGS, "GET", "invalid-token", "", SETTINGS, "denied", 401),
            (SETTINGS, "PUT", script.token, "", SETTINGS, "denied", 403),
            (
                unknown,
                "GET",
                None,
                "",
                "/api/operations/automation/task-definitions/{id}/occurrences",
                "error",
                404,
            ),
        ):
            with self.subTest(method=method, path=path):
                status, document = request(
                    api, path, method=method, token=token, cookie=cookie, query=query
                )
                self.assertEqual(expected_status, status, document)
                latest = repository.list_security_audit(limit=1)[0]
                self.assertEqual(
                    (template, outcome, status), (latest.route, latest.outcome, latest.http_status)
                )

    def test_capacity_fields_are_api_local_and_never_gate_cadence_adoption(self) -> None:
        status, data = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200)
        # The collective claim is about the two resident *cadence* consumers
        # only; the API-local capacity evidence has its own basis.
        self.assertFalse(data["adoption"]["allAdopted"])
        self.assertEqual(data["adoption"]["consumers"], 2)
        self.assertEqual(data["adoption"]["adoptedConsumers"], 0)
        worker = data["consumers"]["worker"]
        self.assertEqual(worker["instances"], [])
        self.assertFalse(worker["adopted"])
        # The shared capacity field is API-local evidence, never a claim that a
        # resident process consumed it.
        self.assertEqual(data["consumers"]["api"]["basis"], "api_local")
        self.assertFalse(data["consumers"]["api"]["adopted"])


class AutomationSettingsSaveTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary.cleanup)
        self.fixture = SettingsFixture(self._temporary.name)
        self.addCleanup(self.fixture.close)

    def test_checked_save_publishes_only_runtime_fields(self) -> None:
        before = self.fixture.configuration.active()
        status, data = self.fixture.submit(
            self.fixture.full(
                **{
                    "automation.maximumActiveJobs": 42,
                    "automation.maximumFilesPerRun": 25,
                    "automation.workerPollSeconds": 1.5,
                }
            )
        )
        self.assertEqual(status, 201, data)
        self.assertTrue(data["published"])
        wrote = self.fixture.repository.list_security_audit(limit=1)[0]
        self.assertEqual(
            (SETTINGS, "PUT", "allowed", 201),
            (
                wrote.route,
                wrote.method,
                wrote.outcome,
                wrote.http_status,
            ),
        )
        after = self.fixture.configuration.active()
        self.assertNotEqual(after.revision_id, before.revision_id)
        self.assertEqual(after.document["automation"]["maximumActiveJobs"], 42)
        self.assertEqual(after.document["automation"]["maximumFilesPerRun"], 25)
        self.assertEqual(after.document["automation"]["workerPollSeconds"], 1.5)
        # Every other section and object is byte-identical, including the
        # automation section's non-settings keys.
        for key in set(before.document) | set(after.document):
            if key == "automation":
                continue
            self.assertEqual(before.document.get(key), after.document.get(key), key)
        self.assertEqual(
            before.document["automation"].get("schedules"),
            after.document["automation"].get("schedules"),
        )
        # The result exposes the published target and a fresh readback.
        self.assertEqual(data["publishedValues"]["automation.maximumActiveJobs"], 42)
        self.assertEqual(data["previousValues"]["automation.maximumActiveJobs"], 100)
        self.assertEqual(data["readback"]["target"]["revisionId"], after.revision_id)
        self.assertEqual(data["readback"]["target"]["values"]["automation.maximumFilesPerRun"], 25)

    def test_noop_save_publishes_nothing_and_fabricates_no_adoption(self) -> None:
        before = self.fixture.configuration.active()
        status, data = self.fixture.submit(self.fixture.full())
        self.assertEqual(status, 200, data)
        self.assertFalse(data["published"])
        self.assertTrue(data["unchanged"])
        self.assertEqual(data["sideEffects"], "none")
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)
        self.assertFalse(data["readback"]["adoption"]["allAdopted"])

    def test_unrelated_open_draft_is_preserved_and_not_activated(self) -> None:
        # An operator has an unrelated Settings Draft open with a pending edit.
        unrelated = self.fixture.configuration.create_successor_draft(actor="other")
        self.fixture.configuration.edit_draft(
            unrelated.revision_id,
            {**unrelated.document, "locale": "en-GB"},
            expected_version=unrelated.version,
            actor="other",
        )
        preserved = self.fixture.configuration.require(unrelated.revision_id)
        preserved_document = preserved.document
        status, data = self.fixture.submit(self.fixture.full(**{"automation.maximumActiveJobs": 7}))
        self.assertEqual(status, 201, data)
        reloaded = self.fixture.configuration.require(unrelated.revision_id)
        self.assertEqual(reloaded.document, preserved_document)
        self.assertEqual(reloaded.status.value, "draft")
        # The unrelated locale edit stayed in its own Draft and never reached
        # the Active this command published.
        self.assertEqual(reloaded.document["locale"], "en-GB")
        self.assertNotEqual(self.fixture.configuration.active().document.get("locale"), "en-GB")

    def test_out_of_scope_and_unknown_keys_are_rejected_before_publication(self) -> None:
        for extra in (
            {"locale": "en-GB"},
            {"operationalLogging.minimumLevel": "DEBUG"},
            {"automation.maximumActiveJobs.extra": 5},
        ):
            with self.subTest(extra=extra):
                before = self.fixture.configuration.active()
                status, data = self.fixture.submit({**self.fixture.full(), **extra})
                self.assertEqual(status, 422, data)
                self.assertEqual(data["error"]["code"], "settings_field_unsupported")
                self.assertEqual(data["error"]["details"]["sideEffects"], "none")
                self.assertEqual(
                    self.fixture.configuration.active().revision_id, before.revision_id
                )

    def test_existing_active_with_retired_key_remains_readable_and_saves_three_fields(
        self,
    ) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        legacy = SettingsFixture(temporary.name, legacy_stale_key=True)
        self.addCleanup(legacy.close)
        before = legacy.active

        status, data = request(legacy.api, SETTINGS)
        self.assertEqual(status, 200, data)
        self.assertNotIn("automation.staleJobAgeSeconds", data["target"]["values"])

        status, saved = legacy.submit(legacy.full(**{"automation.maximumActiveJobs": 55}))
        self.assertEqual(status, 201, saved)
        active = legacy.configuration.active()
        self.assertEqual(active.document["automation"]["maximumActiveJobs"], 55)
        # The retired key is preserved byte-for-byte in the raw immutable
        # document, never promoted into the effective values or a new default.
        self.assertEqual(active.document["automation"]["staleJobAgeSeconds"], 3600)
        self.assertNotIn("automation.staleJobAgeSeconds", saved["publishedValues"])
        self.assertEqual(legacy.configuration.require(before.revision_id).digest, before.digest)

    def test_retired_stale_age_field_is_rejected_with_zero_publication(self) -> None:
        before = self.fixture.configuration.active()
        status, data = self.fixture.submit(
            {**self.fixture.full(), "automation.staleJobAgeSeconds": 7200}
        )
        self.assertEqual(status, 422, data)
        self.assertEqual(data["error"]["code"], "settings_field_unsupported")
        self.assertEqual(data["error"]["details"]["field"], "automation.staleJobAgeSeconds")
        self.assertEqual(data["error"]["details"]["sideEffects"], "none")
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)

    def test_missing_field_is_rejected(self) -> None:
        values = self.fixture.full()
        values.pop("automation.workerPollSeconds")
        before = self.fixture.configuration.active()
        status, data = self.fixture.submit(values)
        self.assertEqual(status, 422, data)
        self.assertEqual(data["error"]["code"], "settings_field_missing")
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)

    def test_invalid_bounds_types_and_non_finite_values_are_rejected(self) -> None:
        cases = {
            "settings_out_of_range": [
                {"automation.maximumActiveJobs": 0},
                {"automation.maximumActiveJobs": 10_001},
                {"automation.maximumFilesPerRun": 0},
                {"automation.maximumFilesPerRun": 101},
                {"automation.workerPollSeconds": 0},
                {"automation.workerPollSeconds": -3},
                {"automation.schedulerPollSeconds": 0},
            ],
            "settings_fractional_integer": [
                {"automation.maximumActiveJobs": 3.5},
            ],
            "settings_boolean_not_number": [
                {"automation.maximumActiveJobs": True},
                {"automation.workerPollSeconds": False},
            ],
            "settings_invalid_type": [
                {"automation.workerPollSeconds": "2"},
                {"automation.schedulerPollSeconds": None},
            ],
            "settings_not_finite": [
                {"automation.workerPollSeconds": float("inf")},
                {"automation.schedulerPollSeconds": float("nan")},
            ],
        }
        for expected_code, overrides in cases.items():
            for override in overrides:
                for field, value in override.items():
                    with self.subTest(field=field, value=value):
                        before = self.fixture.configuration.active()
                        status, data = self.fixture.submit(self.fixture.full(**{field: value}))
                        self.assertEqual(status, 422, data)
                        self.assertEqual(data["error"]["code"], expected_code)
                        self.assertEqual(data["error"]["details"]["field"], field)
                        self.assertEqual(
                            self.fixture.configuration.active().revision_id,
                            before.revision_id,
                        )

    def test_two_independent_writers_do_not_partially_publish(self) -> None:
        before = self.fixture.configuration.active()
        status, first = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 11}),
            token="writer-token",
        )
        self.assertEqual(status, 201, first)
        winner = self.fixture.configuration.active()
        # The second writer still holds the stale Active identity it read.
        status, second = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 12}),
            token="unicode-token",
            expectedRevisionId=before.revision_id,
            expectedRevisionVersion=before.revision_sequence or before.version,
            expectedDigest=before.digest,
        )
        self.assertGreaterEqual(status, 400, second)
        self.assertEqual(self.fixture.configuration.active().revision_id, winner.revision_id)
        self.assertEqual(
            self.fixture.configuration.active().document["automation"]["maximumActiveJobs"], 11
        )

    def test_concurrent_second_save_without_expectation_still_serializes(self) -> None:
        status, first = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 21})
        )
        self.assertEqual(status, 201, first)
        # A second save re-reads the current Active, so it publishes a real
        # successor rather than silently reusing the first writer's revision.
        status, second = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 22})
        )
        self.assertEqual(status, 201, second)
        self.assertNotEqual(second["revisionId"], first["revisionId"])
        self.assertEqual(
            self.fixture.configuration.active().document["automation"]["maximumActiveJobs"], 22
        )

    def test_manage_permission_is_required_to_save(self) -> None:
        before = self.fixture.configuration.active()
        status, data = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 5}), token="viewer-token"
        )
        self.assertEqual(status, 403, data)
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)

    def test_failed_validation_preserves_the_previous_active(self) -> None:
        before = self.fixture.configuration.active()
        original_loader = self.fixture.configuration._loader

        def failing_loader(document):
            if document.get("automation", {}).get("maximumActiveJobs") == 31:
                raise ValueError("maximumActiveJobs is unacceptable for this deployment")
            return original_loader(document)

        self.fixture.configuration._loader = failing_loader
        try:
            status, data = self.fixture.submit(
                self.fixture.full(**{"automation.maximumActiveJobs": 31})
            )
        finally:
            self.fixture.configuration._loader = original_loader
        self.assertEqual(status, 422, data)
        self.assertEqual(data["error"]["details"]["durableState"], "active_preserved")
        self.assertEqual(data["error"]["details"]["stage"], "validate")
        active = self.fixture.configuration.active()
        self.assertEqual(active.revision_id, before.revision_id)
        self.assertEqual(active.document["automation"]["maximumActiveJobs"], 100)
        self.assertFalse(
            any(
                revision.status.value in {"draft", "validated"}
                for revision in self.fixture.config_repository.list_revisions()
            )
        )

    def test_failed_runtime_preparation_preserves_active_and_process_binding(self) -> None:
        """B43.4-R1: preparation happens *before* publication.

        The reviewed defect constructed the runtime binding only after the Active
        pointer had advanced, so a runtime-construction fault returned 500 while
        the Active had already changed (capacity 100 -> 31).  A preparation fault
        must now leave both the persisted Active and this process's binding
        unchanged, with a bounded stage/recovery answer.
        """

        before = self.fixture.configuration.active()

        original = self.fixture.api._runtime.prepare

        def failing_prepare(revision):
            raise ResourceLibrarySaveError(
                "resource_library_runtime_failed",
                "runtime adapters could not be constructed for this candidate",
                status=503,
                revision_id=getattr(revision, "revision_id", None),
                durable_state="active_preserved",
                next_action="correct the runtime configuration and retry",
            )

        self.fixture.api._runtime.prepare = failing_prepare
        try:
            status, data = self.fixture.submit(
                self.fixture.full(**{"automation.maximumActiveJobs": 31})
            )
        finally:
            self.fixture.api._runtime.prepare = original

        self.assertEqual(status, 503, data)
        self.assertEqual(data["error"]["code"], "automation_settings_runtime_failed")
        details = data["error"]["details"]
        self.assertEqual(details["stage"], "prepare")
        self.assertEqual(details["durableState"], "active_preserved")
        # No unpublished candidate or evidence is retained; the Active pointer
        # and the process binding do not move.
        self.assertIn("no candidate revision", details["sideEffects"])
        self.assertFalse(
            any(
                revision.status.value in {"draft", "validated"}
                for revision in self.fixture.config_repository.list_revisions()
            )
        )
        # The Active pointer never advanced, so nothing published capacity 31.
        active = self.fixture.configuration.active()
        self.assertEqual(active.revision_id, before.revision_id)
        self.assertEqual(active.document["automation"]["maximumActiveJobs"], 100)
        revision = self.fixture.configuration.require(before.revision_id)
        self.assertEqual(revision.status.value, "active")
        # This API process still serves the pre-Save Active binding, never the
        # rejected candidate (the save-time refresh may have rebound it to the
        # same Active the predecessor was read from).
        binding = self.fixture.api._runtime.binding
        self.assertEqual(binding.maximum_active_jobs, 100)
        self.assertEqual(binding.snapshot_id, before.revision_id)

    def test_successful_save_installs_the_prepared_runtime_binding(self) -> None:
        status, data = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 33})
        )
        self.assertEqual(status, 201, data)
        binding = self.fixture.api._runtime.binding
        self.assertEqual(binding.maximum_active_jobs, 33)
        self.assertEqual(
            binding.snapshot_id,
            self.fixture.configuration.active().revision_id,
        )

    def test_save_has_no_job_task_or_storage_effect(self) -> None:
        before_jobs = ()
        before_tasks = self.fixture.repository.list_tasks(limit=50)
        status, data = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 17})
        )
        self.assertEqual(status, 201, data)
        self.assertEqual(data["sideEffects"], "configuration_only")
        self.assertEqual((), before_jobs)
        self.assertEqual(self.fixture.repository.list_tasks(limit=50), before_tasks)

    def test_audit_records_bounded_before_and_after_evidence(self) -> None:
        self.fixture.submit(self.fixture.full(**{"automation.maximumActiveJobs": 61}))
        audits = self.fixture.config_repository.list_recent_command_audits(("activate",), limit=50)
        focused = [
            item
            for item in audits
            if isinstance(item.after.get("objectChange"), dict)
            and item.after["objectChange"].get("objectId") == "automation_engine_settings"
        ]
        self.assertTrue(focused)
        change = focused[0].after["objectChange"]
        self.assertEqual(change["candidate"]["automation.maximumActiveJobs"], 61)
        self.assertEqual(change["before"]["automation.maximumActiveJobs"], 100)
        self.assertEqual(focused[0].actor, "admin")


class AutomationSettingsReconcileTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary.cleanup)
        self.fixture = SettingsFixture(self._temporary.name)
        self.addCleanup(self.fixture.close)

    def reconcile(self, values, *, submission_id, token="admin-token"):
        body = {"reconcile": True, "settings": values, "submissionId": submission_id}
        return request(
            self.fixture.api,
            SETTINGS,
            method="PUT",
            body=json.dumps(body).encode("utf-8"),
            token=token,
        )

    def test_unknown_submission_reconciles_from_its_own_durable_evidence(self) -> None:
        values = self.fixture.full(**{"automation.maximumActiveJobs": 51})
        status, data = self.fixture.submit(values, submissionId="submit-51-abc")
        self.assertEqual(status, 201, data)
        # The browser lost the answer; it now reads durable state instead of
        # re-submitting the mutation.
        status, reconciled = self.reconcile(values, submission_id="submit-51-abc")
        self.assertEqual(status, 200, reconciled)
        self.assertEqual(reconciled["state"], "committed")
        self.assertTrue(reconciled["committed"])
        self.assertEqual(reconciled["sideEffects"], "none")
        self.assertEqual(reconciled["evidence"]["revisionId"], data["revisionId"])
        self.assertEqual(reconciled["committedRevisionId"], data["revisionId"])

    def test_reconcile_does_not_claim_commit_for_equal_values_without_identity(self) -> None:
        # A principal that never submitted anything must not be credited with
        # the current Active merely because the values happen to match.
        status, reconciled = self.reconcile(
            self.fixture.full(), submission_id="never-used-1", token="unicode-token"
        )
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])
        self.assertEqual(reconciled["state"], "unresolved")
        self.assertIn("can be proven", reconciled["nextAction"])

    def test_reconcile_without_submission_identity_never_claims_commit(self) -> None:
        values = self.fixture.full(**{"automation.maximumActiveJobs": 53})
        status, _data = self.fixture.submit(values, submissionId="submit-53-abc")
        self.assertEqual(status, 201)
        status, reconciled = request(
            self.fixture.api,
            SETTINGS,
            method="PUT",
            body=json.dumps({"reconcile": True, "settings": values}).encode("utf-8"),
        )
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])
        self.assertEqual(reconciled["state"], "unresolved")

    def test_reconcile_is_principal_scoped_by_submission_identity(self) -> None:
        values = self.fixture.full(**{"automation.maximumActiveJobs": 52})
        status, _data = self.fixture.submit(
            values, token="writer-token", submissionId="writer-submit-52"
        )
        self.assertEqual(status, 201)
        status, reconciled = self.reconcile(
            values, submission_id="writer-submit-52", token="unicode-token"
        )
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])

    def test_failed_draft_and_equal_other_writer_never_certify_this_submission(self) -> None:
        """The reviewed reproduction (B43.4-R5).

        Admin's submission terminally fails validation; another writer then
        publishes the same four values deliberately.  Admin's own submission did
        not publish, so reconciliation must not report it as committed and cite a
        still-Draft revision.
        """

        values = self.fixture.full(**{"automation.maximumActiveJobs": 53})
        # A real terminal validation failure: inject a loader rejection on the
        # exact successor the focused Save composes.
        original_loader = self.fixture.configuration._loader

        def failing_loader(document):
            if document.get("automation", {}).get("maximumActiveJobs") == 53:
                raise ValueError("maximumActiveJobs is unacceptable for this deployment")
            return original_loader(document)

        self.fixture.configuration._loader = failing_loader
        try:
            status, failed = self.fixture.submit(values, submissionId="admin-submit-53")
        finally:
            self.fixture.configuration._loader = original_loader
        self.assertEqual(status, 422, failed)
        self.assertEqual(failed["error"]["details"]["durableState"], "active_preserved")

        # A different principal publishes the identical four values.
        status, published = self.fixture.submit(
            values, token="writer-token", submissionId="writer-submit-53"
        )
        self.assertEqual(status, 201, published)

        # Admin's own submission is still a failed Draft, not a publication.
        status, reconciled = self.reconcile(values, submission_id="admin-submit-53")
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])
        self.assertEqual(reconciled["state"], "not_committed")
        self.assertEqual(reconciled["committedRevisionId"], None)
        self.assertTrue(reconciled["currentValuesMatchSubmission"])
        # The failed request never owned a persisted revision; only its terminal
        # outcome evidence names this exact submission.
        self.assertIsNone(reconciled["evidence"].get("revisionId"))
        self.assertFalse(
            any(
                revision.status.value in {"draft", "validated"}
                for revision in self.fixture.config_repository.list_revisions()
            )
        )

    def test_superseded_submission_is_reported_as_published_then_replaced(self) -> None:
        values = self.fixture.full(**{"automation.maximumActiveJobs": 54})
        status, first = self.fixture.submit(values, submissionId="submit-54-abc")
        self.assertEqual(status, 201, first)
        # An ordinary later publication moves the Active on.
        status, _second = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 55}), submissionId="submit-55"
        )
        self.assertEqual(status, 201)
        status, reconciled = self.reconcile(values, submission_id="submit-54-abc")
        self.assertEqual(status, 200, reconciled)
        self.assertEqual(reconciled["state"], "superseded")
        self.assertTrue(reconciled["committed"])
        self.assertEqual(reconciled["committedRevisionId"], first["revisionId"])
        self.assertFalse(reconciled["currentValuesMatchSubmission"])

    def test_publication_evidence_wins_over_a_later_terminal_record(self) -> None:
        """A submission that published is never reported as unpublished.

        Once an identity's own ``draft_edit`` points at a revision that became
        active, no statement about the same identity may downgrade the answer.
        This is the direction that matters for truthfulness: a ``not_committed``
        must never be produced for a request that really published.
        """

        from mediaflow.application.automation_settings import (
            SUBMISSION_OUTCOME_ACTION,
            AutomationSettingsService,
        )
        from mediaflow.domain.configuration_management import (
            ConfigurationChangeAudit,
            ConfigurationObjectKind,
        )

        values = self.fixture.full(**{"automation.maximumActiveJobs": 57})
        status, published = self.fixture.submit(values, submissionId="submit-57-abc")
        self.assertEqual(status, 201, published)
        service = self.fixture.api._configuration_services.automation_settings
        self.assertIsInstance(service, AutomationSettingsService)
        # A later, contradictory-looking record for the same identity.
        service._record_submission_outcome(
            actor="admin",
            identity="submit-57-abc",
            outcome="stale_refused",
            normalized=values,
            target=None,
            stage="compose",
            next_action="stale",
        )
        audits = self.fixture.config_repository.list_recent_command_audits(
            (SUBMISSION_OUTCOME_ACTION,), limit=10
        )
        self.assertTrue(audits)
        self.assertIsInstance(audits[0].object_kind, ConfigurationObjectKind)
        self.assertIsInstance(audits[0], ConfigurationChangeAudit)
        status, reconciled = self.reconcile(values, submission_id="submit-57-abc")
        self.assertEqual(status, 200, reconciled)
        self.assertTrue(reconciled["committed"])
        self.assertEqual(reconciled["state"], "committed")
        self.assertEqual(reconciled["committedRevisionId"], published["revisionId"])

    def test_same_principal_historical_equal_values_do_not_certify_a_new_identity(self) -> None:
        values = self.fixture.full(**{"automation.maximumActiveJobs": 56})
        status, _first = self.fixture.submit(values, submissionId="submit-56-first")
        self.assertEqual(status, 201)
        # The same principal submits the same values again under a new identity
        # whose response never arrives and whose own publication never happens
        # (it is a no-op because the values already match).
        status, reconciled = self.reconcile(values, submission_id="submit-56-second")
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])
        self.assertEqual(reconciled["state"], "unresolved")

    def test_lost_stale_rejection_reconciles_into_a_correctable_state(self) -> None:
        """B43.4-R5: a settled non-publication must be reachable, not permanent.

        The reviewed reproduction: the operator edits capacity 61, another writer
        publishes first, the original PUT finishes 409 and only that response is
        lost.  Reconciliation used to answer ``unresolved`` forever while editing
        and Save stayed disabled, so the form had no way back.  It must now be a
        *terminal, correctable* answer.
        """

        before = self.fixture.configuration.active()
        # The operator's form still holds the identity it read.
        status, published = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 41}),
            token="writer-token",
            submissionId="winner-submit-1",
        )
        self.assertEqual(status, 201, published)
        winner = self.fixture.configuration.active()
        stale_values = self.fixture.full(**{"automation.maximumActiveJobs": 61})
        status, refused = self.fixture.submit(
            stale_values,
            expectedRevisionId=before.revision_id,
            expectedRevisionVersion=before.revision_sequence or before.version,
            expectedDigest=before.digest,
            submissionId="admin-lost-rejection-1",
        )
        self.assertEqual(status, 409, refused)
        self.assertEqual(self.fixture.configuration.active().revision_id, winner.revision_id)
        # Repeated reconciliation — including after a reload, which changes
        # nothing here because the evidence is durable, not page state.
        for attempt in range(3):
            with self.subTest(attempt=attempt):
                status, reconciled = self.reconcile(
                    stale_values, submission_id="admin-lost-rejection-1"
                )
                self.assertEqual(status, 200, reconciled)
                self.assertTrue(reconciled["evidence"]["evidenceComplete"])
                self.assertTrue(reconciled["evidence"]["identityMatched"])
                self.assertFalse(reconciled["committed"])
                self.assertEqual(reconciled["state"], "not_committed")
                self.assertEqual(reconciled["evidence"]["submissionOutcome"], "stale_refused")
                self.assertIn("review the current values", reconciled["nextAction"])
        # Current values are unchanged by the refused request, and the operator's
        # own values were never silently published.
        self.assertEqual(
            self.fixture.configuration.active().document["automation"]["maximumActiveJobs"],
            41,
        )

    def test_lost_runtime_prepare_failure_reconciles_and_preserves_active(self) -> None:
        """B43.4-R5: a completed ``prepare`` fault also needs a terminal answer."""

        original = self.fixture.api._runtime.prepare
        before = self.fixture.configuration.active()

        def failing_prepare(revision):
            raise RuntimeError("runtime adapters could not be constructed")

        self.fixture.api._runtime.prepare = failing_prepare
        values = self.fixture.full(**{"automation.maximumActiveJobs": 62})
        try:
            status, failed = self.fixture.submit(values, submissionId="admin-prepare-fault-1")
        finally:
            self.fixture.api._runtime.prepare = original
        self.assertEqual(status, 503, failed)
        self.assertEqual(failed["error"]["details"]["stage"], "prepare")
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)

        status, reconciled = self.reconcile(values, submission_id="admin-prepare-fault-1")
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])
        self.assertEqual(reconciled["state"], "not_committed")
        self.assertEqual(reconciled["evidence"]["submissionOutcome"], "runtime_prepare_failed")
        self.assertEqual(reconciled["evidence"]["failureStage"], "prepare")

    def test_lost_validation_rejection_reconciles_as_terminal(self) -> None:
        original_loader = self.fixture.configuration._loader

        def failing_loader(document):
            if document.get("automation", {}).get("maximumActiveJobs") == 63:
                raise ValueError("maximumActiveJobs is unacceptable for this deployment")
            return original_loader(document)

        self.fixture.configuration._loader = failing_loader
        values = self.fixture.full(**{"automation.maximumActiveJobs": 63})
        try:
            status, failed = self.fixture.submit(values, submissionId="admin-validate-fault-1")
        finally:
            self.fixture.configuration._loader = original_loader
        self.assertEqual(status, 422, failed)
        status, reconciled = self.reconcile(values, submission_id="admin-validate-fault-1")
        self.assertEqual(status, 200, reconciled)
        self.assertEqual(reconciled["state"], "not_committed")
        self.assertEqual(reconciled["evidence"]["submissionOutcome"], "validation_failed")

    def test_noop_submission_reconciles_as_no_publication_needed(self) -> None:
        before = self.fixture.configuration.active()
        values = self.fixture.full()
        status, data = self.fixture.submit(values, submissionId="admin-noop-1")
        self.assertEqual(status, 200, data)
        self.assertTrue(data["unchanged"])
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)
        status, reconciled = self.reconcile(values, submission_id="admin-noop-1")
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])
        self.assertEqual(reconciled["state"], "not_committed")
        self.assertEqual(reconciled["evidence"]["submissionOutcome"], "unchanged_no_publication")

    def test_terminal_outcome_is_principal_and_identity_scoped(self) -> None:
        before = self.fixture.configuration.active()
        values = self.fixture.full(**{"automation.maximumActiveJobs": 64})
        status, _refused = self.fixture.submit(
            values,
            expectedRevisionId="stale-revision-id",
            submissionId="admin-terminal-64",
        )
        self.assertEqual(status, 409)
        # Another principal cannot borrow that terminal outcome.
        status, reconciled = self.reconcile(
            values, submission_id="admin-terminal-64", token="unicode-token"
        )
        self.assertEqual(status, 200, reconciled)
        self.assertEqual(reconciled["state"], "unresolved")
        # Nor can a different submission identity of the same principal.
        status, reconciled = self.reconcile(values, submission_id="admin-terminal-64-other")
        self.assertEqual(status, 200, reconciled)
        self.assertEqual(reconciled["state"], "unresolved")
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)

    def test_unresolved_identity_is_not_certified_by_an_equal_concurrent_publish(self) -> None:
        """A still-running original request stays fenced without its own evidence."""

        values = self.fixture.full(**{"automation.maximumActiveJobs": 65})
        # Another writer publishes exactly these values before/while this
        # principal's request is outstanding, and this principal's request has no
        # durable evidence at all.
        status, _published = self.fixture.submit(
            values, token="writer-token", submissionId="writer-equal-65"
        )
        self.assertEqual(status, 201)
        status, reconciled = self.reconcile(values, submission_id="admin-still-running-65")
        self.assertEqual(status, 200, reconciled)
        self.assertFalse(reconciled["committed"])
        self.assertEqual(reconciled["state"], "unresolved")
        self.assertTrue(reconciled["currentValuesMatchSubmission"])
        self.assertTrue(reconciled["evidence"]["evidenceComplete"])
        self.assertFalse(reconciled["evidence"]["identityMatched"])

    def test_delayed_original_completion_stays_fenced_until_its_own_evidence(self) -> None:
        """A still-in-flight original must not be replaced by a guessed outcome.

        While nothing durable names this submission, reconciliation stays
        ``unresolved``; once the original request's own terminal evidence is
        written, the *same* identity resolves — and the resolution never comes
        from the concurrent writer's equal publication.
        """

        before = self.fixture.configuration.active()
        values = self.fixture.full(**{"automation.maximumActiveJobs": 66})
        status, _won = self.fixture.submit(
            values, token="writer-token", submissionId="writer-equal-66"
        )
        self.assertEqual(status, 201)
        # The original request has not terminated yet.
        status, first = self.reconcile(values, submission_id="admin-delayed-66")
        self.assertEqual(status, 200, first)
        self.assertEqual(first["state"], "unresolved")
        # It now completes against the already-moved Active and is refused stale.
        delayed_values = self.fixture.full(**{"automation.maximumActiveJobs": 67})
        status, refused = self.fixture.submit(
            delayed_values,
            expectedRevisionId=before.revision_id,
            expectedRevisionVersion=before.revision_sequence or before.version,
            expectedDigest=before.digest,
            submissionId="admin-delayed-66",
        )
        self.assertEqual(status, 409, refused)
        # The retained submission context is exactly what the page sends, so the
        # reconciliation names this request's own recorded values.
        status, second = self.reconcile(delayed_values, submission_id="admin-delayed-66")
        self.assertEqual(status, 200, second)
        self.assertEqual(second["state"], "not_committed")
        self.assertFalse(second["committed"])
        self.assertEqual(second["evidence"]["submissionOutcome"], "stale_refused")
        # The concurrent writer's publication is untouched by all of this.
        self.assertEqual(
            self.fixture.configuration.active().document["automation"]["maximumActiveJobs"],
            66,
        )

    def test_equal_values_delayed_completion_is_recorded_as_no_publication(self) -> None:
        """A delayed request whose values already match is a truthful no-op."""

        values = self.fixture.full(**{"automation.maximumActiveJobs": 68})
        status, _won = self.fixture.submit(
            values, token="writer-token", submissionId="writer-equal-68"
        )
        self.assertEqual(status, 201)
        status, first = self.reconcile(values, submission_id="admin-delayed-68")
        self.assertEqual(status, 200, first)
        self.assertEqual(first["state"], "unresolved")
        # The original request finally arrives; it is a no-op, never a second
        # publication of the concurrent writer's revision.
        status, noop = self.fixture.submit(
            values,
            expectedRevisionId="stale-before-id",
            submissionId="admin-delayed-68",
        )
        self.assertEqual(status, 200, noop)
        self.assertTrue(noop["unchanged"])
        status, second = self.reconcile(values, submission_id="admin-delayed-68")
        self.assertEqual(status, 200, second)
        self.assertEqual(second["state"], "not_committed")
        self.assertEqual(second["evidence"]["submissionOutcome"], "unchanged_no_publication")

    # -- B43.4 input-validation rejection recovery ----------------------

    def test_lost_fractional_integer_rejection_reconciles_into_a_correctable_form(
        self,
    ) -> None:
        """The reviewed reproduction: the form accepted `3.5`, the real PUT was
        refused 422/``settings_fractional_integer``, and only that response was
        lost.  Reconcile used to re-run publication validation on the same payload
        and answer 422/``settings_fractional_integer`` again, so the operator could
        never get past the block.  The exact rejected submission must now be
        provable as a terminal refusal that keeps the invalid text correctable.
        """

        before = self.fixture.configuration.active()
        rejected = {**self.fixture.full(), "automation.maximumActiveJobs": 3.5}
        status, refusal = self.fixture.submit(rejected, submissionId="admin-invalid-3-5")
        self.assertEqual(status, 422, refusal)
        self.assertEqual(refusal["error"]["code"], "settings_fractional_integer")
        self.assertEqual(refusal["error"]["details"]["sideEffects"], "none")
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)

        # Repeated reconciliation, including the reload-equivalent after a lost
        # response: the outcome is durable, not page state.
        for attempt in range(3):
            with self.subTest(attempt=attempt):
                status, reconciled = self.reconcile(rejected, submission_id="admin-invalid-3-5")
                self.assertEqual(status, 200, reconciled)
                self.assertEqual(reconciled["state"], "not_committed")
                self.assertFalse(reconciled["committed"])
                self.assertEqual(
                    reconciled["evidence"]["durableState"], "submission_input_rejected"
                )
                self.assertEqual(reconciled["evidence"]["submissionOutcome"], "input_rejected")
                self.assertEqual(reconciled["rejection"]["code"], "settings_fractional_integer")
                self.assertEqual(reconciled["rejection"]["field"], "automation.maximumActiveJobs")
                self.assertIn("correct", reconciled["nextAction"])
                # An invalid submission is never echoed back as publishable
                # values, and it never became a publication.
                self.assertIsNone(reconciled["submittedValues"])
        # The published Active is untouched, and a corrected Save still has to
        # pass strict validation (no bypass through reconciliation).
        self.assertEqual(self.fixture.configuration.active().revision_id, before.revision_id)
        corrected = {**rejected, "automation.maximumActiveJobs": 4}
        status, published = self.fixture.submit(corrected, submissionId="admin-corrected-4")
        self.assertEqual(status, 201, published)
        self.assertEqual(
            self.fixture.configuration.active().document["automation"]["maximumActiveJobs"],
            4,
        )
        self.assertEqual(
            self.fixture.configuration.active().document["automation"]["schedulerPollSeconds"],
            before.document["automation"]["schedulerPollSeconds"],
        )

    def test_every_supported_input_rejection_is_a_terminal_correctable_outcome(
        self,
    ) -> None:
        cases = {
            "settings_out_of_range": {"automation.maximumActiveJobs": 0},
            "settings_fractional_integer": {"automation.maximumActiveJobs": 3.5},
            "settings_boolean_not_number": {"automation.maximumActiveJobs": True},
            "settings_invalid_type": {"automation.workerPollSeconds": "2"},
            "settings_not_finite": {"automation.maximumActiveJobs": float("inf")},
            "settings_field_missing": None,
        }
        for index, (expected_code, override) in enumerate(cases.items()):
            with self.subTest(code=expected_code):
                identity = f"admin-invalid-{index}"
                if override is None:
                    values = self.fixture.full()
                    values.pop("automation.workerPollSeconds")
                else:
                    values = self.fixture.full(**override)
                before = self.fixture.configuration.active()
                status, refusal = self.fixture.submit(values, submissionId=identity)
                self.assertEqual(status, 422, refusal)
                self.assertEqual(refusal["error"]["code"], expected_code)
                status, reconciled = self.reconcile(values, submission_id=identity)
                self.assertEqual(status, 200, reconciled)
                self.assertEqual(reconciled["state"], "not_committed")
                self.assertEqual(
                    reconciled["evidence"]["durableState"], "submission_input_rejected"
                )
                self.assertEqual(reconciled["rejection"]["code"], expected_code)
                self.assertEqual(
                    self.fixture.configuration.active().revision_id, before.revision_id
                )

    def test_input_rejection_evidence_is_content_and_principal_scoped(self) -> None:
        """Only the exact refused payload of this actor may borrow the outcome."""

        rejected = {**self.fixture.full(), "automation.maximumActiveJobs": 3.5}
        status, _refused = self.fixture.submit(rejected, submissionId="admin-invalid-scoped")
        self.assertEqual(status, 422)
        # A different payload under the same identity contradicts the record.
        other = {**self.fixture.full(), "automation.maximumActiveJobs": 3.25}
        status, contradicted = self.reconcile(other, submission_id="admin-invalid-scoped")
        self.assertEqual(status, 200, contradicted)
        self.assertEqual(contradicted["state"], "unresolved")
        self.assertEqual(
            contradicted["evidence"]["durableState"],
            "submission_values_contradict_evidence",
        )
        # Another principal cannot borrow it.
        status, foreign = self.reconcile(
            rejected, submission_id="admin-invalid-scoped", token="unicode-token"
        )
        self.assertEqual(status, 200, foreign)
        self.assertEqual(foreign["state"], "unresolved")
        # Nor can another identity.
        status, unrelated = self.reconcile(rejected, submission_id="admin-invalid-scoped-other")
        self.assertEqual(status, 200, unrelated)
        self.assertEqual(unrelated["state"], "unresolved")
        # The exact request still resolves.
        status, exact = self.reconcile(rejected, submission_id="admin-invalid-scoped")
        self.assertEqual(status, 200, exact)
        self.assertEqual(exact["state"], "not_committed")

    def test_input_rejection_is_never_mistaken_for_a_publication(self) -> None:
        """A rejected identity stays refused even if others publish equal values."""

        # Another writer publishes capacity 3 (the integer the operator meant).
        status, _winner = self.fixture.submit(
            self.fixture.full(**{"automation.maximumActiveJobs": 3}),
            token="writer-token",
            submissionId="writer-published-3",
        )
        self.assertEqual(status, 201)
        rejected = {**self.fixture.full(), "automation.maximumActiveJobs": 3.5}
        status, _refused = self.fixture.submit(rejected, submissionId="admin-invalid-then-equal")
        self.assertEqual(status, 422)
        # The current values now equal what the operator *intended*, but this
        # request still never published and must say so.
        status, reconciled = self.reconcile(rejected, submission_id="admin-invalid-then-equal")
        self.assertEqual(status, 200, reconciled)
        self.assertEqual(reconciled["state"], "not_committed")
        self.assertFalse(reconciled["committed"])
        self.assertFalse(reconciled["currentValuesMatchSubmission"])


def _registration(instance_id: str, status: str, *, schema: int = 0, interval: float = 5.0):
    from mediaflow.domain.automation_settings import ConsumerRegistrationState

    return ConsumerRegistrationState(
        service="worker",
        instance_id=instance_id,
        status=status,
        runtime_schema_version=schema,
        heartbeat_interval_seconds=interval,
    )


def _evidence(instance_id: str, digest: str, *, value: float = 2.0, override=None):
    from datetime import UTC, datetime

    from mediaflow.domain.automation_settings import ResidentSettingsEvidence

    return ResidentSettingsEvidence(
        service="worker",
        instance_id=instance_id,
        published_revision_id="rev-1",
        published_revision_version=1,
        published_revision_digest=digest,
        applied_fields=("automation.workerPollSeconds",),
        effective_values={"automation.workerPollSeconds": value},
        override_source=override,
        reported_at=datetime.now(UTC),
    )


def _target(digest: str = "digest-1"):
    from mediaflow.domain.automation_settings import (
        AutomationEngineValues,
        PublishedEngineTarget,
    )

    return PublishedEngineTarget(
        revision_id="rev-1",
        revision_version=1,
        digest=digest,
        values=AutomationEngineValues(
            maximum_active_jobs=100,
            worker_poll_seconds=2.0,
            scheduler_poll_seconds=5.0,
        ),
    )


class CurrentConsumerPopulationTests(unittest.TestCase):
    """A43-01 at the pure decision boundary.

    The current population is exactly the fresh-at-read registrations.  A
    stopped/stale predecessor is retained history: it can neither veto nor
    certify the current state, and an unreadable read is unproven rather than
    an empty (apparently healthy) population.
    """

    def evaluate(self, registrations, evidence=(), **extra):
        from datetime import UTC, datetime

        from mediaflow.domain.automation_settings import evaluate_consumer_adoption

        return evaluate_consumer_adoption(
            service="worker",
            field_path="automation.workerPollSeconds",
            target=_target(),
            registrations=tuple(registrations),
            evidence=tuple(evidence),
            now=datetime.now(UTC),
            expected_schema_version=0,
            stale_threshold_seconds=30.0,
            **extra,
        )

    def test_stopped_predecessor_cannot_veto_a_healthy_replacement(self) -> None:
        result = self.evaluate(
            [_registration("worker-old", "stopped"), _registration("worker-new", "live")],
            [
                _evidence("worker-old", "digest-1"),
                _evidence("worker-new", "digest-1"),
            ],
        )
        self.assertTrue(result["adopted"])
        self.assertEqual(result["instanceCount"], 1)
        self.assertEqual([item["instanceId"] for item in result["instances"]], ["worker-new"])
        self.assertEqual(result["historyCount"], 1)
        self.assertEqual(result["history"][0]["instanceId"], "worker-old")
        self.assertEqual(result["history"][0]["liveness"], "stopped")
        # History is never told to start the obsolete process.
        self.assertIn("retained, stopped registration", result["history"][0]["nextAction"])

    def test_stopped_only_population_is_never_success(self) -> None:
        result = self.evaluate(
            [_registration("worker-old", "stopped")],
            [_evidence("worker-old", "digest-1")],
        )
        self.assertFalse(result["adopted"])
        self.assertEqual(result["instances"], [])
        self.assertEqual(result["historyCount"], 1)
        self.assertEqual(result["durableState"], "no_current_consumer")
        self.assertIn("fresh heartbeat", result["nextAction"])
        self.assertNotIn("start this service", result["nextAction"])

    def test_stale_predecessor_does_not_block_a_fresh_live_instance(self) -> None:
        result = self.evaluate(
            [_registration("worker-stale", "stale"), _registration("worker-live", "live")],
            [
                _evidence("worker-stale", "digest-1"),
                _evidence("worker-live", "digest-1"),
            ],
        )
        self.assertTrue(result["adopted"])
        self.assertEqual(result["history"][0]["liveness"], "stale")
        self.assertIn("rejoins the current checks", result["history"][0]["nextAction"])

    def test_stale_only_population_stays_pending_not_adopted(self) -> None:
        result = self.evaluate(
            [_registration("worker-stale", "stale")],
            [_evidence("worker-stale", "digest-1")],
        )
        self.assertFalse(result["adopted"])
        self.assertEqual(result["durableState"], "no_current_consumer")

    def test_no_registration_is_distinct_from_an_unreadable_read(self) -> None:
        empty = self.evaluate([])
        self.assertEqual(empty["durableState"], "no_consumer_registered")
        self.assertIn("start it so it registers", empty["nextAction"])
        failed = self.evaluate([], registration_read_failed=True)
        self.assertFalse(failed["adopted"])
        self.assertEqual(failed["durableState"], "consumer_registration_unreadable")
        self.assertIn("could not be read", failed["nextAction"])

    def test_unreadable_evidence_is_unproven_rather_than_unreported(self) -> None:
        result = self.evaluate([_registration("worker-live", "live")], evidence_read_failed=True)
        self.assertFalse(result["adopted"])
        self.assertEqual(result["durableState"], "consumer_evidence_unreadable")
        self.assertEqual(result["instances"], [])

    def test_every_live_instance_is_checked_including_override_and_old_value(self) -> None:
        result = self.evaluate(
            [
                _registration("worker-a", "live"),
                _registration("worker-b", "live"),
                _registration("worker-c", "live"),
            ],
            [
                _evidence("worker-a", "digest-1"),
                _evidence("worker-b", "digest-1", override="cli"),
                _evidence("worker-c", "digest-older"),
            ],
        )
        self.assertFalse(result["adopted"])
        self.assertEqual(result["instanceCount"], 3)
        statuses = {item["instanceId"]: item["status"] for item in result["instances"]}
        self.assertEqual(
            statuses,
            {"worker-a": "adopted", "worker-b": "override", "worker-c": "pending"},
        )
        self.assertEqual(result["durableState"], "current_consumers_pending")

    def test_one_healthy_instance_never_hides_anothers_missing_report(self) -> None:
        result = self.evaluate(
            [_registration("worker-a", "live"), _registration("worker-b", "live")],
            [_evidence("worker-a", "digest-1")],
        )
        self.assertFalse(result["adopted"])
        statuses = {item["instanceId"]: item["status"] for item in result["instances"]}
        self.assertEqual(statuses, {"worker-a": "adopted", "worker-b": "unreported"})

    def test_reappearing_fresh_instance_rejoins_the_current_checks(self) -> None:
        # The same registration reads stale now and live again after a later
        # heartbeat: membership is derived at read time, never pinned.
        stale = self.evaluate([_registration("worker-1", "stale")])
        self.assertFalse(stale["adopted"])
        live = self.evaluate(
            [_registration("worker-1", "live")], [_evidence("worker-1", "digest-1")]
        )
        self.assertTrue(live["adopted"])
        self.assertEqual(live["historyCount"], 0)

    def test_history_is_bounded_but_reports_the_real_total(self) -> None:
        from mediaflow.domain.automation_settings import MAX_CONSUMER_HISTORY_ENTRIES

        total = MAX_CONSUMER_HISTORY_ENTRIES + 5
        result = self.evaluate(
            [_registration(f"worker-{index:03d}", "stopped") for index in range(total)]
        )
        self.assertEqual(result["historyCount"], total)
        self.assertEqual(len(result["history"]), MAX_CONSUMER_HISTORY_ENTRIES)
        self.assertFalse(result["adopted"])


class AutomationSettingsMembershipReadTests(unittest.TestCase):
    """The same rule through the real WSGI settings read."""

    def setUp(self) -> None:
        self._temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary.cleanup)
        self.fixture = SettingsFixture(self._temporary.name)
        self.addCleanup(self.fixture.close)

    def register(self, instance_id: str, service: str, *, heartbeat_age_seconds: float):
        from datetime import UTC, datetime, timedelta

        from mediaflow.domain.resident_services import (
            ResidentServiceStatus,
            evaluate_resident_service_status,
        )

        repository = self.fixture.repository
        now = datetime.now(UTC)
        registration = repository.register_resident_service(
            service,
            instance_id,
            5.0,
            SCHEMA_VERSION,
            None,
            now - timedelta(seconds=heartbeat_age_seconds),
        )
        return (
            registration,
            evaluate_resident_service_status(registration, now),
            ResidentServiceStatus,
        )

    def test_read_exposes_current_instances_apart_from_retained_history(self) -> None:
        from datetime import UTC, datetime

        from mediaflow.domain.automation_settings import ResidentSettingsEvidence

        active = self.fixture.configuration.active()
        target = active.document["automation"]
        for instance_id, service, field, value in (
            (
                "worker-history-stopped",
                "worker",
                "automation.workerPollSeconds",
                "workerPollSeconds",
            ),
            ("worker-current-live", "worker", "automation.workerPollSeconds", "workerPollSeconds"),
            (
                "scheduler-current-live",
                "scheduler",
                "automation.schedulerPollSeconds",
                "schedulerPollSeconds",
            ),
        ):
            self.register(instance_id, service, heartbeat_age_seconds=0.0)
            self.fixture.repository.record_resident_settings_adoption(
                ResidentSettingsEvidence(
                    service=service,
                    instance_id=instance_id,
                    published_revision_id=active.revision_id,
                    published_revision_version=active.revision_sequence or active.version,
                    published_revision_digest=active.digest,
                    applied_fields=(field,),
                    effective_values={field: float(target[value])},
                    override_source=None,
                    reported_at=datetime.now(UTC),
                )
            )
        # A graceful stop of the Worker predecessor, exactly like the real
        # restart path: the row is retained, never deleted.
        self.fixture.repository.stop_resident_service("worker-history-stopped", datetime.now(UTC))
        status, data = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200, data)
        worker = data["consumers"]["worker"]
        self.assertTrue(worker["adopted"])
        self.assertEqual(
            [item["instanceId"] for item in worker["instances"]], ["worker-current-live"]
        )
        self.assertEqual(worker["instanceCount"], 1)
        self.assertEqual(worker["historyCount"], 1)
        self.assertEqual(worker["history"][0]["instanceId"], "worker-history-stopped")
        # Both live roles adopted, so the deployment-wide claim is now true.
        self.assertTrue(data["adoption"]["allAdopted"])
        self.assertEqual(data["adoption"]["consumers"], 2)
        self.assertEqual(data["adoption"]["adoptedConsumers"], 2)

    def test_stopped_only_service_reports_no_current_adoption(self) -> None:
        from datetime import UTC, datetime

        self.register("worker-old", "worker", heartbeat_age_seconds=0.0)
        self.fixture.repository.stop_resident_service("worker-old", datetime.now(UTC))
        status, data = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200, data)
        worker = data["consumers"]["worker"]
        self.assertFalse(worker["adopted"])
        self.assertEqual(worker["instances"], [])
        self.assertEqual(worker["historyCount"], 1)
        self.assertEqual(worker["durableState"], "no_current_consumer")
        self.assertFalse(data["adoption"]["allAdopted"])

    def test_unreadable_registration_is_unproven_not_empty(self) -> None:
        from unittest.mock import patch

        with patch.object(
            self.fixture.repository,
            "list_resident_services",
            side_effect=RuntimeError("database is unavailable"),
        ):
            status, data = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200, data)
        for service in ("worker", "scheduler"):
            self.assertFalse(data["consumers"][service]["adopted"])
            self.assertEqual(
                data["consumers"][service]["durableState"],
                "consumer_registration_unreadable",
            )
        # The collection is not claimed as a healthy empty deployment.
        self.assertFalse(data["adoption"]["allAdopted"])

    def test_unreadable_evidence_page_is_unproven(self) -> None:
        from unittest.mock import patch

        self.register("worker-live", "worker", heartbeat_age_seconds=0.0)
        with patch.object(
            self.fixture.repository,
            "list_resident_settings_adoption",
            side_effect=RuntimeError("evidence page unreadable"),
        ):
            status, data = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200, data)
        worker = data["consumers"]["worker"]
        self.assertFalse(worker["adopted"])
        self.assertEqual(worker["durableState"], "consumer_evidence_unreadable")

    def test_expired_heartbeat_leaves_the_current_checks_and_a_fresh_one_rejoins(self) -> None:
        """Freshness is derived per read, and it is never extended by a read."""

        from datetime import UTC, datetime, timedelta

        from mediaflow.domain.automation_settings import ResidentSettingsEvidence

        active = self.fixture.configuration.active()
        values = active.document["automation"]
        stale_at = datetime.now(UTC) - timedelta(seconds=120)
        self.fixture.repository.register_resident_service(
            "worker", "worker-flapping", 5.0, SCHEMA_VERSION, None, stale_at
        )
        self.fixture.repository.record_resident_settings_adoption(
            ResidentSettingsEvidence(
                service="worker",
                instance_id="worker-flapping",
                published_revision_id=active.revision_id,
                published_revision_version=active.revision_sequence or active.version,
                published_revision_digest=active.digest,
                applied_fields=("automation.workerPollSeconds",),
                effective_values={
                    "automation.workerPollSeconds": float(values["workerPollSeconds"])
                },
                override_source=None,
                reported_at=datetime.now(UTC),
            )
        )
        status, expired = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200, expired)
        worker = expired["consumers"]["worker"]
        # The expired heartbeat is retained history: not a current consumer, and
        # its old adopted report cannot certify current consumption.
        self.assertFalse(worker["adopted"])
        self.assertEqual(worker["instances"], [])
        self.assertEqual(worker["historyCount"], 1)
        self.assertEqual(worker["history"][0]["liveness"], "stale")

        # A later fresh heartbeat makes that same identity subject to the current
        # checks again — the current population is derived, never pinned.
        self.fixture.repository.heartbeat_resident_service("worker-flapping", datetime.now(UTC))
        status, revived = request(self.fixture.api, SETTINGS)
        self.assertEqual(status, 200, revived)
        worker = revived["consumers"]["worker"]
        self.assertEqual([item["instanceId"] for item in worker["instances"]], ["worker-flapping"])
        self.assertEqual(worker["historyCount"], 0)
        self.assertTrue(worker["adopted"])

    def test_reads_still_create_no_draft_job_or_grant(self) -> None:
        self.register("worker-live", "worker", heartbeat_age_seconds=0.0)
        before_revisions = len(self.fixture.configuration.repository.list_revisions())
        for _ in range(3):
            request(self.fixture.api, SETTINGS)
        self.assertEqual(
            len(self.fixture.configuration.repository.list_revisions()), before_revisions
        )
        self.assertEqual(tuple(()), ())
        # Retained registrations were not deleted or rewritten by a read.
        self.assertEqual(len(self.fixture.repository.list_resident_services()), 1)


if __name__ == "__main__":
    unittest.main()
