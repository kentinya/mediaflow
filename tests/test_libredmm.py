from __future__ import annotations

import unittest
from dataclasses import replace
from unittest.mock import patch

import httpx

from mediaflow.application.metadata import MetadataIdentificationService, MetadataProviderRegistry
from mediaflow.domain.metadata import (
    CatalogChoiceRequired,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    MetadataIdentificationStatus,
    MetadataPolicy,
    RetryPolicy,
)
from mediaflow.domain.parser import ParseResult
from mediaflow.domain.recognition import RecognitionResult, RecognitionStatus, RecognitionType
from mediaflow.infrastructure.javinfo import JavinfoConfig, JavinfoProvider, JavinfoSession
from mediaflow.infrastructure.libredmm import LibreDmmConfig, LibreDmmProvider, LibreDmmSession
from mediaflow.infrastructure.metadata_provider_bootstrap import (
    LazyMetadataProviderRegistryFactory,
    MetadataProviderBootstrapError,
    metadata_provider_registry_from_environment,
)
from mediaflow.infrastructure.tmdb import HttpxTransport


def movie(code="DEMO-101", **fields):
    return httpx.Response(
        200,
        json={
            "movie": {
                "code": code,
                "title": "Synthetic title",
                "release_date": "2021-01-02",
                "genres": [{"id": 1, "name": "Action"}, {"name": "Action"}],
                "cover": {"url": "https://assets.example.test/not-used"},
                **fields,
            },
        },
    )


def miss(**fields):
    return httpx.Response(
        404,
        headers={"Content-Type": "application/problem+json"},
        json={"title": "Not Found", "status": 404, "detail": "movie not found", **fields},
    )


def works():
    return httpx.Response(
        200,
        json={
            "code": "DEMO-101",
            "works": [
                {"code": "DEMO-101~1234", "title": "First cut", "release_date": "2021-01-02"},
                {"code": "DEMO-101~5678", "title": "Second cut", "release_date": "2022-05-01"},
            ],
        },
    )


