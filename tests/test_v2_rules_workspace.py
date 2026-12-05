from __future__ import annotations

import copy
import io
import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote, unquote_to_bytes

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.infrastructure.sqlite_configuration_management import SQLiteConfigurationRepository
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.service_api import MediaFlowApi

ROUTE = "/api/operations/rules/inventory"
RECOGNITION_CONFIGURATIONS = "/api/operations/rules/recognition-configurations"


def request(api, *, token="viewer", method="GET", query="", route=ROUTE):
    statuses: list[str] = []
    environ = {
        "REQUEST_METHOD": method,
        # A WSGI server percent-decodes the URL and hands PATH_INFO over as
        # those bytes decoded with latin-1; the API restores the UTF-8 text so
        # a published non-ASCII ID addresses its own object.
        "PATH_INFO": unquote_to_bytes(route).decode("latin-1"),
        "QUERY_STRING": query,
        "CONTENT_LENGTH": "0",
        "wsgi.input": io.BytesIO(),
        "REMOTE_ADDR": "127.0.0.1",
        "HTTP_AUTHORIZATION": f"Bearer {token}",
    }
    body = b"".join(api(environ, lambda status, _headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(body)


class RulesWorkspaceJourneyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        document = json.loads(Path("config/strategy.example.json").read_text(encoding="utf-8"))
        document["persistence"]["databasePath"] = str(root / "runtime.sqlite3")
        document["storages"][0]["rootPath"] = str(root / "source")
        document["storages"][1]["rootPath"] = str(root / "target")
        self.configuration_repository = SQLiteConfigurationRepository(root / "config.sqlite3")
        self.configuration = ManagedConfigurationService(
            self.configuration_repository,
            bootstrap_database_path=str(root / "runtime.sqlite3"),
        )
        draft = self.configuration.import_draft(document, actor="bootstrap")
        validated = self.configuration.validate(draft.revision_id, actor="bootstrap")
        self.configuration.activate(
            validated.revision_id, expected_version=validated.version, actor="bootstrap"
        )
        self.runtime_repository = SQLiteTaskRepository(str(root / "runtime.sqlite3"))
        principals = (
            ResolvedApiPrincipal("viewer", "viewer", frozenset({ApiPermission.READ})),
            ResolvedApiPrincipal("none", "none", frozenset()),
        )
        self.api = MediaFlowApi(
            self.runtime_repository,
            principals=principals,
            configuration_service=self.configuration,
        )

    def tearDown(self) -> None:
        self.runtime_repository.close()
        self.configuration_repository.close()
        self.directory.cleanup()

    def test_exact_active_projection_is_complete_secret_free_and_preserves_identity(self) -> None:
        status, body = request(self.api)
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        self.assertEqual(
            set(body["sections"]),
            {
                "typeBindings",
                "recognitionTypes",
                "recognitionRules",
                "metadataPolicies",
                "namingPolicies",
                "classificationPolicies",
                "organizePolicies",
            },
        )
        binding_c = next(
            item for item in body["sections"]["typeBindings"] if item["id"] == "type-C"
        )
        self.assertEqual(binding_c["recognitionType"], "C")
        self.assertEqual(binding_c["policyReferences"]["namingPolicy"], "A")
        self.assertEqual(binding_c["policyReferences"]["classificationPolicy"], "A")
        encoded = json.dumps(body).lower()
        for forbidden in ("digest", "revisionid", "token", "password", "authorization", "audit"):
            self.assertNotIn(forbidden, encoded)

    def test_recognition_configuration_read_uses_one_active_and_never_writes(self) -> None:
        before = self.configuration.active()
        revisions = self.configuration_repository.list_revisions()
        tasks = self.runtime_repository.list_tasks()
        status, index = request(self.api, route=RECOGNITION_CONFIGURATIONS)
        self.assertEqual(status, 200)
        self.assertEqual([row["id"] for row in index["items"]], ["A", "B", "C"])
        self.assertEqual(set(index["items"][0]), {"id", "name", "enabled"})

        status, view = request(
            self.api, route=RECOGNITION_CONFIGURATIONS, query=f"id={quote('C', safe='')}"
        )
        self.assertEqual(status, 200)
        self.assertEqual(view["active"], index["active"])
        selected = view["object"]
        self.assertEqual((selected["id"], selected["name"]), ("C", "Special"))
        self.assertEqual(selected["policies"]["namingPolicy"]["id"], "A")
        self.assertEqual(selected["policies"]["classificationPolicy"]["id"], "A")
        expected_rule_ids = [
            rule["id"]
            for rule in before.document["recognitionRules"]
            if rule["outputRecognitionType"] == "C"
        ]
        self.assertTrue(expected_rule_ids)
        self.assertEqual([group["id"] for group in selected["matches"]], expected_rule_ids)
        self.assertEqual(selected["destination"]["state"], "available")
        self.assertEqual(selected["destination"]["library"]["id"], "movies")
        self.assertEqual(selected["destination"]["library"]["rootPath"], "Movies")
        for forbidden in ("storageid", "digest", "revisionid", "token", "password"):
            self.assertNotIn(forbidden, json.dumps(view).lower())

        self.assertEqual(request(self.api, route=RECOGNITION_CONFIGURATIONS, token="none")[0], 403)
        self.assertEqual(request(self.api, route=RECOGNITION_CONFIGURATIONS, method="POST")[0], 405)
        # A malformed detail address never reaches the projection: an unknown
        # key, a repeated value or a blank value is a bad request.
        for malformed in ("q=C", "id=C&rev=1", "id=C&id=A", "id="):
            self.assertEqual(
                request(self.api, route=RECOGNITION_CONFIGURATIONS, query=malformed)[0], 400
            )
        # An unknown but publishable identity is the ordinary not-found answer;
        # only an identity no published section can hold is a bad request.
        for unknown in ("unknown", "invalid!"):
            self.assertEqual(
                request(
                    self.api,
                    route=RECOGNITION_CONFIGURATIONS,
                    query=f"id={quote(unknown, safe='')}",
                )[0],
                404,
            )
        # A slash identity is not one object identity at all.
        self.assertEqual(
            request(
                self.api,
                route=RECOGNITION_CONFIGURATIONS,
                query=f"id={quote('bad/id', safe='')}",
            )[0],
            400,
        )
        after = self.configuration.active()
        self.assertEqual((after.revision_id, after.digest), (before.revision_id, before.digest))
        self.assertEqual(self.configuration_repository.list_revisions(), revisions)
        self.assertEqual(self.runtime_repository.list_tasks(), tasks)

    def test_recognition_view_preserves_special_identity_and_omits_unknown_condition_fields(
        self,
    ) -> None:
        def add_config(document):
            document["recognitionTypes"].append(
                {"id": "show.A+1", "name": "Another type", "enabled": True}
            )
            document["recognitionRules"].append(
                {
                    "id": "show.A+1-match",
                    "name": "Match",
                    "outputRecognitionType": "show.A+1",
                    "enabled": False,
                    "condition": {
                        "operator": "always",
                        "internal": {"note": "not-a-condition-field"},
                    },
                }
            )

        self._activate_document(add_config)
        status, view = request(
            self.api,
            route=RECOGNITION_CONFIGURATIONS,
            query=f"id={quote('show.A+1', safe='')}",
        )
        self.assertEqual(status, 200)
        detail = view["object"]
        self.assertEqual(detail["id"], "show.A+1")
        self.assertTrue(detail["enabled"])
        self.assertEqual(detail["bindingState"], "unbound")
        self.assertEqual(detail["destination"], {"state": "unconfigured", "library": None})
        self.assertEqual(detail["matches"][0]["condition"], {"operator": "always", "children": []})
        self.assertNotIn("not-a-condition-field", json.dumps(view))

    def test_published_non_ascii_and_punctuation_ids_stay_addressable(self) -> None:
        """Every ID the publication accepts is readable from the same list.

        A published configuration may name a RecognitionType ``特别篇`` or
        ``..``; a reader with its own narrower grammar would fail the whole
        inventory instead of showing the existing rows.
        """

        def rename_type(document):
            for item in document["recognitionTypes"]:
                if item["id"] == "C":
                    item["id"] = "特别篇"
            for item in document["recognitionRules"]:
                if item["outputRecognitionType"] == "C":
                    item["outputRecognitionType"] = "特别篇"
            for item in document["recognitionTypePolicies"]:
                if item["recognitionType"] == "C":
                    item["recognitionType"] = "特别篇"

        self._activate_document(rename_type)
        before = self.configuration.active()
        revisions = self.configuration_repository.list_revisions()
        status, index = request(self.api, route=RECOGNITION_CONFIGURATIONS)
        self.assertEqual(status, 200)
        self.assertEqual([row["id"] for row in index["items"]], ["A", "B", "特别篇"])
        status, view = request(
            self.api,
            route=RECOGNITION_CONFIGURATIONS,
            query=f"id={quote('特别篇', safe='')}",
        )
        self.assertEqual(status, 200)
        self.assertEqual(view["active"], index["active"])
        self.assertEqual((view["object"]["id"], view["object"]["name"]), ("特别篇", "Special"))
        self.assertEqual(view["object"]["policies"]["namingPolicy"]["id"], "A")
        self.assertEqual(view["object"]["destination"]["library"]["id"], "movies")
        # The exact punctuation form keeps working and an unknown ID is still
        # the ordinary not-found answer.
        for unknown in ("unknown", "invalid!"):
            self.assertEqual(
                request(
                    self.api,
                    route=RECOGNITION_CONFIGURATIONS,
                    query=f"id={quote(unknown, safe='')}",
                )[0],
                404,
            )
        after = self.configuration.active()
        self.assertEqual((after.revision_id, after.digest), (before.revision_id, before.digest))
        self.assertEqual(self.configuration_repository.list_revisions(), revisions)

    def test_every_published_identity_reads_its_own_object_through_one_query(self) -> None:
        """Every legal published identity addresses exactly its own object.

        The identities a browser would rewrite on its own (`..`), JSON-quote on
        its own (`"2026"`) or treat as data only if it never enters the path are
        read here exactly as the list row and `view` address name them. The
        detail read is a query value, so no segment normalization can address a
        neighbouring route.
        """

        published_ids = ("..", '"2026"', "特别篇", "show.A+1")

        def rename_types(document):
            renames = {"A": "..", "B": '"2026"', "C": "特别篇"}
            for item in document["recognitionTypes"]:
                if item["id"] in renames:
                    item["id"] = renames[item["id"]]
            for item in document["recognitionRules"]:
                if item["outputRecognitionType"] in renames:
                    item["outputRecognitionType"] = renames[item["outputRecognitionType"]]
            for item in document["recognitionTypePolicies"]:
                if item["recognitionType"] in renames:
                    item["recognitionType"] = renames[item["recognitionType"]]
            document["recognitionTypes"].append(
                {"id": "show.A+1", "name": "Punctuated", "description": "Punctuation only"}
            )
            document["recognitionTypePolicies"].append(
                {
                    "id": "type-punctuated",
                    "recognitionType": "show.A+1",
                    "metadataPolicy": "A",
                    "namingPolicy": "A",
                    "classificationPolicy": "A",
                    "organizePolicy": "A",
                }
            )

        self._activate_document(rename_types)
        before = self.configuration.active()
        revisions = self.configuration_repository.list_revisions()
        status, index = request(self.api, route=RECOGNITION_CONFIGURATIONS)
        self.assertEqual(status, 200)
        self.assertEqual([row["id"] for row in index["items"]], list(published_ids))
        for published_id in published_ids:
            status, view = request(
                self.api,
                route=RECOGNITION_CONFIGURATIONS,
                query=f"id={quote(published_id, safe='')}",
            )
            self.assertEqual(status, 200, published_id)
            self.assertEqual(view["active"], index["active"])
            self.assertEqual(view["object"]["id"], published_id)
        # ".." reads its own object, never a parent route and never the list.
        _, reserved = request(self.api, route=RECOGNITION_CONFIGURATIONS, query="id=..")
        self.assertEqual(
            (reserved["object"]["id"], reserved["object"]["name"]), ("..", "Normal Movie")
        )
        self.assertIn("object", reserved)
        _, quoted = request(self.api, route=RECOGNITION_CONFIGURATIONS, query="id=%222026%22")
        self.assertEqual((quoted["object"]["id"], quoted["object"]["name"]), ('"2026"', "TV"))
        self.assertEqual(quoted["object"]["policies"]["namingPolicy"]["id"], "B")
        self.assertEqual(quoted["object"]["destination"]["library"]["id"], "tv")
        after = self.configuration.active()
        self.assertEqual((after.revision_id, after.digest), (before.revision_id, before.digest))
        self.assertEqual(self.configuration_repository.list_revisions(), revisions)

    def test_an_identity_no_published_section_can_hold_is_a_bad_request(self) -> None:
        oversized = "y" * 65
        status, body = request(
            self.api,
            route=RECOGNITION_CONFIGURATIONS,
            query=f"id={quote(oversized, safe='')}",
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"]["code"], "rules_invalid_request")

    def test_reserved_punctuation_ids_read_back_exactly(self) -> None:
        def rename_type(document):
            for item in document["recognitionTypes"]:
                if item["id"] == "C":
                    item["id"] = ".."
            for item in document["recognitionRules"]:
                if item["outputRecognitionType"] == "C":
                    item["outputRecognitionType"] = ".."
            for item in document["recognitionTypePolicies"]:
                if item["recognitionType"] == "C":
                    item["recognitionType"] = ".."

        self._activate_document(rename_type)
        status, index = request(self.api, route=RECOGNITION_CONFIGURATIONS)
        self.assertEqual(status, 200)
        self.assertIn("..", [row["id"] for row in index["items"]])
        status, view = request(self.api, route=RECOGNITION_CONFIGURATIONS, query="id=..")
        self.assertEqual(status, 200)
        self.assertEqual(view["object"]["id"], "..")

    def test_read_does_not_pick_a_target_when_classification_can_use_two_libraries(self) -> None:
        def use_two_targets(document):
            document["classificationPolicies"][0]["rules"][0]["result"]["mediaLibraryId"] = "tv"

        self._activate_document(use_two_targets)
        status, view = request(self.api, route=RECOGNITION_CONFIGURATIONS, query="id=C")
        self.assertEqual(status, 200)
        self.assertEqual(view["object"]["destination"], {"state": "ambiguous", "library": None})

    def test_summaries_use_searchable_operator_language(self) -> None:
        status, body = request(self.api)
        self.assertEqual(status, 200)
        for family, items in body["sections"].items():
            for item in items:
                summary = item["summary"]
                self.assertIsInstance(summary, str)
                for english in (
                    "priority ",
                    "score ",
                    "templates",
                    "classification rules",
                    "conflict ",
                    "Metadata:",
                    "Naming:",
                    "Classification:",
                    "Organize:",
                ):
                    self.assertNotIn(english, summary, (family, item["id"], summary))
        # The same stored summary is part of the searchable text, so an
        # operator-facing Chinese phrase reaches the real rows.
        status, chinese = request(self.api, query=f"q={quote('元数据')}")
        self.assertEqual(status, 200)
        self.assertGreater(
            len(chinese["sections"]["typeBindings"]),
            0,
            "type-binding summaries should be searchable in Chinese",
        )
        status, chinese = request(self.api, query=f"q={quote('条分类规则')}")
        self.assertEqual(status, 200)
        self.assertEqual(
            len(chinese["sections"]["classificationPolicies"]),
            len(body["sections"]["classificationPolicies"]),
        )

    def test_search_filter_queries_are_allowlisted_and_reads_have_no_configuration_side_effect(
        self,
    ) -> None:
        before = self.configuration.active()
        status, body = request(
            self.api,
            query="family=recognitionTypes&q=Special&enabled=true",
        )
        self.assertEqual(status, 200)
        self.assertEqual([item["id"] for item in body["sections"]["recognitionTypes"]], ["C"])
        self.assertTrue(
            all(not values for key, values in body["sections"].items() if key != "recognitionTypes")
        )
        after = self.configuration.active()
        self.assertEqual(
            (before.revision_id, before.version, before.digest),
            (after.revision_id, after.version, after.digest),
        )
        for query in ("unknown=1", "family=bad", "enabled=yes", "q=a&q=b"):
            self.assertEqual(request(self.api, query=query)[0], 400)
        self.assertEqual(request(self.api, method="POST")[0], 405)

    def test_permission_and_no_active_outcomes_are_bounded(self) -> None:
        self.assertEqual(request(self.api, token="none")[0], 403)
        root = Path(self.directory.name) / "empty"
        root.mkdir()
        repository = SQLiteConfigurationRepository(root / "config.sqlite3")
        service = ManagedConfigurationService(
            repository, bootstrap_database_path=str(root / "runtime.sqlite3")
        )
        runtime = SQLiteTaskRepository(str(root / "runtime.sqlite3"))
        try:
            api = MediaFlowApi(
                runtime,
                principals=(
                    ResolvedApiPrincipal("viewer", "viewer", frozenset({ApiPermission.READ})),
                ),
                configuration_service=service,
            )
            status, body = request(api)
            self.assertEqual(status, 200)
            self.assertFalse(body["available"])
            self.assertEqual(body["reason"], "no_active")
            self.assertTrue(all(values == [] for values in body["sections"].values()))

            status, body = request(api, route=RECOGNITION_CONFIGURATIONS)
            self.assertEqual(status, 503)
            self.assertEqual(body["error"]["code"], "configuration_unavailable")
            self.assertIsNone(service.active())
        finally:
            runtime.close()
            repository.close()

    def test_projection_rejects_malformed_active_sections(self) -> None:
        active = self.configuration.active()
        malformed = copy.deepcopy(active.document)
        malformed["recognitionRules"] = {"not": "an array"}

        class Managed:
            repository = self.configuration_repository

            def active(self):
                return type("Revision", (), {**active.__dict__, "document": malformed})()

            @staticmethod
            def verify_integrity(_revision):
                return None

        body = ConfigurationObjectService(Managed()).active_rules_workspace()
        self.assertFalse(body["available"])
        self.assertEqual(body["reason"], "malformed")

    def _activate_document(self, mutate) -> None:
        doc = copy.deepcopy(self.configuration.active().document)
        mutate(doc)
        draft = self.configuration.import_draft(doc, actor="test")
        validated = self.configuration.validate(draft.revision_id, actor="test")
        self.assertEqual(validated.status.value, "validated", validated.validation_errors)
        self.configuration.activate(
            validated.revision_id, expected_version=validated.version, actor="test"
        )

    def test_projection_handles_legal_513_recognition_types(self) -> None:
        def add_types(doc):
            types = list(doc["recognitionTypes"])
            for i in range(510):
                types.append({"id": f"x{i:05d}", "name": f"Extra {i}"})
            doc["recognitionTypes"] = types

        self._activate_document(add_types)
        status, body = request(self.api)
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        self.assertEqual(len(body["sections"]["recognitionTypes"]), 513)
        self.assertEqual(body["overview"]["counts"]["recognitionTypes"], 513)

    def test_readiness_is_not_ready_when_all_type_bindings_are_disabled(self) -> None:
        def disable_bindings(doc):
            for binding in doc["recognitionTypePolicies"]:
                binding["enabled"] = False

        self._activate_document(disable_bindings)
        status, body = request(self.api)
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        self.assertEqual(body["readiness"]["state"], "PARTIAL")
        self.assertEqual(body["overview"]["enabledCounts"]["typeBindings"], 0)
        binding_gaps = [g for g in body["readiness"]["gaps"] if g["family"] == "typeBindings"]
        self.assertTrue(len(binding_gaps) > 0)
        self.assertIn("enabled RecognitionType binding", binding_gaps[0]["message"])

    def test_readiness_reports_disabled_downstream_reference(self) -> None:
        def disable_naming(doc):
            for policy in doc["namingPolicies"]:
                if policy["id"] == "A":
                    policy["enabled"] = False

        self._activate_document(disable_naming)
        status, body = request(self.api)
        self.assertEqual(status, 200)
        self.assertEqual(body["readiness"]["state"], "PARTIAL")
        binding_gaps = [g for g in body["readiness"]["gaps"] if g["family"] == "typeBindings"]
        self.assertEqual(len(binding_gaps), 1)
        self.assertIn("namingPolicy=A", binding_gaps[0]["message"])
        self.assertIn("disabled or missing downstream policies", binding_gaps[0]["message"])

    def test_readiness_gaps_stay_bounded_and_unique_per_family(self) -> None:
        def add_types(doc):
            types = list(doc["recognitionTypes"])
            for i in range(510):
                types.append({"id": f"x{i:05d}", "name": f"Extra {i}"})
            doc["recognitionTypes"] = types

        self._activate_document(add_types)
        body = ConfigurationObjectService(self.configuration).active_rules_workspace()
        self.assertEqual(body["readiness"]["state"], "PARTIAL")
        families = [gap["family"] for gap in body["readiness"]["gaps"]]
        self.assertEqual(len(families), len(set(families)))
        self.assertLessEqual(len(families), 7)
        for gap in body["readiness"]["gaps"]:
            self.assertLessEqual(len(gap["message"]), 320)
            self.assertLessEqual(len(gap["nextAction"]), 320)

    def test_empty_active_families_report_seven_bounded_onboarding_gaps(self) -> None:
        def empty_families(doc):
            for family in (
                "recognitionTypes",
                "recognitionRules",
                "recognitionTypePolicies",
                "metadataPolicies",
                "namingPolicies",
                "classificationPolicies",
                "organizePolicies",
            ):
                doc[family] = []

        self._activate_document(empty_families)
        status, body = request(self.api)
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        status, configurations = request(self.api, route=RECOGNITION_CONFIGURATIONS)
        self.assertEqual(status, 200)
        self.assertEqual(configurations, {"active": body["active"], "items": []})

        self.assertEqual(body["readiness"]["state"], "EMPTY")
        self.assertEqual(len(body["readiness"]["gaps"]), 7)
        self.assertTrue(all(values == [] for values in body["sections"].values()))
        self.assertEqual(body["overview"]["counts"]["recognitionTypes"], 0)


if __name__ == "__main__":
    unittest.main()
