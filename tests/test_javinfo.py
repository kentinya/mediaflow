from __future__ import annotations

import unittest
from dataclasses import replace
from unittest.mock import patch

import httpx

from mediaflow.application.metadata import MetadataIdentificationService, MetadataProviderRegistry
from mediaflow.domain.catalog_number import filename_catalog_numbers, normalize_catalog_number
from mediaflow.domain.metadata import (
    MediaQueryType,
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
from mediaflow.infrastructure.metadata_provider_bootstrap import (
    LazyMetadataProviderRegistryFactory,
    MetadataProviderBootstrapError,
    metadata_provider_registry_from_environment,
)
from mediaflow.infrastructure.tmdb import HttpxTransport


def _release(code="DEMO-123", source="fanza"):
    return {
        "source": source,
        "result": {
            "dvdId": code,
            "titleJa": "架空作品",
            "titleEn": "Synthetic title",
            "releaseDate": "2021-02-18T18:30:00.000Z",
            "categories": ["Category", None, "Category"],
            "jacketFullUrl": "https://example.invalid/do-not-retain",
            "extra": {"streams": ["https://example.invalid/private"]},
        },
    }


class JavinfoTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.responses = []
        self.waits = []
        self.config = JavinfoConfig("synthetic-key")
        client = httpx.Client(transport=httpx.MockTransport(self._request))
        self.addCleanup(client.close)
        self.session = JavinfoSession(
            self.config,
            HttpxTransport(self.config, client=client, provider_name="javinfo"),
            sleeper=self.waits.append,
        )
        self.provider = JavinfoProvider(self.session)
        self.policy = MetadataPolicy("catalog", "javinfo", language="ja")
        self.recognition = RecognitionResult(
            RecognitionType("custom-catalog", "Catalog"),
            "catalog-rule",
            1,
            RecognitionStatus.MATCHED,
        )
        self.service = MetadataIdentificationService(MetadataProviderRegistry((self.provider,)))

    def _request(self, request):
        self.calls.append(request)
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

    def _identify(self, filename, **kwargs):
        return self.service.identify(
            self.recognition,
            ParseResult("Unrelated parsed title", original_filename=filename, extension="mkv"),
            self.policy,
            **kwargs,
        )

    def test_normalization_preserves_identity_boundaries(self):
        self.assertEqual(normalize_catalog_number("  demo012 "), "DEMO-012")
        self.assertNotEqual(
            normalize_catalog_number("demo-12"), normalize_catalog_number("demo-012")
        )
        self.assertIsNone(normalize_catalog_number("DEMO-12/ABC-12"))
        self.assertEqual(
            filename_catalog_numbers("[demo_123] Demo-123 1080p.mkv", "mkv"), ("DEMO-123",)
        )
        self.assertEqual(filename_catalog_numbers("Demo123.MKV", "mkv"), ("DEMO-123",))
        self.assertEqual(filename_catalog_numbers("FC2-PPV-123.mkv", "mkv"), ())
        self.assertEqual(filename_catalog_numbers("AAAAA-DEMO-1234x.mkv", "mkv"), ())

    def test_fc2_aliases_normalize_without_matching_partial_or_distinct_numbers(self):
        for value in ("fc2-1234567", "Fc2_ppv_1234567", "PPV-1234567"):
            self.assertEqual(normalize_catalog_number(value), "FC2-PPV-1234567")
        self.assertIsNone(normalize_catalog_number("PPV-123"))
        self.assertIsNone(normalize_catalog_number("FC2-PPV-1234567890"))
        self.assertEqual(
            filename_catalog_numbers("[fc2_1234567] FC2-PPV-1234567.1080p.mkv", "mkv"),
            ("FC2-PPV-1234567",),
        )
        self.assertEqual(
            filename_catalog_numbers("DEMO-123 + FC2-PPV-1234567.mkv", "mkv"),
            ("DEMO-123", "FC2-PPV-1234567"),
        )
        self.assertEqual(filename_catalog_numbers("FC2-PPV-1234567x.mkv", "mkv"), ())

    def test_pinned_catalogs_verify_own_source_and_number_and_do_not_share_results(self):
        cases = (
            ("javinfo", "fanza", "DEMO-123", "demo_123"),
            ("javinfo-javbus", "javbus", "DEMO-123", "DEMO-123"),
            ("javinfo-javdb", "javdb", "FC2-PPV-1234567", "FC2-1234567"),
            ("javinfo-javarch", "javarch", "FC2-PPV-1234567", "PPV-1234567"),
        )
        for provider_id, source, code, echoed_code in cases:
            with self.subTest(provider=provider_id):
                provider = JavinfoProvider(self.session, provider_id)
                self.responses.append(httpx.Response(200, json=_release(echoed_code, source)))
                self.assertEqual(provider.get_movie(code).provider_id, code)
                self.assertEqual(provider.get_movie(code).provider, provider_id)
                self.assertEqual(dict(self.calls[-1].url.params), {"q": code, "providers": source})
        self.assertEqual(len(self.calls), len(cases))

        provider = JavinfoProvider(self.session, "javinfo-javarch")
        for response, expected in (
            (_release("FC2-1234567", "javdb"), MetadataErrorCode.MALFORMED_RESPONSE),
            (_release("FC2-1234568", "javarch"), MetadataErrorCode.NOT_FOUND),
        ):
            self.responses.append(httpx.Response(200, json=response))
            with self.assertRaises(MetadataError) as failed:
                provider.get_movie("FC2-1234567", force_refresh=True)
            self.assertEqual(failed.exception.code, expected)
        self.assertEqual(len(self.calls), 6)

    def test_catalog_scope_miss_never_calls_another_catalog(self):
        for provider_id, code in (
            ("javinfo", "FC2-1234567"),
            ("javinfo-javbus", "FC2-1234567"),
            ("javinfo-javarch", "DEMO-123"),
        ):
            with self.subTest(provider=provider_id):
                provider = JavinfoProvider(self.session, provider_id)
                with self.assertRaises(MetadataError) as failed:
                    provider.get_movie(code)
                self.assertEqual(failed.exception.code, MetadataErrorCode.NOT_FOUND)
        self.assertEqual(self.calls, [])

    def test_multi_catalog_pins_one_applicable_set_per_number_and_records_winner(self):
        provider = JavinfoProvider(self.session, "javinfo-multi")
        cases = [
            ("DEMO-123", "fanza,javbus,javdb", "javbus", "DEMO-123"),
            ("fc2-1234567", "javdb,javarch", "javarch", "FC2-PPV-1234567"),
        ]
        for number, catalogs, winner, canonical in cases:
            with self.subTest(number=number):
                self.responses.append(httpx.Response(200, json=_release(canonical, winner)))
                found = provider.get_movie(number)
                self.assertEqual(found.provider_id, canonical)
                self.assertEqual(found.provider, "javinfo-multi")
                self.assertEqual(found.source_catalog, winner)
                self.assertEqual(provider.get_movie(canonical), found)
                self.assertEqual(
                    dict(self.calls[-1].url.params), {"q": canonical, "providers": catalogs}
                )
        self.assertEqual(len(self.calls), 2)

    def test_multi_catalog_misses_mismatches_and_wrong_sources_do_not_fan_out_again(self):
        provider = JavinfoProvider(self.session, "javinfo-multi")
        for response, code in (
            (httpx.Response(404), MetadataErrorCode.NOT_FOUND),
            (
                httpx.Response(200, json=_release("FC2-1234568", "javarch")),
                MetadataErrorCode.NOT_FOUND,
            ),
            (
                httpx.Response(200, json=_release("FC2-1234567", "fanza")),
                MetadataErrorCode.MALFORMED_RESPONSE,
            ),
        ):
            self.responses.append(response)
            calls_before = len(self.calls)
            with self.assertRaises(MetadataError) as failed:
                provider.get_movie("FC2-1234567", force_refresh=True)
            self.assertEqual(failed.exception.code, code)
            self.assertEqual(len(self.calls), calls_before + 1)
            self.assertEqual(self.calls[-1].url.params["providers"], "javdb,javarch")

    def test_service_factory_shares_account_across_lazily_selected_catalogs(self):
        factory = LazyMetadataProviderRegistryFactory(metadata_provider_registry_from_environment)
        with (
            patch.dict("os.environ", {"JAVINFO_API_KEY": "synthetic-key"}, clear=True),
            patch(
                "mediaflow.infrastructure.metadata_provider_bootstrap.JavinfoSession",
                return_value=self.session,
            ) as make_session,
        ):
            registry = factory.deferred(("javinfo", "javinfo-javarch"))
            first = registry.resolve("javinfo")
            second = registry.resolve("javinfo-javarch")
        make_session.assert_called_once()
        self.responses.append(httpx.Response(402))
        for provider, number in ((first, "DEMO-123"), (second, "FC2-1234567")):
            with self.assertRaises(MetadataError) as failed:
                provider.get_movie(number)
            self.assertEqual(failed.exception.code, MetadataErrorCode.BILLING_REQUIRED)
        self.assertEqual(len(self.calls), 1)

    def test_success_uses_one_exact_number_and_keeps_recognition_identity(self):
        self.responses.append(httpx.Response(200, json=_release("demo_123")))
        found = self._identify("[Private group] Demo-123.1080p.mkv")
        self.assertEqual(found.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(found.query, "DEMO-123")
        self.assertEqual(found.lookup_media_type, MediaType.MOVIE)
        identity = found.identity
        self.assertEqual(identity.recognition_type_id, "custom-catalog")
        self.assertEqual(identity.title, "架空作品")
        self.assertEqual(identity.provider_id, "DEMO-123")
        self.assertEqual(identity.year, 2021)
        self.assertEqual(identity.release_date, "2021-02-18")
        self.assertEqual(identity.genres, ("Category",))
        self.assertEqual(identity.matched_by, "exact_catalog_number")
        self.assertIsNone(identity.poster_path)
        self.assertNotIn("example.invalid", repr(identity))
        self.assertNotIn("synthetic-key", repr(self.config))
        self.assertEqual(self._identify("demo123.mkv"), found)
        self.assertEqual(len(self.calls), 1)
        request = self.calls[0]
        self.assertEqual(request.url.host, "api.javinfo.dev")
        self.assertEqual(request.url.path, "/movie")
        self.assertEqual(dict(request.url.params), {"q": "DEMO-123", "providers": "fanza"})
        self.assertEqual(request.headers["x-javinfo-key"], "synthetic-key")
        self.assertNotIn("synthetic-key", str(request.url))

    def test_unique_filename_is_required_and_near_match_is_not_adopted(self):
        for name in ("No number.mkv", "DEMO-123 + DEMO-124.mkv"):
            result = self._identify(name)
            self.assertEqual(result.status, MetadataIdentificationStatus.NOT_FOUND)
            self.assertIsNone(result.identity)
            self.assertTrue(result.match.reasons)
        self.assertEqual(self.calls, [])
        self.responses.append(httpx.Response(200, json=_release("DEMO-124")))
        result = self._identify("DEMO-123.mkv")
        self.assertEqual(result.status, MetadataIdentificationStatus.NOT_FOUND)
        self.assertEqual(result.query, "DEMO-123")
        self.assertIsNone(result.identity)

    def test_explicit_correction_never_looks_up_the_original_filename(self):
        parsed = ParseResult("test124", original_filename="TEST-123.mkv", extension="mkv")
        self.responses.append(httpx.Response(200, json=_release("test124")))
        found = self.service.identify(
            self.recognition,
            parsed,
            self.policy,
            search_year=2021,
            media_type_override=MediaType.MOVIE,
        )
        self.assertEqual(found.identity.provider_id, "TEST-124")
        self.assertEqual(self.calls[0].url.params["q"], "TEST-124")
        self.assertEqual(self.provider.search_movie(parsed, self.policy)[0].provider_id, "TEST-124")
        self.assertEqual(self.provider.search_movie(replace(parsed, year=2022), self.policy), ())
        self.assertEqual(
            self.provider.search_movie(replace(parsed, title_candidate="no id"), self.policy), ()
        )
        self.assertEqual(len(self.calls), 1)

    def test_mixed_catalog_policy_auto_ignores_tv_evidence_but_tv_only_does_not_query(self):
        parsed = ParseResult(
            "any", original_filename="DEMO-123.S01E01.mkv", extension="mkv", season=1
        )
        self.responses.append(httpx.Response(200, json=_release()))
        auto = self.service.identify(self.recognition, parsed, self.policy)
        self.assertEqual(auto.lookup_media_type, MediaType.MOVIE)
        self.assertIsNotNone(auto.identity)
        tv = self.service.identify(
            self.recognition, parsed, replace(self.policy, media_query_type=MediaQueryType.TV)
        )
        self.assertEqual(tv.error.code, MetadataErrorCode.UNSUPPORTED_OPERATION)
        self.assertEqual(len(self.calls), 1)

    def test_http_failures_do_not_become_empty_results(self):
        for response, code in (
            (httpx.Response(401, text="secret"), MetadataErrorCode.AUTHENTICATION_FAILED),
            (httpx.Response(429, headers={"Retry-After": "60"}), MetadataErrorCode.RATE_LIMITED),
            (httpx.Response(200, content=b"not json"), MetadataErrorCode.MALFORMED_RESPONSE),
            (
                httpx.Response(200, json={"source": "dmm", "result": {}}),
                MetadataErrorCode.MALFORMED_RESPONSE,
            ),
            (
                httpx.Response(200, content=b"x" * (512 * 1024 + 1)),
                MetadataErrorCode.RESPONSE_TOO_LARGE,
            ),
            (httpx.ReadTimeout("secret"), MetadataErrorCode.TIMEOUT),
            (httpx.ConnectError("secret"), MetadataErrorCode.CONNECTION_FAILED),
        ):
            with self.subTest(code=code):
                self.responses.append(response)
                failed = self._identify("DEMO-123.mkv")
                self.assertEqual(failed.status, MetadataIdentificationStatus.PROVIDER_ERROR)
                self.assertEqual(failed.error.code, code)
                self.assertNotIn("secret", str(failed.error))
        self.assertEqual(len(self.calls), 7)
        self.assertEqual(self.waits, [])

    def test_insufficient_credit_does_not_repeat_calls_for_sibling_files(self):
        self.responses.append(httpx.Response(402, text="secret"))
        for code in ("DEMO-123", "DEMO-124"):
            failed = self._identify(f"{code}.mkv")
            self.assertEqual(failed.error.code, MetadataErrorCode.BILLING_REQUIRED)
            self.assertFalse(failed.error.workflow_retryable)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.waits, [])
        other = JavinfoProvider(self.session, "javinfo-javarch")
        with self.assertRaises(MetadataError) as failed:
            other.get_movie("FC2-1234567")
        self.assertEqual(failed.exception.code, MetadataErrorCode.BILLING_REQUIRED)
        self.assertEqual(len(self.calls), 1)

    def test_404_is_cached_until_explicit_refresh_and_503_retry_is_bounded(self):
        self.responses.append(httpx.Response(404))
        self.assertEqual(
            self._identify("DEMO-123.mkv").status, MetadataIdentificationStatus.NOT_FOUND
        )
        self.assertEqual(
            self._identify("DEMO-123.mkv").status, MetadataIdentificationStatus.NOT_FOUND
        )
        self.assertEqual(len(self.calls), 1)
        self.responses.extend(
            (
                httpx.Response(503, headers={"Retry-After": "1"}),
                httpx.Response(200, json=_release()),
            )
        )
        self.assertIsNotNone(self._identify("DEMO-123.mkv", force_refresh=True).identity)
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.waits, [1])

    def test_free_connectivity_uses_profile_and_returns_no_account_data(self):
        self.responses.append(httpx.Response(200, json={"balance": 0, "rpm": 2, "hasPaid": False}))
        self.assertIsNone(
            self.provider.probe_connection(replace(self.policy, retry_policy=RetryPolicy(0)))
        )
        self.assertEqual(self.calls[0].url.path, "/profile")
        self.assertFalse(self.calls[0].url.params)

    def test_direct_id_is_exact_and_does_not_accept_a_path(self):
        self.responses.append(httpx.Response(200, json=_release()))
        result = self.service.identify_by_provider_id(
            self.recognition,
            "demo123",
            MediaType.MOVIE,
            self.policy,
        )
        self.assertEqual(result.identity.provider_id, "DEMO-123")
        with self.assertRaises(MetadataError) as invalid:
            self.provider.get_movie("../DEMO-123")
        self.assertEqual(invalid.exception.code, MetadataErrorCode.INVALID_REQUEST)
        self.assertEqual(len(self.calls), 1)