class LibreDmmTest(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.responses = []
        self.waits = []
        self.config = LibreDmmConfig("https://station.example.test:9443/")
        self.javinfo_config = JavinfoConfig("synthetic-key")
        client = httpx.Client(transport=httpx.MockTransport(self.respond))
        self.addCleanup(client.close)
        self.session = LibreDmmSession(
            self.config, HttpxTransport(self.config, client=client), sleeper=self.waits.append
        )
        javinfo = JavinfoSession(
            self.javinfo_config, HttpxTransport(self.javinfo_config, client=client)
        )
        self.standalone = LibreDmmProvider(self.session)
        self.combined = LibreDmmProvider(self.session, JavinfoProvider(javinfo, "javinfo-multi"))
        self.policy = MetadataPolicy("catalog", self.combined.provider_id)
        self.recognition = RecognitionResult(
            RecognitionType("catalog-type", "Catalog"), "catalog-rule", 1, RecognitionStatus.MATCHED
        )

    def respond(self, request):
        self.requests.append(request)
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

    def assert_lookup_error(self, code, *, provider=None, identifier="DEMO-101", policy=None):
        with self.assertRaises(MetadataError) as raised:
            (provider or self.combined).get_movie(identifier, policy or self.policy)
        self.assertIs(raised.exception.code, code)
        self.assertFalse(raised.exception.workflow_retryable)
        return raised.exception

    def test_v1_for_both_number_kinds_uses_only_named_origin_and_caches_across_presets(self):
        self.responses.extend([movie(), movie("FC2-PPV-1234567")])
        first = self.standalone.get_movie(" demo_101 ")
        self.assertEqual(
            (first.provider, first.provider_id, first.source_catalog, first.title),
            ("libredmm", "DEMO-101", "libredmm", "Synthetic title"),
        )
        self.assertEqual((first.year, first.genres), (2021, ("Action",)))
        self.assertEqual(self.combined.get_movie("DEMO101").provider, "libredmm-javinfo")
        self.assertEqual(self.combined.get_movie("fc2-1234567").source_catalog, "libredmm")
        self.assertEqual(
            [str(request.url) for request in self.requests],
            [
                "https://station.example.test:9443/api/v1/movies/DEMO-101",
                "https://station.example.test:9443/api/v1/movies/FC2-PPV-1234567",
            ],
        )
        self.assertTrue(all("x-javinfo-key" not in request.headers for request in self.requests))

    def test_only_proven_miss_uses_pinned_backup_and_keeps_actual_source(self):
        self.responses.extend(
            [
                miss(),
                httpx.Response(
                    200,
                    json={
                        "source": "javarch",
                        "result": {"dvdId": "FC2-PPV-1234567", "titleEn": "Backup"},
                    },
                ),
            ]
        )
        self.assert_lookup_error(
            MetadataErrorCode.NOT_FOUND, provider=self.standalone, identifier="FC2-1234567"
        )
        identity = self.combined.get_movie("FC2-1234567")
        self.assertEqual(
            (identity.provider, identity.source_catalog, identity.provider_id),
            ("libredmm-javinfo", "javarch", "FC2-PPV-1234567"),
        )
        self.assertEqual(self.combined.get_movie("FC2-1234567"), identity)
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(self.requests[1].url.path, "/movie")
        self.assertEqual(self.requests[1].headers["x-javinfo-key"], "synthetic-key")
        self.assertEqual(
            dict(self.requests[1].url.params),
            {"q": "FC2-PPV-1234567", "providers": "javdb,javarch"},
        )

    def test_technical_or_unverifiable_responses_never_use_backup_or_redirect(self):
        for response, code in (
            (
                httpx.Response(404, text="<html>missing route</html>"),
                MetadataErrorCode.MALFORMED_RESPONSE,
            ),
            (miss(detail="route not found"), MetadataErrorCode.MALFORMED_RESPONSE),
            (miss(movie={}), MetadataErrorCode.MALFORMED_RESPONSE),
            (httpx.Response(200, json={}), MetadataErrorCode.MALFORMED_RESPONSE),
            (movie("DEMO-102"), MetadataErrorCode.MALFORMED_RESPONSE),
            (
                httpx.Response(200, json={"movie": {"code": "DEMO-101"}, "err": "broken"}),
                MetadataErrorCode.MALFORMED_RESPONSE,
            ),
            (movie("DEMO-101", title="x" * (512 * 1024)), MetadataErrorCode.RESPONSE_TOO_LARGE),
            (
                httpx.Response(301, headers={"Location": "https://other.example.test"}),
                MetadataErrorCode.PROVIDER_UNAVAILABLE,
            ),
            (httpx.Response(503), MetadataErrorCode.PROVIDER_UNAVAILABLE),
            (httpx.Response(403), MetadataErrorCode.PERMISSION_DENIED),
            (httpx.ReadTimeout("private raw error"), MetadataErrorCode.TIMEOUT),
        ):
            with self.subTest(code=code):
                before = len(self.requests)
                self.responses.append(response)
                error = self.assert_lookup_error(code)
                self.assertNotIn("private raw error", str(error))
                self.assertEqual(len(self.requests), before + 1)

    def test_pending_polls_within_policy_and_is_not_a_miss(self):
        self.responses.extend([httpx.Response(202, headers={"Retry-After": "1"}), movie()])
        self.assertEqual(self.combined.get_movie("DEMO-101").source_catalog, "libredmm")
        self.assertEqual(self.waits, [1])
        self.responses.extend([httpx.Response(202), httpx.Response(202)])
        policy = replace(self.policy, max_provider_requests=3)
        self.assert_lookup_error(
            MetadataErrorCode.CATALOG_PENDING, identifier="DEMO-102", policy=policy
        )
        self.assertEqual(self.waits, [1, 1.5])
        self.responses.append(httpx.Response(202, headers={"Retry-After": "30"}))
        self.assert_lookup_error(MetadataErrorCode.CATALOG_PENDING, identifier="DEMO-103")
        self.assertEqual(self.waits, [1, 1.5])
        self.assertEqual(len(self.requests), 5)
        self.assertTrue(
            all(request.url.host == "station.example.test" for request in self.requests)
        )

    def test_retry_budget_and_rate_limit_do_not_trigger_unapproved_calls(self):
        self.responses.append(miss())
        self.assert_lookup_error(
            MetadataErrorCode.NOT_FOUND, policy=replace(self.policy, max_provider_requests=1)
        )
        self.responses.append(httpx.Response(202))
        self.assert_lookup_error(
            MetadataErrorCode.CATALOG_PENDING,
            identifier="DEMO-102",
            policy=replace(self.policy, retry_policy=RetryPolicy(0)),
        )
        self.responses.append(httpx.Response(429, headers={"Retry-After": "60"}))
        self.assert_lookup_error(MetadataErrorCode.RATE_LIMITED, identifier="DEMO-103")
        self.assert_lookup_error(MetadataErrorCode.RATE_LIMITED, identifier="DEMO-104")
        self.assertEqual(len(self.requests), 3)
        self.assertEqual(self.waits, [])

    def test_work_choice_requires_exact_variant_and_does_not_auto_pick(self):
        self.responses.append(works())
        with self.assertRaises(CatalogChoiceRequired) as raised:
            self.combined.get_movie("DEMO-101")
        self.assertEqual(
            [work.provider_id for work in raised.exception.candidates],
            ["DEMO-101~1234", "DEMO-101~5678"],
        )
        service = MetadataIdentificationService(MetadataProviderRegistry((self.combined,)))
        parsed = ParseResult("DEMO-101")
        result = service.identify(self.recognition, parsed, self.policy, search_year=2022)
        self.assertIs(result.status, MetadataIdentificationStatus.NEED_CONFIRM)
        self.assertIsNone(result.identity)
        self.assertEqual(
            [item.candidate.provider_id for item in result.match.candidate_scores],
            ["DEMO-101~5678"],
        )
        wrong_year = service.identify(self.recognition, parsed, self.policy, search_year=2023)
        self.assertIs(wrong_year.status, MetadataIdentificationStatus.NOT_FOUND)
        self.responses.extend(
            [
                movie("DEMO-101", pseudo_code="DEMO-101~1234"),
                miss(),
                movie("DEMO-101", pseudo_code="DEMO-101~5678"),
            ]
        )
        self.assert_lookup_error(MetadataErrorCode.MALFORMED_RESPONSE, identifier="DEMO-101~5678")
        self.assert_lookup_error(MetadataErrorCode.NOT_FOUND, identifier="DEMO-101~5678")
        result = service.identify_by_provider_id(
            self.recognition, "DEMO-101~5678", MediaType.MOVIE, self.policy, force_refresh=True
        )
        self.assertEqual(result.identity.provider_id, "DEMO-101~5678")
        self.assertEqual(result.identity.source_catalog, "libredmm")
        self.assertEqual(len(self.requests), 4)
        self.assertTrue(self.requests[-1].url.path.endswith("/DEMO-101~5678"))

    def test_invalid_input_and_ambiguous_filename_send_nothing(self):
        for identifier in ("anything", "../DEMO-101", "DEMO-101?x=2", "DEMO-101~unknown"):
            self.assert_lookup_error(MetadataErrorCode.INVALID_REQUEST, identifier=identifier)
        service = MetadataIdentificationService(MetadataProviderRegistry((self.combined,)))
        result = service.identify(
            self.recognition,
            ParseResult("ignored", original_filename="DEMO-101 + DEMO-102.mkv", extension="mkv"),
            self.policy,
        )
        self.assertIs(result.status, MetadataIdentificationStatus.NOT_FOUND)
        self.assertEqual(self.requests, [])

    def test_only_deployment_chooses_station_and_standalone_requires_no_key(self):
        for url in (
            "",
            "http://bad.example",
            "https://bad.example/v1",
            "https://a:hide@bad.example",
            "https://bad.example?key=hide",
            "https://bad.example:65536",
        ):
            with self.subTest(url=url), self.assertRaises(MetadataProviderBootstrapError) as raised:
                metadata_provider_registry_from_environment(
                    ("libredmm",), environ={"LIBREDMM_BASE_URL": url}
                )
            self.assertEqual(raised.exception.category, "provider_not_configured")
            self.assertNotIn("hide", str(raised.exception))
        with self.assertRaises(MetadataProviderBootstrapError) as raised:
            metadata_provider_registry_from_environment(("libredmm-javinfo",), environ={})
        self.assertEqual(raised.exception.category, "missing_credential")
        with patch(
            "mediaflow.infrastructure.metadata_provider_bootstrap.LibreDmmSession",
            return_value=self.session,
        ) as build:
            standalone = metadata_provider_registry_from_environment(
                ("libredmm",), environ={}
            ).resolve("libredmm")
            self.assertIsNone(standalone.probe_connection)
            self.assertEqual(build.call_args.args[0].base_url, "https://www.libredmm.com")
            build.reset_mock()
            with patch.dict(
                "os.environ",
                {"LIBREDMM_BASE_URL": self.config.base_url, "JAVINFO_API_KEY": "synthetic-key"},
                clear=True,
            ):
                factory = LazyMetadataProviderRegistryFactory()
                first = factory(("libredmm",)).resolve("libredmm")
                second = factory(("libredmm-javinfo",)).resolve("libredmm-javinfo")
                self.responses.append(movie())
                self.assertEqual(first.get_movie("DEMO-101").source_catalog, "libredmm")
                self.assertEqual(second.get_movie("DEMO-101").source_catalog, "libredmm")
            build.assert_called_once_with(self.config)
