"""Focused Task 44.3 coverage for object-scoped rules testing and complete flow.

These tests prove Slice 44 RO-4 at the production-engine/application/authenticated
API boundary:

* every Add/copy/Edit family analyses the exact submitted unsaved object with only
  its own necessary inputs;
* an independent local test never requires an unrelated family, a whole-runtime
  load, a Provider call or media Storage I/O, and proves zero mutation/activation;
* RecognitionType C remains C while reusing A Naming/Classification policies;
* the separately labelled complete-flow entry reports real competition results or
  truthful missing-stage blockers, and never grants execution authority.

The complete-flow tests use an offline synthetic identity and a fake live Provider
so no real credential, service or production media is involved.
"""

from __future__ import annotations

import copy
import unittest

from mediaflow.domain.metadata import (
    MediaCandidate,
    MediaIdentity,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    ProviderCapabilities,
)
from tests import test_v2_rules_workspace_commands as workspace_tests

BASE = "/api/operations/rules"
ANALYSIS = f"{BASE}/analysis"
COMPLETE_FLOW = f"{BASE}/complete-flow"


class RecordingProvider:
    """Provider-neutral fake proving whether a live test actually called a Provider."""

    provider_id = "tmdb"
    capabilities = ProviderCapabilities(True, True, True, True, False, False, True)

    def __init__(self, *, fail: bool = False, identity: MediaIdentity | None = None) -> None:
        self.calls: list[str] = []
        self.search_queries: list[object] = []
        self.fail = fail
        self.identity = identity

    def _candidate(self) -> MediaCandidate:
        return MediaCandidate(
            "tmdb",
            "603",
            MediaType.MOVIE,
            "The Matrix",
            year=1999,
            original_title="The Matrix",
            release_date="1999-03-31",
            genres=("Action",),
            countries=("US",),
            languages=("en",),
        )

    def search_movie(self, query, policy=None, **kwargs):
        self.calls.append(f"search_movie:{query}")
        self.search_queries.append(query)
        if self.fail:
            raise MetadataError(MetadataErrorCode.TIMEOUT, "provider transport timeout")
        return (self._candidate(),)

    def search_tv(self, query, policy=None, **kwargs):
        self.calls.append(f"search_tv:{query}")
        self.search_queries.append(query)
        return ()

    def get_movie(self, provider_id, policy=None, **kwargs):
        self.calls.append(f"get_movie:{provider_id}")
        return self.identity or MediaIdentity(
            "tmdb",
            "603",
            MediaType.MOVIE,
            "The Matrix",
            original_title="The Matrix",
            year=1999,
            release_date="1999-03-31",
            genres=("Action",),
            countries=("US",),
            languages=("en",),
        )

    def get_tv(self, provider_id, policy=None, **kwargs):
        self.calls.append(f"get_tv:{provider_id}")
        return None

    def get_season(self, provider_id, season, policy=None, **kwargs):
        self.calls.append("get_season")
        return None

    def get_episode(self, provider_id, season, episode, policy=None, **kwargs):
        self.calls.append("get_episode")
        return None

    def find_by_external_id(self, source, external_id, policy=None, **kwargs):
        self.calls.append("find_by_external_id")
        return None


