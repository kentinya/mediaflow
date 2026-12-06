from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.classification import ClassificationEngine
from mediaflow.application.configuration_snapshot import (
    _business_capability_status,
    build_first_setup_starter_document,
)
from mediaflow.application.naming import NamingEngine
from mediaflow.application.policies import RecognitionTypePolicyResolver
from mediaflow.application.strategy_test import strategy_runner_from_configuration
from mediaflow.domain.classification import ClassificationContext
from mediaflow.domain.configuration_input import reject_retired_configuration_input
from mediaflow.domain.duplicates import HashMode
from mediaflow.domain.metadata import MediaIdentity, MediaType
from mediaflow.domain.naming import NamingContext
from mediaflow.domain.notification import NotificationEventType
from mediaflow.domain.organizer import OrganizeOperationType
from mediaflow.domain.parser import ParseResult
from mediaflow.domain.recognition import RecognitionStatus
from mediaflow.infrastructure.openlist_storage import OpenListStorage
from mediaflow.infrastructure.runtime_configuration import (
    load_managed_runtime_configuration,
    load_management_bootstrap,
    load_runtime_configuration,
)


class RuntimeStrategyConfigurationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))

    def test_first_setup_starter_is_an_explicit_empty_runtime(self) -> None:
        bootstrap = load_management_bootstrap(
            {
                "persistence": {"databasePath": "/tmp/mediaflow.sqlite3"},
                "api": {
                    "principals": [{"id": "admin", "tokenEnv": "MF_TOKEN", "roles": ["admin"]}]
                },
            }
        )
        starter = build_first_setup_starter_document(bootstrap)
        runtime = load_managed_runtime_configuration(
            starter, bootstrap_database_path="/tmp/mediaflow.sqlite3"
        )
        self.assertEqual(runtime.strategy.recognition_types, ())
        self.assertEqual(runtime.strategy.recognition_type_policies, ())
        self.assertEqual(runtime.strategy.metadata_policies, ())
        self.assertEqual(runtime.storage_definitions, ())
        self.assertEqual(runtime.resource_libraries, ())
        self.assertEqual(runtime.media_libraries, ())
        self.assertNotIn("staleJobAgeSeconds", starter["automation"])

    def test_empty_collections_still_require_array_shape(self) -> None:
        invalid = copy.deepcopy(self.document)
        invalid["recognitionConfigurations"] = {}
        with self.assertRaises(ValueError):
            load_runtime_configuration(invalid)

    def test_notification_capability_reads_legacy_nested_webhooks(self) -> None:
        status = _business_capability_status(self.document)
        self.assertEqual(status["items"]["notification"]["state"], "CONFIGURED")

    def test_configuration_alone_controls_naming_classification_and_operation(self) -> None:
        naming = next(item for item in self.document["namingPolicies"] if item["id"] == "A")
        naming["directoryTemplate"] = "{title} [{provider}-{provider_id}]"
        classification = next(
            item for item in self.document["classificationPolicies"] if item["id"] == "A"
        )
        classification["rules"][0]["result"]["path"] = ["动漫"]
        organize = next(item for item in self.document["organizePolicies"] if item["id"] == "A")
        organize["operation"] = "COPY"

        runtime = load_runtime_configuration(self.document)
        identity = MediaIdentity(
            "tmdb",
            "129",
            MediaType.MOVIE,
            "千与千寻",
            year=2001,
            genres=("Animation",),
            countries=("JP",),
        )
        parsed = ParseResult("千与千寻", year=2001, extension="mkv")
        type_c = next(item for item in runtime.strategy.recognition_types if item.type_id == "C")
        policy_a = next(item for item in runtime.strategy.naming_policies if item.policy_id == "A")
        named = NamingEngine().name(NamingContext("C", identity, parsed, extension="mkv"), policy_a)
        classification_a = next(
            item for item in runtime.strategy.classification_policies if item.policy_id == "A"
        )
        classified = ClassificationEngine().classify(
            ClassificationContext(type_c, identity, parsed, named), classification_a
        )
        resolved = RecognitionTypePolicyResolver(
            runtime.strategy.recognition_type_policies,
            metadata_policies={item.policy_id: item for item in runtime.strategy.metadata_policies},
            naming_policies={item.policy_id: item for item in runtime.strategy.naming_policies},
            classification_policies={
                item.policy_id: item for item in runtime.strategy.classification_policies
            },
        ).resolve(type_c)

        self.assertEqual(named.directory, "千与千寻 [tmdb-129]")
        self.assertEqual(classified.relative_path, "动漫")
        self.assertEqual(resolved.recognition_type.type_id, "C")
        self.assertEqual(resolved.metadata_policy_id, "C")
        self.assertEqual(resolved.naming_policy_id, "A")
        self.assertEqual(resolved.classification_policy_id, "A")
        type_policy_c = next(
            item
            for item in runtime.strategy.recognition_type_policies
            if item.recognition_type.type_id == "C"
        )
        self.assertEqual(type_policy_c.organize_policy.operation, OrganizeOperationType.COPY)

    def test_configuration_order_priority_scores_and_stop(self) -> None:
        a, b, c = self.document["recognitionConfigurations"]
        b["matches"] = []
        always = {"operator": "always"}
        a["matches"] = [
            {"id": "z", "condition": always, "priority": 4, "score": 2},
            {"id": "a", "condition": always, "priority": 4, "score": 1},
        ]
        c["matches"] = [{"id": "z", "condition": always, "priority": 4, "score": 3}]

        def recognize():
            runtime = load_runtime_configuration(self.document)
            return (
                strategy_runner_from_configuration(runtime.strategy).run_path("One.mkv").recognition
            )

        self.assertEqual(recognize().status, RecognitionStatus.AMBIGUOUS)
        c["matches"][0]["score"] = 4
        self.assertEqual(recognize().recognition_type_id, "C")
        a["matches"][0]["stopOnMatch"] = True
        for configurations in ([a, b, c], [c, b, a]):
            self.document["recognitionConfigurations"] = configurations
            with self.subTest(order=[item["id"] for item in configurations]):
                stopped = recognize()
                self.assertEqual(stopped.recognition_type_id, "A")
                self.assertEqual([match.rule_id for match in stopped.matched_rules], ["z"])
        a["matches"][0]["stopOnMatch"] = False
        a["matches"][0]["priority"] = 5
        self.assertEqual(recognize().recognition_type_id, "A")
        a["matches"] = []
        c["enabled"] = False
        c.pop("metadataPolicy")
        self.assertEqual(recognize().status, RecognitionStatus.UNRECOGNIZED)

    def test_same_priority_compares_the_next_enabled_group_of_each_configuration(self) -> None:
        a, b, c = self.document["recognitionConfigurations"]
        always = {"condition": {"operator": "always"}, "priority": 4}
        a["matches"] = [
            {**always, "id": "zz-disabled", "enabled": False},
            {**always, "id": "first"},
            {**always, "id": "z"},
            {**always, "id": "earlier-id"},
        ]
        b["matches"] = []
        c["matches"] = [{**always, "id": "middle", "stopOnMatch": True, "score": 3}]

        runtime = load_runtime_configuration(self.document)
        result = strategy_runner_from_configuration(runtime.strategy).run_path("One.mkv")
        self.assertEqual(result.recognition.recognition_type_id, "C")
        self.assertEqual(
            [match.rule_id for match in result.recognition.matched_rules], ["first", "middle"]
        )

    def test_validation_fails_fast_for_invalid_catalogs(self) -> None:
        cases = []
        missing = copy.deepcopy(self.document)
        missing["recognitionConfigurations"][0]["namingPolicy"] = "missing"
        cases.append(missing)
        duplicate = copy.deepcopy(self.document)
        duplicate["organizePolicies"].append(copy.deepcopy(duplicate["organizePolicies"][0]))
        cases.append(duplicate)
        template = copy.deepcopy(self.document)
        template["namingPolicies"][0]["directoryTemplate"] = "{unsupported}"
        cases.append(template)
        unsafe = copy.deepcopy(self.document)
        unsafe["classificationPolicies"][0]["rules"][0]["result"]["path"] = [".."]
        cases.append(unsafe)
        operation = copy.deepcopy(self.document)
        operation["organizePolicies"][0]["operation"] = "TELEPORT"
        cases.append(operation)
        unknown_hash = copy.deepcopy(self.document)
        unknown_hash["organizePolicies"][0]["duplicateDetection"] = {
            "mode": "fast",
            "unknown": 1,
        }
        cases.append(unknown_hash)
        invalid_hash_mode = copy.deepcopy(self.document)
        invalid_hash_mode["organizePolicies"][0]["duplicateDetection"] = {"mode": "magic"}
        cases.append(invalid_hash_mode)
        boolean_hash_limit = copy.deepcopy(self.document)
        boolean_hash_limit["organizePolicies"][0]["duplicateDetection"] = {
            "mode": "full",
            "chunkSize": True,
        }
        cases.append(boolean_hash_limit)
        for document in cases:
            with self.subTest(document=document), self.assertRaises((ValueError, LookupError)):
                load_runtime_configuration(document)

    def test_duplicate_detection_configuration_is_external_and_defaults_to_none(self) -> None:
        runtime = load_runtime_configuration(self.document)
        default = runtime.strategy.organize_policies[0].duplicate_detection
        self.assertEqual(default.mode, HashMode.NONE)

        document = copy.deepcopy(self.document)
        document["organizePolicies"][0]["duplicateDetection"] = {
            "mode": "fast",
            "fastSampleBytes": 4096,
            "fullMaxFileSize": 8192,
            "chunkSize": 1024,
        }
        configured = load_runtime_configuration(document).strategy.organize_policies[0]
        self.assertEqual(configured.duplicate_detection.mode, HashMode.FAST)
        self.assertEqual(configured.duplicate_detection.fast_sample_bytes, 4096)
        self.assertEqual(configured.duplicate_detection.full_max_file_size, 8192)
        self.assertEqual(configured.duplicate_detection.chunk_size, 1024)

    def test_rollback_configuration_is_external_and_defaults_disabled(self) -> None:
        runtime = load_runtime_configuration(self.document)
        self.assertFalse(runtime.strategy.organize_policies[0].rollback.enabled)
        self.assertTrue(runtime.strategy.organize_policies[0].rollback.cleanup_created_directories)

        document = copy.deepcopy(self.document)
        document["organizePolicies"][0]["rollback"] = {
            "enabled": True,
            "cleanupCreatedDirectories": False,
        }
        configured = load_runtime_configuration(document).strategy.organize_policies[0]
        self.assertTrue(configured.rollback.enabled)
        self.assertFalse(configured.rollback.cleanup_created_directories)

        for invalid in (
            {"enabled": "yes"},
            {"cleanupCreatedDirectories": 1},
            {"enabled": True, "unknown": False},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                document = copy.deepcopy(self.document)
                document["organizePolicies"][0]["rollback"] = invalid
                load_runtime_configuration(document)

    def test_sample_configuration_loads_through_the_current_entry(self) -> None:
        """The repository sample stays valid through the current loading entry.

        This is the source gate that replaced the retired ``config validate"
        command: the exact loader every service uses judges the shipped sample,
        and validation performs no Storage mutation and creates no file.
        """

        document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "mediaflow.json")
            path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
            before = sorted(item.name for item in Path(directory).iterdir())
            runtime = load_runtime_configuration(document)
            strategy = runtime.strategy
            self.assertGreater(len(strategy.recognition_rules), 0)
            self.assertGreater(len(strategy.recognition_type_policies), 0)
            self.assertGreater(len(strategy.metadata_policies), 0)
            self.assertGreater(len(strategy.naming_policies), 0)
            self.assertGreater(len(strategy.classification_policies), 0)
            self.assertGreater(len(strategy.organize_policies), 0)
            self.assertEqual(
                sorted(item.name for item in Path(directory).iterdir()),
                before,
            )

    def test_malformed_configuration_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "JSON object"):
            load_runtime_configuration([])

    def test_resource_library_display_root_is_optional_with_legacy_alias(self) -> None:
        document = copy.deepcopy(self.document)
        resource = document["resourceLibraries"][0]
        resource.pop("displayRootPath", None)
        resource.pop("rootPath", None)
        runtime = load_runtime_configuration(document)
        self.assertEqual(runtime.resource_display_roots, ())
        self.assertEqual(runtime.resource_libraries[0].root_path, "Media")

        resource["rootPath"] = "/legacy/display/path"
        runtime = load_runtime_configuration(document)
        self.assertEqual(runtime.resource_display_roots, (("source", "/legacy/display/path"),))

    def test_openlist_storage_uses_environment_owned_token(self) -> None:
        document = copy.deepcopy(self.document)
        document["storages"][0] = {
            "id": "source-storage",
            "name": "OpenList",
            "type": "openlist",
            "baseUrl": "https://openlist.example.test",
            "tokenEnv": "TEST_OPENLIST_TOKEN",
            "rootPath": "/Media",
            "readOnly": True,
        }
        runtime = load_runtime_configuration(document)
        with patch.dict("os.environ", {"TEST_OPENLIST_TOKEN": "secret-token"}):
            storages = runtime.create_storages({"media-target": object()})
        try:
            self.assertIsInstance(storages["source-storage"], OpenListStorage)
            self.assertNotIn("secret-token", repr(storages["source-storage"]))
        finally:
            storages["source-storage"].close()


