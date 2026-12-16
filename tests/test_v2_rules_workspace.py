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
                "recognitionConfigurations",
                "metadataPolicies",
                "namingPolicies",
                "classificationPolicies",
                "organizePolicies",
            },
        )
        self.assertEqual(
            [item["id"] for item in body["sections"]["recognitionConfigurations"]],
            ["A", "B", "C"],
        )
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
            group["id"] for group in before.document["recognitionConfigurations"][2]["matches"]
        ]
        self.assertTrue(expected_rule_ids)
        self.assertEqual([group["id"] for group in selected["matches"]], expected_rule_ids)
        self.assertEqual(selected["destination"]["state"], "available")
        self.assertEqual(selected["destination"]["library"]["id"], "movies")
        self.assertEqual(selected["destination"]["library"]["rootPath"], "Movies")
        for forbidden in ("storageid", "digest", "revisionid", "token", "password"):
            self.assertNotIn(forbidden, json.dumps(view).lower())

        self.assertEqual(request(self.api, route=RECOGNITION_CONFIGURATIONS, token="none")[0], 403)
        self.assertEqual(
            request(self.api, route=RECOGNITION_CONFIGURATIONS, method="DELETE")[0], 405
        )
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

    def test_disabled_incomplete_configuration_reads_its_exact_group(self) -> None:
        def add_config(document):
            document["recognitionConfigurations"].append(
                {
                    "id": "show.A+1",
                    "name": "Another type",
                    "enabled": False,
                    "matches": [
                        {"id": "read-only", "enabled": False, "condition": {"operator": "always"}}
                    ],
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
        self.assertFalse(detail["enabled"])
        self.assertEqual(detail["bindingState"], "unbound")
        self.assertEqual(detail["destination"], {"state": "unconfigured", "library": None})
        self.assertEqual(detail["matches"][0]["condition"], {"operator": "always", "children": []})

    def test_published_non_ascii_and_punctuation_ids_stay_addressable(self) -> None:
        """Every ID the publication accepts is readable from the same list.

        A published configuration may name a RecognitionType ``特别篇`` or
        ``..``; a reader with its own narrower grammar would fail the whole
        inventory instead of showing the existing rows.
        """

        def rename_type(document):
            for item in document["recognitionConfigurations"]:
                if item["id"] == "C":
                    item["id"] = "特别篇"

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
            for item in document["recognitionConfigurations"]:
                if item["id"] in renames:
                    item["id"] = renames[item["id"]]

            document["recognitionConfigurations"].append(
                {
                    "id": "show.A+1",
                    "name": "Punctuated",
                    "description": "Punctuation only",
                    "enabled": False,
                    "matches": [],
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
        self.assertEqual(body["error"]["code"], "invalid_request")

    def test_reserved_punctuation_ids_read_back_exactly(self) -> None:
        def rename_type(document):
            for item in document["recognitionConfigurations"]:
                if item["id"] == "C":
                    item["id"] = ".."

        self._activate_document(rename_type)
        status, index = request(self.api, route=RECOGNITION_CONFIGURATIONS)
        self.assertEqual(status, 200)
        self.assertIn("..", [row["id"] for row in index["items"]])
        status, view = request(self.api, route=RECOGNITION_CONFIGURATIONS, query="id=..")
        self.assertEqual(status, 200)
        self.assertEqual(view["object"]["id"], "..")

    def test_shared_classification_reads_distinct_selected_libraries(self) -> None:
        def use_two_targets(document):
            document["recognitionConfigurations"][2]["mediaLibraryId"] = "tv"

        self._activate_document(use_two_targets)
        for recognition_id, library_id in (("A", "movies"), ("C", "tv")):
            status, view = request(
                self.api, route=RECOGNITION_CONFIGURATIONS, query=f"id={recognition_id}"
            )
            self.assertEqual(status, 200)
            self.assertEqual(view["object"]["destination"]["library"]["id"], library_id)
            self.assertEqual(view["object"]["policies"]["classificationPolicy"]["id"], "A")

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
            query="family=recognitionConfigurations&q=Special&enabled=true",
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            [item["id"] for item in body["sections"]["recognitionConfigurations"]], ["C"]
        )
        self.assertTrue(
            all(
                not values
                for key, values in body["sections"].items()
                if key != "recognitionConfigurations"
            )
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
        malformed["recognitionConfigurations"] = {"not": "an array"}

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
            types = list(doc["recognitionConfigurations"])
            for i in range(510):
                types.append(
                    {"id": f"x{i:05d}", "name": f"Extra {i}", "enabled": False, "matches": []}
                )
            doc["recognitionConfigurations"] = types

        self._activate_document(add_types)
        status, body = request(self.api)
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        self.assertEqual(len(body["sections"]["recognitionConfigurations"]), 513)
        self.assertEqual(body["overview"]["counts"]["recognitionConfigurations"], 513)

    def test_readiness_is_partial_when_no_recognition_groups_can_match(self) -> None:
        def disable_configurations(doc):
            for configuration in doc["recognitionConfigurations"]:
                configuration["enabled"] = False

        self._activate_document(disable_configurations)
        status, body = request(self.api)
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        self.assertEqual(body["readiness"]["state"], "PARTIAL")
        self.assertEqual(body["overview"]["enabledCounts"]["recognitionConfigurations"], 0)
        self.assertEqual(
            [gap["family"] for gap in body["readiness"]["gaps"]], ["recognitionConfigurations"]
        )

    def test_empty_active_families_report_five_bounded_onboarding_gaps(self) -> None:
        def empty_families(doc):
            for family in (
                "recognitionConfigurations",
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
        self.assertEqual(len(body["readiness"]["gaps"]), 5)
        self.assertTrue(all(values == [] for values in body["sections"].values()))
        self.assertEqual(body["overview"]["counts"]["recognitionConfigurations"], 0)

    def test_policy_exact_and_cursor_identity_preserves_boundary_spaces(self) -> None:
        def add_pair(document):
            document["namingPolicies"].extend(
                [
                    {"id": "reader-id", "name": "Exact without space", "enabled": True},
                    {"id": "reader-id ", "name": "Has trailing space", "enabled": True},
                ]
            )

        self._activate_document(add_pair)
        status, first = request(
            self.api,
            query="family=namingPolicies&limit=1",
        )
        self.assertEqual(status, 200, first)
        ids = [row["id"] for row in first["sections"]["namingPolicies"]]
        self.assertEqual(ids, ["A"])
        first_after = first["nextAfter"]
        remaining = list(ids)
        while first_after is not None:
            status, page = request(
                self.api,
                query=f"family=namingPolicies&limit=1&after={quote(first_after, safe='')}",
            )
            self.assertEqual(status, 200, page)
            remaining.extend(row["id"] for row in page["sections"]["namingPolicies"])
            first_after = page["nextAfter"]
        self.assertEqual(remaining, ["A", "B", "reader-id", "reader-id "])
        for exact in ("reader-id", "reader-id "):
            status, page = request(
                self.api,
                query=f"family=namingPolicies&id={quote(exact, safe='')}",
            )
            self.assertEqual(status, 200, page)
            self.assertEqual(
                [row["id"] for row in page["sections"]["namingPolicies"]],
                [exact],
            )
        status, page = request(
            self.api,
            query="family=namingPolicies&after=reader-id",
        )
        self.assertEqual(status, 200, page)
        self.assertEqual(
            [row["id"] for row in page["sections"]["namingPolicies"]],
            ["reader-id "],
        )

    def test_paginated_recognition_and_inventory_queries_keep_one_active_contract(self) -> None:
        status, first = request(
            self.api,
            route=RECOGNITION_CONFIGURATIONS,
            query="limit=2",
        )
        self.assertEqual(status, 200)
        self.assertEqual([row["id"] for row in first["items"]], ["A", "B"])
        self.assertTrue(first["hasMore"])
        self.assertEqual(first["nextAfter"], "B")
        self.assertIs(first["canManage"], False)
        status, second = request(
            self.api,
            route=RECOGNITION_CONFIGURATIONS,
            query="limit=2&after=B",
        )
        self.assertEqual(status, 200)
        self.assertEqual([row["id"] for row in second["items"]], ["C"])
        self.assertFalse(second["hasMore"])
        self.assertIsNone(second["nextAfter"])
        self.assertEqual(first["active"], second["active"])

        for malformed in (
            "limit=0",
            "limit=101",
            "limit=",
            "after=",
            "limit=1&limit=2",
            "after=A&after=B",
            "id=A&limit=1",
            "id=A&after=B",
            "unknown=1",
        ):
            self.assertEqual(
                request(
                    self.api,
                    route=RECOGNITION_CONFIGURATIONS,
                    query=malformed,
                )[0],
                400,
                malformed,
            )

        _, full = request(self.api)
        status, page = request(
            self.api,
            query="family=namingPolicies&limit=1",
        )
        self.assertEqual(status, 200)
        self.assertEqual([row["id"] for row in page["sections"]["namingPolicies"]], ["A"])
        self.assertEqual(page["sections"]["metadataPolicies"], [])
        self.assertEqual(
            page["overview"]["counts"],
            full["overview"]["counts"],
        )
        self.assertTrue(page["hasMore"])
        self.assertEqual(page["nextAfter"], "A")
        self.assertIn("canManage", page)
        self.assertNotIn("revisionId", json.dumps(page))

        status, exact = request(
            self.api,
            query="family=namingPolicies&id=A",
        )
        self.assertEqual(status, 200)
        self.assertEqual([row["id"] for row in exact["sections"]["namingPolicies"]], ["A"])
        self.assertEqual(exact["sections"]["metadataPolicies"], [])
        status, missing = request(
            self.api,
            query="family=namingPolicies&id=missing",
        )
        self.assertEqual(status, 200)
        self.assertEqual(missing["sections"]["namingPolicies"], [])

        for malformed in (
            "limit=1",
            "after=A",
            "family=namingPolicies&limit=0",
            "family=namingPolicies&after=",
            "family=namingPolicies&limit=1&limit=2",
            "family=namingPolicies&id=A&q=A",
            "family=namingPolicies&id=A&enabled=true",
            "family=namingPolicies&id=A&limit=1",
            "family=namingPolicies&id=A&after=A",
            "family=namingPolicies&id=",
            "unknown=1",
        ):
            self.assertEqual(
                request(self.api, query=malformed)[0],
                400,
                malformed,
            )


if __name__ == "__main__":
    unittest.main()