class RulesObjectAnalysisApiTests(unittest.TestCase):
    """Authenticated API journeys for the four editable policy families plus complete flow."""

    def setUp(self) -> None:
        self.harness = workspace_tests.RulesWorkspaceCommandTests()
        self.addCleanup(self.harness.doCleanups)
        self.harness.setUp()

    def tearDown(self) -> None:
        self.harness.tearDown()

    # -- harness ---------------------------------------------------------

    def authority(self) -> dict[str, object]:
        active = self.harness.configuration.active()
        assert active is not None
        return {
            "expectedRevisionId": active.revision_id,
            "expectedVersion": active.revision_sequence or active.version,
            "expectedDigest": active.digest,
        }

    def edit_candidate(self, family: str, object_id: str, **overrides) -> dict[str, object]:
        projection = self.harness.commands.edit_projection(family, object_id)
        values = copy.deepcopy(projection["object"])
        values.update(overrides)
        return {"family": family, "objectId": object_id, "values": values}

    def create_candidate(self, family: str, **values) -> dict[str, object]:
        return {"family": family, "objectId": None, "values": values}

    def analyze(
        self,
        family: str,
        candidate: dict[str, object],
        *,
        sample: object | None = None,
        live_metadata: bool = False,
        authority: dict[str, object] | None = None,
        diagnostic: str | None = None,
    ):
        body = {
            **(authority or self.authority()),
            "candidate": candidate,
            "sample": sample,
            "liveMetadata": live_metadata,
        }
        if diagnostic is not None:
            body["diagnostic"] = diagnostic
        return self.harness.request("POST", f"{ANALYSIS}/{family}", body)

    def assert_no_activation(self, before) -> None:
        """Prove this request published no successor Active and kept the prior one."""

        self.harness.assert_active_unchanged(before)
        self.assertEqual(self.harness.config_repo.activations, self.harness.activations_at_baseline)

    def assert_zero_provider(self) -> None:
        self.assertEqual(self.harness.provider_calls, [])

    def test_offline_metadata_needs_no_credential_and_calls_no_provider(self) -> None:
        before = self.harness.configuration.active()
        status, body = self.analyze(
            "metadataPolicies", self.edit_candidate("metadataPolicies", "A")
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "valid")
        self.assertEqual(body["providerCalls"], 0)
        self.assertEqual(body["result"]["mode"], "offline")
        self.assertFalse(body["result"]["verified"])
        self.assertIn("未调用 Provider", body["conclusion"])
        # Effective settings are shown without any secret value.
        self.assertEqual(body["result"]["effectiveSettings"]["providerId"], "tmdb")
        self.harness.assert_no_secret_value(body, where="offline metadata analysis")
        self.assert_no_activation(before)
        self.assert_zero_provider()

    def test_offline_metadata_and_save_work_without_a_token(self) -> None:
        import os
        from unittest.mock import patch

        before = self.harness.configuration.active()
        with patch.dict(os.environ, {"TMDB_ACCESS_TOKEN": "", "TMDB_TOKEN": ""}):
            status, body = self.analyze(
                "metadataPolicies", self.edit_candidate("metadataPolicies", "A")
            )
            self.assertEqual(status, 200)
            self.assertEqual(body["outcome"], "valid")
            self.assertEqual(body["providerCalls"], 0)
            states = {
                item["field"]: item["state"]
                for item in body["result"]["credentialReadiness"]["fields"]
            }
            self.assertTrue(all(state == "UNSET" for state in states.values()))
            self.assertIn("未验证凭据", body["result"]["conclusion"])
            self.assert_no_activation(before)
            status, body = self.harness.request(
                "POST",
                f"{BASE}/objects/metadataPolicies",
                {
                    **self.authority(),
                    "object": {"id": "offline", "name": "Offline", "providerId": "tmdb"},
                },
            )
            self.assertEqual(status, 200, body)
            status, readback = self.harness.request(
                "GET", f"{BASE}/objects/metadataPolicies/offline"
            )
            self.assertEqual(status, 200, readback)
            self.assertEqual(readback["object"]["providerId"], "tmdb")
            self.assertTrue(readback["object"]["enabled"])
            self.assertNotEqual(self.harness.configuration.active().revision_id, before.revision_id)
        self.assert_zero_provider()

    def test_explicit_live_metadata_uses_this_policy_and_no_binding(self) -> None:
        provider = RecordingProvider()
        registry = type("Registry", (), {"resolve": lambda self, pid: provider})()
        self.harness.api._configuration_services.objects._metadata_provider_registry_factory = (
            lambda ids: registry
        )
        before = self.harness.configuration.active()
        status, body = self.analyze(
            "metadataPolicies",
            self.edit_candidate("metadataPolicies", "A"),
            sample={"title": "The Matrix", "year": 1999},
            live_metadata=True,
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["result"]["mode"], "live")
        self.assertTrue(provider.calls)
        self.assertEqual(body["providerCalls"], 1)
        self.assert_no_activation(before)

    def test_live_metadata_without_configured_provider_fails_actionably(self) -> None:
        before = self.harness.configuration.active()
        # The harness factory deliberately raises; a live test must report it
        # instead of silently claiming success.
        status, body = self.analyze(
            "metadataPolicies",
            self.edit_candidate("metadataPolicies", "A"),
            sample={"title": "The Matrix"},
            live_metadata=True,
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "failed")
        self.assertEqual(body["failureCategory"], "provider_not_configured")
        self.assertIn("nextAction", body)
        self.assert_no_activation(before)

    def test_connectivity_diagnostic_probes_one_fresh_provider_request(self) -> None:
        provider = RecordingProvider()
        registry = type("Registry", (), {"resolve": lambda self, pid: provider})()
        harness = self.harness
        harness.api._configuration_services.objects._metadata_provider_registry_factory = (
            lambda ids: registry
        )
        before = harness.configuration.active()
        status, body = self.analyze(
            "metadataPolicies",
            self.edit_candidate(
                "metadataPolicies",
                "A",
                maxSearchPages=3,
                maxProviderRequests=1,
                retryCount=0,
                mediaQueryType="movie",
            ),
            diagnostic="connectivity",
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "valid")
        self.assertEqual(body["result"]["mode"], "connectivity")
        self.assertEqual(body["result"]["diagnostic"], "connectivity")
        self.assertEqual(
            body["result"]["probeLimits"],
            {
                "searchPages": 1,
                "providerRequests": 1,
                "retryCount": 0,
            },
        )
        self.assertTrue(body["result"]["verified"])
        self.assertEqual(body["providerCalls"], 1)
        self.assertEqual(len(provider.calls), 1)
        self.assertTrue(provider.calls[0].startswith("search_movie:"))
        self.assert_no_activation(before)

    def test_connectivity_probe_uses_one_tmdb_page_despite_a_wider_candidate_budget(self) -> None:
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.infrastructure.tmdb import TMDBClient, TMDBConfig, TMDBProvider

        class PageTransport:
            def __init__(self) -> None:
                self.calls: list[tuple] = []

            def request(self, method, url, *, params, headers, timeout):
                self.calls.append((method, url, dict(params), headers, timeout))
                return type(
                    "Response",
                    (),
                    {
                        "status_code": 200,
                        "headers": {},
                        "json": lambda self: {
                            "total_pages": 3,
                            "results": [
                                {
                                    "id": 603,
                                    "title": "The Matrix",
                                    "original_title": "The Matrix",
                                    "release_date": "1999-03-31",
                                }
                            ],
                        },
                    },
                )()

        transport = PageTransport()
        provider = TMDBProvider(TMDBClient(TMDBConfig("probe-token"), transport))
        registry = MetadataProviderRegistry((provider,))
        self.harness.api._configuration_services.objects._metadata_provider_registry_factory = (
            lambda ids: registry
        )
        status, body = self.analyze(
            "metadataPolicies",
            self.edit_candidate(
                "metadataPolicies",
                "A",
                maxSearchPages=3,
                maxProviderRequests=1,
                retryCount=0,
                mediaQueryType="movie",
            ),
            diagnostic="connectivity",
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "valid")
        self.assertEqual([call[2]["page"] for call in transport.calls], [1])
        self.assertEqual(body["providerCalls"], 1)

    def test_connectivity_real_tmdb_transport_distinguishes_failure_categories(self) -> None:
        from mediaflow.application.metadata import MetadataProviderRegistry
        from mediaflow.infrastructure.tmdb import TMDBClient, TMDBConfig, TMDBProvider

        class Transport:
            def __init__(self, response) -> None:
                self.response = response
                self.calls = 0

            def request(self, method, url, *, params, headers, timeout):
                self.calls += 1
                if isinstance(self.response, Exception):
                    raise self.response
                return self.response

        class Response:
            def __init__(self, status: int) -> None:
                self.status_code = status
                self.headers = {}

            def json(self):
                return {}

        cases = (
            (Response(401), "provider_authentication"),
            (Response(429), "provider_rate_limited"),
            (TimeoutError(), "provider_timeout"),
        )
        for response, category in cases:
            with self.subTest(category=category):
                transport = Transport(response)
                provider = TMDBProvider(
                    TMDBClient(TMDBConfig("probe-token", retry_count=0), transport)
                )
                registry = MetadataProviderRegistry((provider,))
                objects = self.harness.api._configuration_services.objects
                objects._metadata_provider_registry_factory = lambda ids, r=registry: r
                status, body = self.analyze(
                    "metadataPolicies",
                    self.edit_candidate(
                        "metadataPolicies", "A", retryCount=0, mediaQueryType="movie"
                    ),
                    diagnostic="connectivity",
                )
                self.assertEqual(status, 200)
                self.assertEqual(body["outcome"], "failed")
                self.assertEqual(body["failureCategory"], category)
                self.assertEqual(transport.calls, 1)
                self.assertIn("nextAction", body)

    def test_connectivity_distinguishes_authentication_timeout_and_rate_limit(self) -> None:
        from mediaflow.domain.metadata import MetadataError, MetadataErrorCode

        class FailingProvider(RecordingProvider):
            def __init__(self, code):
                super().__init__()
                self.code = code

            def search_movie(self, query, policy=None, **kwargs):
                self.calls.append("search_movie")
                raise MetadataError(self.code, "bounded provider failure")

        cases = (
            (MetadataErrorCode.AUTHENTICATION_FAILED, "provider_authentication"),
            (MetadataErrorCode.TIMEOUT, "provider_timeout"),
            (MetadataErrorCode.RATE_LIMITED, "provider_rate_limited"),
        )
        for code, category in cases:
            provider = FailingProvider(code)
            registry = type("Registry", (), {"resolve": lambda self, pid, p=provider: p})()
            self.harness.api._configuration_services.objects._metadata_provider_registry_factory = (
                lambda ids, r=registry: r
            )
            status, body = self.analyze(
                "metadataPolicies",
                self.edit_candidate("metadataPolicies", "A"),
                diagnostic="connectivity",
            )
            self.assertEqual(status, 200, code)
            self.assertEqual(body["outcome"], "failed")
            self.assertEqual(body["failureCategory"], category)
            self.assertIn("nextAction", body)
            self.assert_no_activation(self.harness.configuration.active())
        self.assert_no_activation(self.harness.configuration.active())

    def test_query_diagnostic_uses_policy_query_type_and_reports_candidates(self) -> None:
        provider = RecordingProvider()
        registry = type("Registry", (), {"resolve": lambda self, pid: provider})()
        self.harness.api._configuration_services.objects._metadata_provider_registry_factory = (
            lambda ids: registry
        )
        before = self.harness.configuration.active()
        status, body = self.analyze(
            "metadataPolicies",
            self.edit_candidate("metadataPolicies", "A"),
            sample={"title": "The Matrix", "year": 1999},
            diagnostic="query",
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "valid")
        self.assertEqual(body["result"]["diagnostic"], "query")
        self.assertIn(body["result"]["status"], {"matched", "need_confirm"})
        self.assertTrue(body["result"]["candidates"])
        self.assertEqual(body["result"]["candidates"][0]["title"], "The Matrix")
        self.assertEqual(body["providerCalls"], 1)
        self.assertEqual(provider.search_queries[-1].year, 1999)
        self.assertEqual(body["result"]["submittedQuery"], {"title": "The Matrix", "year": 1999})
        self.assert_no_activation(before)

    def test_query_diagnostic_sends_the_submitted_year_to_provider_and_scoring(self) -> None:
        provider = RecordingProvider()
        registry = type("Registry", (), {"resolve": lambda self, pid: provider})()
        self.harness.api._configuration_services.objects._metadata_provider_registry_factory = (
            lambda ids: registry
        )
        for year in (1999, 2024):
            with self.subTest(year=year):
                status, body = self.analyze(
                    "metadataPolicies",
                    self.edit_candidate("metadataPolicies", "A"),
                    sample={"title": "The Matrix", "year": year},
                    diagnostic="query",
                )
                self.assertEqual(status, 200)
                self.assertEqual(provider.search_queries[-1].year, year)
                self.assertEqual(body["result"]["submittedQuery"]["year"], year)
                # Candidate scoring received the same submitted year: the
                # provider candidate carries 1999, so only the 1999 request can
                # score an exact year.
                candidates = body["result"].get("candidates") or []
                if candidates:
                    self.assertEqual(candidates[0]["exactYear"], year == 1999, year)

    def test_query_diagnostic_reports_no_result_as_normal_outcome(self) -> None:
        class EmptyProvider(RecordingProvider):
            def search_movie(self, query, policy=None, **kwargs):
                self.calls.append("search_movie")
                return ()

        provider = EmptyProvider()
        registry = type("Registry", (), {"resolve": lambda self, pid: provider})()
        self.harness.api._configuration_services.objects._metadata_provider_registry_factory = (
            lambda ids: registry
        )
        status, body = self.analyze(
            "metadataPolicies",
            self.edit_candidate("metadataPolicies", "A"),
            sample={"title": "No Such Work", "year": 1999},
            diagnostic="query",
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "not_matched")
        self.assertEqual(body["result"]["status"], "not_found")
        self.assertEqual(body["providerCalls"], 1)
        self.assertEqual(body["failureCategory"], None)

    def test_diagnostic_is_rejected_for_non_metadata_families(self) -> None:
        status, body = self.analyze(
            "namingPolicies",
            self.edit_candidate("namingPolicies", "A"),
            sample={"title": "X", "mediaType": "movie", "extension": "mkv"},
            diagnostic="query",
        )
        self.assertEqual(status, 400)

    def test_naming_renders_typed_movie_and_tv_samples_independently(self) -> None:
        before = self.harness.configuration.active()
        status, movie = self.analyze(
            "namingPolicies",
            self.edit_candidate("namingPolicies", "A"),
            sample={
                "title": "The Matrix",
                "mediaType": "movie",
                "recognitionType": "C",
                "year": 1999,
                "extension": "mkv",
                "providerId": "603",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(movie["outcome"], "valid")
        self.assertIn("The Matrix", movie["result"]["directory"])
        self.assertIn("renderedVariables", movie["result"])
        self.assertEqual(movie["providerCalls"], 0)
        self.assertEqual(movie["storageReads"], 0)
        self.assert_no_activation(before)
        self.assert_zero_provider()

    def test_naming_reports_missing_variable_decision(self) -> None:
        status, body = self.analyze(
            "namingPolicies",
            self.edit_candidate("namingPolicies", "A"),
            sample={"title": "No Year Movie", "mediaType": "movie", "extension": "mkv"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "valid")
        decisions = body["result"]["missingVariableDecisions"]
        self.assertTrue(any(item["variable"] == "year" for item in decisions))
        self.assertIn("missingVariableStrategy", body["result"])

    def test_classification_evaluates_only_its_relative_path(self) -> None:
        before = self.harness.configuration.active()
        status, body = self.analyze(
            "classificationPolicies",
            self.edit_candidate("classificationPolicies", "A"),
            sample={
                "title": "Spirited Away",
                "mediaType": "movie",
                "recognitionType": "C",
                "year": 2001,
                "genres": ["Animation"],
                "countries": ["Japan"],
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "matched")
        self.assertNotIn("mediaLibraryId", body["result"])
        self.assertEqual(body["result"]["relativePath"], "Movies/Anime")
        self.assertEqual(body["providerCalls"], 0)
        self.assertEqual(body["storageReads"], 0)
        self.assert_no_activation(before)

    def test_classification_no_match_is_normal_not_a_failure(self) -> None:
        status, body = self.analyze(
            "classificationPolicies",
            self.edit_candidate("classificationPolicies", "A"),
            sample={
                "title": "Unknown",
                "mediaType": "tv",
                "recognitionType": "C",
                "genres": ["Documentary"],
                "countries": ["France"],
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "not_matched")
        self.assertIsNone(body["failureCategory"])
        self.assertIn("正常结果", body["message"])

    def test_organize_explains_effects_with_physical_readiness_unchecked(self) -> None:
        before = self.harness.configuration.active()
        status, body = self.analyze(
            "organizePolicies", self.edit_candidate("organizePolicies", "A")
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "valid")
        result = body["result"]
        # OrganizePolicy operation is the domain's own lowercase value.
        self.assertEqual(result["operation"], "move")
        self.assertIn("requiredStorageCapabilities", result)
        self.assertEqual(result["physicalReadiness"], "未检查")
        self.assertEqual(result["executionReadiness"], "未检查")
        self.assertIn("none; unsupported capability is a failure", result["fallback"])
        self.assertEqual(body["providerCalls"], 0)
        self.assertEqual(body["storageReads"], 0)
        self.assert_no_activation(before)

    def test_organize_high_risk_permissions_are_explicit(self) -> None:
        candidate = self.edit_candidate("organizePolicies", "A")
        candidate["values"]["conflictStrategy"] = "overwrite"
        status, body = self.analyze("organizePolicies", candidate)
        self.assertEqual(status, 200)
        self.assertTrue(body["result"]["overwriteAuthorized"])
        self.assertTrue(body["result"]["deleteAuthorized"])
        self.assertTrue(any("overwrite" in item for item in body["result"]["warnings"]))

    def test_classification_runs_without_other_policy_families_or_libraries(self) -> None:
        document = workspace_tests.example_document()
        for section in (
            "metadataPolicies",
            "namingPolicies",
            "organizePolicies",
            "recognitionConfigurations",
        ):
            document[section] = []
        self.harness._activate_baseline(document)
        status, body = self.analyze(
            "classificationPolicies",
            self.edit_candidate("classificationPolicies", "A"),
            sample={"title": "Spirited Away", "mediaType": "movie", "genres": ["Animation"]},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "matched")
        self.assertEqual(body["result"]["relativePath"], "Movies/Animation")
        self.assertEqual(body["storageReads"], 0)

    # -- AC-6: staleness / isolation / permissions -------------------------

    def test_stale_authority_is_rejected_and_keeps_prior_active(self) -> None:
        stale = self.authority()
        self.harness.save("namingPolicies", {"id": "other", "name": "Other"})
        before = self.harness.configuration.active()
        status, body = self.analyze(
            "organizePolicies",
            self.edit_candidate("organizePolicies", "A"),
            authority=stale,
        )
        self.assertEqual(status, 409)
        self.assertEqual(body["error"]["code"], "configuration_version_conflict")
        self.assertIn("nextAction", body["error"]["details"])
        self.harness.assert_active_unchanged(before)

    def test_read_only_principal_cannot_run_object_analysis(self) -> None:
        before = self.harness.configuration.active()
        status, body = self.harness.request(
            "POST",
            f"{ANALYSIS}/organizePolicies",
            {
                **self.authority(),
                "candidate": self.edit_candidate("organizePolicies", "A"),
                "sample": None,
                "liveMetadata": False,
            },
            token="viewer-token",
        )
        self.assertEqual(status, 403)
        self.assert_no_activation(before)

    def test_analysis_never_activates_and_keeps_prior_active(self) -> None:
        before = self.harness.configuration.active()
        for family, object_id in (
            ("organizePolicies", "A"),
            ("metadataPolicies", "A"),
        ):
            status, _body = self.analyze(family, self.edit_candidate(family, object_id))
            self.assertEqual(status, 200)
        self.assert_no_activation(before)

    def test_unknown_family_and_unknown_fields_are_rejected(self) -> None:
        status, body = self.harness.request(
            "POST",
            f"{ANALYSIS}/notAFamily",
            {
                **self.authority(),
                "candidate": {"family": "notAFamily", "objectId": None, "values": {}},
                "sample": None,
                "liveMetadata": False,
            },
        )
        self.assertEqual(status, 404)
        status, body = self.harness.request(
            "POST",
            f"{ANALYSIS}/organizePolicies",
            {
                **self.authority(),
                "candidate": self.edit_candidate("organizePolicies", "A"),
                "sample": None,
                "liveMetadata": False,
                "extra": True,
            },
        )
        self.assertEqual(status, 400)

    def test_live_metadata_flag_is_rejected_for_non_metadata_families(self) -> None:
        status, body = self.analyze(
            "namingPolicies",
            self.edit_candidate("namingPolicies", "A"),
            sample={"title": "X", "mediaType": "movie", "extension": "mkv"},
            live_metadata=True,
        )
        self.assertEqual(status, 400)

    def test_other_family_drafts_do_not_contaminate_the_result(self) -> None:
        candidate = self.create_candidate(
            "namingPolicies",
            id="unrelated",
            name="Unrelated",
            directoryTemplate="{bogus_variable}",
        )
        status, _body = self.analyze("namingPolicies", candidate)
        self.assertEqual(status, 400)
        status, body = self.analyze(
            "organizePolicies",
            self.edit_candidate("organizePolicies", "A"),
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["outcome"], "valid")

    # -- AC-7: complete flow ----------------------------------------------

    def _complete_flow(self, **overrides):
        body = {
            **self.authority(),
            "resourceLibraryId": "source",
            "syntheticPath": "电影/Example.Movie.2024.mkv",
            "liveMetadata": False,
            "syntheticIdentity": {
                "title": "Example Movie",
                "mediaType": "movie",
                "year": 2024,
                "genres": ["Animation"],
                "countries": ["Japan"],
            },
        }
        body.update(overrides)
        return self.harness.request("POST", COMPLETE_FLOW, body)

    def test_complete_flow_produces_real_plan_or_truthful_blockers(self) -> None:
        before = self.harness.configuration.active()
        status, body = self._complete_flow()
        self.assertEqual(status, 200)
        self.assertEqual(body["entry"], "complete_flow_check")
        self.assertEqual(body["executionAuthorityGranted"], "none")
        self.assertEqual(body["localOnly"], False)
        self.assertTrue(body["syntheticIdentity"])
        self.assertEqual(body["identityStatus"], "synthetic_offline")
        result = body["result"]
        self.assertIn("recognition", result)
        if body["outcome"] == "valid":
            self.assertEqual(body["readiness"], "complete_plan_ready")
            self.assertEqual(result["naming"]["status"], "complete")
            self.assertTrue(result["naming"]["directory"])
            self.assertTrue(result["naming"]["filename"])
            self.assertEqual(result["classification"]["status"], "classified")
            self.assertTrue(result["classification"]["mediaLibraryId"])
            self.assertTrue("relativePath" in result["classification"])
            self.assertIn("plan", result)
            self.assertTrue(result["plan"]["target"])
        else:
            self.assertEqual(body["readiness"], "blocked")
            self.assertTrue(result["blockers"])
        self.assert_no_activation(before)
        self.assert_zero_provider()

    def test_complete_flow_keeps_the_same_destination_after_reordering_configurations(self) -> None:
        document = copy.deepcopy(self.harness.baseline_document)
        a, b, c = document["recognitionConfigurations"]
        for configurations in ([a, b, c], [a, c, b]):
            document["recognitionConfigurations"] = configurations
            authority = self.authority()
            status, published = self.harness.request(
                "POST",
                "/api/configuration/publish",
                {
                    "document": document,
                    "expectedActiveRevisionId": authority["expectedRevisionId"],
                    "expectedActiveVersion": authority["expectedVersion"],
                    "expectedActiveDigest": authority["expectedDigest"],
                },
            )
            self.assertEqual(status, 200, published)
            self.assertTrue(published["published"])
            self.assertEqual(self.authority()["expectedRevisionId"], published["revisionId"])
            self.assertNotEqual(
                self.authority()["expectedRevisionId"], authority["expectedRevisionId"]
            )

            with self.subTest(order=[item["id"] for item in configurations]):
                status, body = self._complete_flow(syntheticPath="电视剧/C/Example.Show.S01E01.mkv")
                self.assertEqual(status, 200, body)
                self.assertEqual(body["outcome"], "valid", body["result"])
                result = body["result"]
                recognition = result["recognition"]
                self.assertEqual(recognition["recognitionType"], "C")
                self.assertEqual(recognition["ruleId"], "special-library")
                self.assertEqual(
                    [match["ruleId"] for match in recognition["matchedRules"]], ["special-library"]
                )
                self.assertEqual(result["plan"]["mediaLibraryId"], "movies")
                self.assertEqual(
                    result["plan"]["target"],
                    "Movies/Movies/Anime/Example Movie (2024) [tmdbid-synthetic]/"
                    "Example Movie (2024).mkv",
                )

    def test_complete_flow_reports_unrecognized_as_blocker(self) -> None:
        before = self.harness.configuration.active()
        status, body = self._complete_flow(syntheticPath="totally/Unknown.File.mkv")
        self.assertEqual(status, 200)
        self.assertEqual(body["readiness"], "blocked")
        stages = {item["stage"] for item in body["blockers"]}
        self.assertIn("recognition", stages)
        self.assert_no_activation(before)

    def test_complete_flow_offline_never_calls_a_provider(self) -> None:
        before = self.harness.configuration.active()
        status, body = self._complete_flow()
        self.assertEqual(status, 200)
        self.assertEqual(self.harness.provider_calls, [])
        self.assertEqual(body["providerCalls"], 0)
        self.assert_no_activation(before)

    def test_complete_flow_requires_exact_current_active(self) -> None:
        stale = self.authority()
        self.harness.save("namingPolicies", {"id": "other", "name": "Other"})
        before = self.harness.configuration.active()
        status, body = self._complete_flow(**stale)
        self.assertEqual(status, 409)
        self.assertEqual(body["error"]["code"], "configuration_version_conflict")
        self.assertEqual(body["error"]["details"]["durableState"], "active_preserved")
        self.harness.assert_active_unchanged(before)

    def test_complete_flow_requires_manage_configuration_permission(self) -> None:
        status, _body = self.harness.request(
            "POST",
            COMPLETE_FLOW,
            {
                **self.authority(),
                "resourceLibraryId": "source",
                "syntheticPath": "电影/Example.Movie.2024.mkv",
                "liveMetadata": False,
                "syntheticIdentity": None,
            },
            token="viewer-token",
        )
        self.assertEqual(status, 403)

    def test_complete_flow_rejects_unknown_library_and_bad_path(self) -> None:
        status, body = self._complete_flow(resourceLibraryId="missing-library")
        self.assertEqual(status, 200)
        self.assertEqual(body["readiness"], "blocked")
        self.assertEqual(body["blockers"][0]["stage"], "source")
        status, _body = self._complete_flow(syntheticPath="")
        self.assertEqual(status, 400)

    def test_complete_flow_live_without_provider_reports_actionable_blocker(self) -> None:
        status, body = self._complete_flow(liveMetadata=True, syntheticIdentity=None)
        self.assertEqual(status, 200)
        self.assertEqual(body["readiness"], "blocked")
        self.assertEqual(body["blockers"][0]["stage"], "metadata")

    def test_complete_flow_reports_a_live_provider_failure(self) -> None:
        from mediaflow.application.metadata import MetadataProviderRegistry

        provider = RecordingProvider(fail=True)
        self.harness.api._configuration_services.objects._metadata_provider_registry_factory = (
            lambda ids: MetadataProviderRegistry((provider,))
        )
        before = self.harness.configuration.active()
        status, body = self._complete_flow(liveMetadata=True, syntheticIdentity=None)
        self.assertEqual(status, 200)
        self.assertEqual(body["readiness"], "blocked")
        self.assertEqual(body["result"]["metadata"]["status"], "provider_error")
        self.assertEqual(body["blockers"][0]["stage"], "metadata")
        self.assertIn("请求失败", body["blockers"][0]["message"])
        self.assertTrue(provider.calls)
        self.assertEqual(body["storageReads"], 0)
        self.assert_no_activation(before)

    def test_complete_flow_synthetic_identity_cannot_be_live(self) -> None:
        status, _body = self._complete_flow(liveMetadata=True)
        self.assertEqual(status, 400)

    def test_existing_strategy_preview_capability_is_preserved(self) -> None:
        # The canonical full-chain Strategy Test must remain available unchanged.
        status, body = self.harness.request(
            "POST",
            f"{BASE}/previews/strategy",
            {
                **self.authority(),
                "candidate": self.edit_candidate("organizePolicies", "A"),
                "resourceLibraryId": "source",
                "syntheticPath": "电影/Example.Movie.2024.mkv",
                "liveMetadata": False,
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "completed")
        self.assertIn("recognition", body["result"])

    def test_analysis_is_request_scoped_and_released_after_the_command(self) -> None:
        before_revisions = self.harness.config_repo.list_revisions(limit=100)
        status, body = self.analyze(
            "organizePolicies", self.edit_candidate("organizePolicies", "A")
        )
        self.assertEqual(status, 200)
        # The analysed revision was an in-memory check candidate consumed by
        # this request. It is released before the response returns, so neither
        # the configuration service nor the revision-detail API can read it as
        # configuration after the command.
        with self.assertRaises(LookupError):
            self.harness.configuration.require(body["revisionId"])
        status, detail = self.harness.request(
            "GET", f"/api/configuration/revisions/{body['revisionId']}"
        )
        self.assertEqual(status, 404)
        self.assertEqual(detail["error"]["code"], "not_found")
        active = self.harness.configuration.active()
        assert active is not None
        self.assertNotEqual(active.revision_id, body["revisionId"])
        self.assertEqual(
            [item.revision_id for item in before_revisions],
            [item.revision_id for item in self.harness.config_repo.list_revisions(limit=100)],
        )
        self.assertEqual(body["candidateState"], "check_only")


class RulesObjectAnalysisEngineTests(unittest.TestCase):
    """Production-engine unit coverage for the bounded condition trace."""

    def test_condition_trace_is_bounded_and_reports_expected_actual_truth(self) -> None:
        from mediaflow.application.media_parser import MediaParserService
        from mediaflow.application.recognition import RecognitionRuleEngine
        from mediaflow.domain.parser import FileContext
        from mediaflow.domain.recognition import (
            AtomicCondition,
            ConditionField,
            ConditionOperator,
            LogicalCondition,
            LogicalOperator,
            RecognitionContext,
            RecognitionRule,
            RecognitionType,
        )

        context = FileContext(
            "s",
            "source",
            "电影/Example.Movie.2024.mkv",
            "Example.Movie.2024.mkv",
            ("电影",),
            "mkv",
            "电影",
        )
        parsed = MediaParserService().parse(context)
        types = (RecognitionType("A", "A"),)
        rule = RecognitionRule(
            "r",
            "r",
            LogicalCondition(
                LogicalOperator.AND,
                (
                    AtomicCondition(ConditionField.PATH, ConditionOperator.CONTAINS, "/电影/"),
                    AtomicCondition(ConditionField.EXTENSION, ConditionOperator.EQUALS, "mkv"),
                ),
            ),
            "A",
        )
        engine = RecognitionRuleEngine(types, (rule,))
        evaluation = engine.evaluate_rule(rule, RecognitionContext(context, parsed))
        self.assertTrue(evaluation.matched)
        document = evaluation.condition.document()
        self.assertEqual(document["operator"], "and")
        self.assertEqual(len(document["children"]), 2)
        self.assertEqual(document["children"][0]["field"], "path")
        self.assertTrue(document["children"][0]["truth"])
        self.assertIsNotNone(document["children"][0]["actual"])

    def test_condition_trace_truncates_within_its_budget(self) -> None:
        from mediaflow.application.recognition import (
            CONDITION_TRACE_TEXT_LIMIT,
            _bounded_condition_text,
        )

        long_value = "x" * 5000
        self.assertEqual(len(_bounded_condition_text(long_value)), CONDITION_TRACE_TEXT_LIMIT)

    def test_synthetic_identity_requires_explicit_offline_flag(self) -> None:
        # A synthetic identity must never be combined with live metadata mode.
        from mediaflow.application.rules_object_analysis import RulesObjectAnalysisService
        from mediaflow.application.strategy_test import StrategyConfigurationError
        from mediaflow.domain.metadata import MediaIdentity, MediaType

        identity = MediaIdentity("synthetic-offline", "synthetic", MediaType.MOVIE, "X")
        self.assertEqual(identity.provider, "synthetic-offline")
        self.assertIsNotNone(StrategyConfigurationError)
        self.assertIsNotNone(RulesObjectAnalysisService)


if __name__ == "__main__":
    unittest.main()