class CurrentConfigurationInputTests(unittest.TestCase):
    """New submissions use one current spelling; historical bytes stay readable."""

    def setUp(self) -> None:
        self.document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))

    def test_accepted_nested_webhook_with_job_events_remains_consumable(self) -> None:
        """An accepted Active keeps its notification meaning after the upgrade.

        The previous version stored the Webhook under ``notifications`` with
        the then-current event names.  Re-reading those immutable bytes through
        the shared loader must not fail, and an unchanged object may still be
        carried through a later save; a changed object has to adopt the current
        names, which is what a new submission is judged by.
        """

        document = copy.deepcopy(self.document)
        webhook = document.pop("webhooks")[0]
        webhook["events"] = ["job.completed", "job.failed", "job.cancelled", "schedule.emitted"]
        document["notifications"]["webhooks"] = [webhook, {**webhook, "id": "legacy-task"}]
        document["notifications"]["webhooks"][1]["events"] = ["job.completed", "task.completed"]

        runtime = load_runtime_configuration(copy.deepcopy(document))
        self.assertEqual(
            runtime.webhooks[0].events,
            (
                NotificationEventType.TASK_COMPLETED,
                NotificationEventType.TASK_FAILED,
                NotificationEventType.TASK_CANCELLED,
                NotificationEventType.SCHEDULE_EMITTED,
            ),
        )
        self.assertEqual(runtime.webhooks[1].events, (NotificationEventType.TASK_COMPLETED,))

        accepted = copy.deepcopy(document)
        reject_retired_configuration_input(accepted, baseline=copy.deepcopy(accepted))
        changed = copy.deepcopy(accepted)
        changed["notifications"]["webhooks"][0]["events"] = [
            "job.completed",
            "task.completed",
        ]
        with self.assertRaisesRegex(ValueError, "notifications.webhooks is retired"):
            reject_retired_configuration_input(changed, baseline=accepted)

        root = copy.deepcopy(self.document)
        root["webhooks"][0]["events"] = ["job.completed", "schedule.emitted"]
        reject_retired_configuration_input(root, baseline=copy.deepcopy(root))
        root_changed = copy.deepcopy(root)
        root_changed["webhooks"][0]["enabled"] = True
        with self.assertRaisesRegex(ValueError, "retired job"):
            reject_retired_configuration_input(root_changed, baseline=root)

    def _reject(self, mutate) -> None:
        value = copy.deepcopy(self.document)
        mutate(value)
        with self.assertRaises(ValueError):
            reject_retired_configuration_input(value)

    def test_retired_spellings_are_rejected_without_wholesale_rewrite(self) -> None:
        cases = {
            "api token": lambda d: d["api"].update(tokenEnv="LEGACY_TOKEN"),
            "rootPath": lambda d: d["resourceLibraries"][0].update(rootPath="/media"),
            "nested definitions": lambda d: d.setdefault("automation", {}).update(
                taskDefinitions=[]
            ),
            "nested webhooks": lambda d: d["notifications"].update(webhooks=[]),
            "stale job age": lambda d: d["automation"].update(staleJobAgeSeconds=3600),
            "empty schedules": lambda d: d["automation"].update(schedules=[]),
            "storage options": lambda d: d["storages"][0].update(host="nas"),
            "metadata media type": lambda d: d["metadataPolicies"][0].update(mediaType="movie"),
            "organize overwrite": lambda d: d["organizePolicies"][0].update(overwrite=False),
            "legacy template": lambda d: d["namingPolicies"][0].update(
                movieDirectoryTemplate="{title}"
            ),
            "job event": lambda d: d["webhooks"][0].update(events=["job.completed"]),
        }
        for label, mutate in cases.items():
            with self.subTest(label=label):
                self._reject(mutate)

    def test_mixed_current_and_retired_fields_are_rejected(self) -> None:
        self._reject(
            lambda d: d["metadataPolicies"][0].update(mediaType="movie", mediaQueryType="movie")
        )
        self._reject(
            lambda d: d["organizePolicies"][0].update(conflictStrategy="manual", overwrite=True)
        )

    def test_runtime_rejects_retired_classification_outputs(self) -> None:
        for field, value in (
            ("library", "Movies"),
            ("category", "Movies"),
            ("mediaLibraryId", "movies"),
        ):
            with self.subTest(field=field):
                document = copy.deepcopy(self.document)
                document["classificationPolicies"][0]["rules"][0]["result"][field] = value
                with self.assertRaisesRegex(ValueError, "result.path"):
                    load_runtime_configuration(document)

    def test_unchanged_historical_object_can_be_carried_by_an_unrelated_edit(self) -> None:
        baseline = copy.deepcopy(self.document)
        baseline["automation"]["staleJobAgeSeconds"] = 3600
        candidate = copy.deepcopy(baseline)
        candidate["historyPath"] = ".mediaflow/changed.jsonl"
        reject_retired_configuration_input(candidate, baseline=baseline)

        changed = copy.deepcopy(baseline)
        changed["automation"]["staleJobAgeSeconds"] = 7200
        with self.assertRaises(ValueError):
            reject_retired_configuration_input(changed, baseline=baseline)


if __name__ == "__main__":
    unittest.main()