class MixedRegistryTests(unittest.TestCase):
    def test_requested_provider_lazily_reuses_its_cache_without_other_credentials(self):
        built = []
        env = {"TMDB_ACCESS_TOKEN": "synthetic-tmdb"}

        def build(ids):
            built.append(ids)
            return metadata_provider_registry_from_environment(ids, environ=env)

        factory = LazyMetadataProviderRegistryFactory(build)
        with self.assertRaises(MetadataProviderBootstrapError) as unavailable:
            factory(("javinfo",))
        self.assertEqual(unavailable.exception.category, "missing_credential")
        self.assertIn("JAVINFO_API_KEY", unavailable.exception.next_action)
        deferred = factory.deferred(("tmdb", "javinfo"))
        self.assertEqual(built, [("javinfo",)])
        tmdb = deferred.resolve("tmdb")
        self.assertIs(factory(("tmdb",)).resolve("tmdb"), tmdb)
        env["JAVINFO_API_KEY"] = "synthetic-javinfo"
        combined = factory(("tmdb", "javinfo"))
        self.assertIs(combined.resolve("tmdb"), tmdb)
        self.assertIs(deferred.resolve("javinfo"), combined.resolve("javinfo"))
        self.assertEqual(built, [("javinfo",), ("tmdb",), ("javinfo",)])
