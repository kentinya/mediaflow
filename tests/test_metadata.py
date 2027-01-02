from __future__ import annotations

import threading
import unittest
from dataclasses import replace
from unittest.mock import Mock

from mediaflow.application.classification import (
    ClassificationPolicyRegistry,
    ClassificationPreviewService,
)
from mediaflow.application.media_parser import MediaParserService
from mediaflow.application.metadata import (
    CandidateMatcher,
    MetadataCache,
    MetadataCacheKey,
    MetadataIdentificationService,
    MetadataProviderRegistry,
    _title_variants,
)
from mediaflow.application.strategy_test import strategy_runner_from_configuration
from mediaflow.domain.classification import ClassificationContext, ClassificationStatus
from mediaflow.domain.metadata import (
    CandidateMatchStatus,
    EpisodeIdentity,
    MediaCandidate,
    MediaIdentity,
    MediaQueryType,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    MetadataIdentificationStatus,
    MetadataPolicy,
    ProviderCapabilities,
    RetryPolicy,
)
from mediaflow.domain.naming import NamingResult
from mediaflow.domain.parser import (
    EvidenceConfidence,
    EvidenceSource,
    FileContext,
    ParseEvidence,
    ParseResult,
)
from mediaflow.domain.recognition import RecognitionResult, RecognitionType
from mediaflow.infrastructure.metadata_provider_bootstrap import (
    LazyMetadataProviderRegistryFactory,
)
from mediaflow.infrastructure.strategy_configuration import development_strategy_configuration
from mediaflow.infrastructure.tmdb import TMDBClient, TMDBConfig, TMDBProvider


class FakeResponse:
    def __init__(self, status: int, payload=None, headers=None, json_error=None) -> None:
        self.status_code = status
        self.payload = payload
        self.headers = headers or {}
        self.json_error = json_error

    def json(self):
        if self.json_error:
            raise self.json_error
        return self.payload


class FakeTransport:
    def __init__(self, responses) -> None:
        self.responses = list(responses)
        self.calls = []

    def request(self, method, url, *, params, headers, timeout):
        self.calls.append((method, url, params, headers, timeout))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


class BlockingTransport:
    def __init__(self) -> None:
        self.active = 0
        self.maximum = 0
        self.lock = threading.Lock()
        self.reached_limit = threading.Event()
        self.release = threading.Event()

    def request(self, method, url, *, params, headers, timeout):
        with self.lock:
            self.active += 1
            self.maximum = max(self.maximum, self.active)
            if self.active == 2:
                self.reached_limit.set()
        self.release.wait(2)
        with self.lock:
            self.active -= 1
        return FakeResponse(200, {"ok": True})


def config(**changes) -> TMDBConfig:
    return replace(TMDBConfig("super-secret-token"), **changes)


def policy(media_type=MediaType.MOVIE, **changes) -> MetadataPolicy:
    query_type = {
        MediaType.MOVIE: MediaQueryType.MOVIE,
        MediaType.TV: MediaQueryType.TV,
    }[media_type]
    return replace(
        MetadataPolicy("metadata", "tmdb", media_query_type=query_type),
        **changes,
    )


class MetadataPolicyQueryTypeTests(unittest.TestCase):
    def test_query_type_is_the_only_control_and_legacy_media_type_is_ignored(self) -> None:
        legacy = MetadataPolicy("legacy", "tmdb", media_type=MediaType.MOVIE)
        self.assertIs(legacy.query_type, MediaQueryType.AUTO)
        self.assertTrue(legacy.allows_media_type(MediaType.MOVIE))
        self.assertTrue(legacy.allows_media_type(MediaType.TV))

        movie = MetadataPolicy(
            "movie",
            "tmdb",
            media_type=MediaType.TV,
            media_query_type=MediaQueryType.MOVIE,
        )
        self.assertIs(movie.query_type, MediaQueryType.MOVIE)
        self.assertTrue(movie.allows_media_type(MediaType.MOVIE))
        self.assertFalse(movie.allows_media_type(MediaType.TV))

        tv = MetadataPolicy("tv", "tmdb", media_query_type=MediaQueryType.TV)
        self.assertTrue(tv.allows_media_type(MediaType.TV))
        self.assertFalse(tv.allows_media_type(MediaType.MOVIE))

        none = MetadataPolicy("none", "tmdb", media_query_type=MediaQueryType.NONE)
        self.assertFalse(none.allows_media_type(MediaType.MOVIE))
        self.assertFalse(none.allows_media_type(MediaType.TV))


class TMDBClientTests(unittest.TestCase):
    def test_bearer_auth_endpoint_parameters_and_timeout(self) -> None:
        transport = FakeTransport((FakeResponse(200, {"results": [], "total_pages": 1}),))
        client = TMDBClient(config(), transport)
        client.get("search/movie", {"query": "The Matrix", "language": "en-US"})
        method, url, params, headers, timeout = transport.calls[0]
        self.assertEqual(method, "GET")
        self.assertEqual(url, "https://api.themoviedb.org/3/search/movie")
        self.assertEqual(params["query"], "The Matrix")
        self.assertEqual(headers["Authorization"], "Bearer super-secret-token")
        self.assertEqual(timeout, (5, 10))

    def test_429_retry_after_and_5xx_retry_are_bounded(self) -> None:
        transport = FakeTransport(
            (
                FakeResponse(429, {}, {"Retry-After": "0.25"}),
                FakeResponse(503, {}),
                FakeResponse(200, {"ok": True}),
            )
        )
        delays = []
        payload = TMDBClient(config(retry_count=2), transport, delays.append).get("movie/603")
        self.assertEqual(payload, {"ok": True})
        self.assertEqual(delays, [0.25, 0.2])
        self.assertEqual(len(transport.calls), 3)

    def test_timeout_connection_and_http_errors_are_unified(self) -> None:
        cases = (
            (TimeoutError(), MetadataErrorCode.TIMEOUT),
            (OSError(), MetadataErrorCode.CONNECTION_FAILED),
            (FakeResponse(401, {}), MetadataErrorCode.AUTHENTICATION_FAILED),
            (FakeResponse(403, {}), MetadataErrorCode.PERMISSION_DENIED),
            (FakeResponse(404, {}), MetadataErrorCode.NOT_FOUND),
        )
        for response, expected in cases:
            with self.subTest(expected=expected), self.assertRaises(MetadataError) as caught:
                TMDBClient(config(retry_count=0), FakeTransport((response,))).get("movie/1")
            self.assertEqual(caught.exception.code, expected)

    def test_invalid_json_and_shape_are_malformed(self) -> None:
        for response in (
            FakeResponse(200, json_error=ValueError("bad token")),
            FakeResponse(200, []),
        ):
            with self.subTest(response=response), self.assertRaises(MetadataError) as caught:
                TMDBClient(config(), FakeTransport((response,))).get("movie/1")
            self.assertEqual(caught.exception.code, MetadataErrorCode.MALFORMED_RESPONSE)
            self.assertNotIn("super-secret-token", str(caught.exception))

    def test_configuration_redacts_secret(self) -> None:
        value = config()
        self.assertNotIn("super-secret-token", repr(value))
        self.assertIn("***", repr(value))

    def test_request_concurrency_is_bounded(self) -> None:
        transport = BlockingTransport()
        client = TMDBClient(config(max_concurrency=2), transport)
        threads = [
            threading.Thread(target=client.get, args=(f"movie/{number}",)) for number in range(4)
        ]
        for thread in threads:
            thread.start()
        self.assertTrue(transport.reached_limit.wait(1))
        self.assertEqual(transport.maximum, 2)
        transport.release.set()
        for thread in threads:
            thread.join(2)
        self.assertEqual(transport.maximum, 2)


class TMDBProviderTests(unittest.TestCase):
    def test_lazy_service_registry_reuses_the_same_provider_metadata_cache(self) -> None:
        transport = FakeTransport((FakeResponse(200, {"total_pages": 1, "results": []}),))
        provider = TMDBProvider(TMDBClient(config(), transport))
        factory_calls = []

        def builder(provider_ids):
            factory_calls.append(tuple(provider_ids))
            return MetadataProviderRegistry((provider,))

        factory = LazyMetadataProviderRegistryFactory(builder)
        parsed = ParseResult("Cached title")
        first = factory(("tmdb",)).resolve("tmdb").search_movie(parsed, policy())
        second = factory(("tmdb",)).resolve("tmdb").search_movie(parsed, policy())

        self.assertEqual(first, second)
        self.assertEqual(factory_calls, [("tmdb",)])
        self.assertEqual(len(transport.calls), 1)

    def test_managed_policy_controls_request_timeout_retry_and_retry_after_cap(self) -> None:
        transport = FakeTransport(
            (
                FakeResponse(429, {}, {"Retry-After": "9"}),
                TimeoutError(),
                FakeResponse(200, {"total_pages": 1, "results": []}),
            )
        )
        delays = []
        provider = TMDBProvider(
            TMDBClient(
                config(request_timeout=3, retry_count=0, retry_base_delay=0, retry_max_delay=0),
                transport,
                delays.append,
            )
        )

        result = provider.search_movie(
            ParseResult("Example"),
            policy(
                timeout=17,
                retry_policy=RetryPolicy(retry_count=2, base_delay=0.4, max_delay=0.5),
            ),
        )

        self.assertEqual(result, ())
        self.assertEqual(len(transport.calls), 3)
        self.assertEqual([call[4] for call in transport.calls], [(5, 17)] * 3)
        self.assertEqual(delays, [0.5, 0.5])

    def test_region_search_date_is_not_mapped_as_canonical_year(self) -> None:
        transport = FakeTransport(
            (
                FakeResponse(
                    200,
                    {
                        "total_pages": 1,
                        "results": [
                            {
                                "id": 129,
                                "title": "千与千寻",
                                "original_title": "千と千尋の神隠し",
                                "release_date": "2019-06-21",
                            }
                        ],
                    },
                ),
            )
        )
        candidate = TMDBProvider(TMDBClient(config(), transport)).search_movie(
            ParseResult("千与千寻", year=2001),
            policy(language="zh-CN", region="CN", max_search_pages=1),
        )[0]
        self.assertIsNone(candidate.canonical_year)
        self.assertEqual(candidate.regional_year, 2019)
        self.assertEqual(transport.calls[0][2]["primary_release_year"], 2001)
        self.assertEqual(transport.calls[0][2]["region"], "CN")

    def test_movie_search_pagination_mapping_and_cache(self) -> None:
        transport = FakeTransport(
            (
                FakeResponse(
                    200,
                    {
                        "total_pages": 2,
                        "results": [
                            {
                                "id": 1,
                                "title": "Wrong",
                                "original_title": "Wrong",
                                "release_date": "2000-01-01",
                            }
                        ],
                    },
                ),
                FakeResponse(
                    200,
                    {
                        "total_pages": 2,
                        "results": [
                            {
                                "id": 603,
                                "title": "The Matrix",
                                "original_title": "The Matrix",
                                "release_date": "1999-03-30",
                                "original_language": "en",
                                "alternative_titles": ["矩阵"],
                            }
                        ],
                    },
                ),
            )
        )
        provider = TMDBProvider(TMDBClient(config(), transport))
        parsed = ParseResult("The Matrix", year=1999)
        first = provider.search_movie(parsed, policy(max_search_pages=2))
        second = provider.search_movie(parsed, policy(max_search_pages=2))
        self.assertEqual([item.provider_id for item in first], ["1", "603"])
        self.assertEqual(first, second)
        self.assertEqual(len(transport.calls), 2)
        self.assertEqual(transport.calls[0][2]["primary_release_year"], 1999)
        self.assertEqual(first[1].alternative_titles, ("矩阵",))

    def test_force_refresh_and_cache_key_include_language_region_and_year(self) -> None:
        responses = tuple(FakeResponse(200, {"total_pages": 1, "results": []}) for _ in range(8))
        transport = FakeTransport(responses)
        provider = TMDBProvider(TMDBClient(config(), transport))
        parsed = ParseResult("Example", year=2024)
        provider.search_movie(parsed, policy(language="en-US", region="US"))
        provider.search_movie(parsed, policy(language="zh-CN", region="CN"))
        provider.search_movie(replace(parsed, year=2023), policy(language="en-US", region="US"))
        provider.search_movie(parsed, policy(language="en-US", region="US"), force_refresh=True)
        self.assertEqual(len(transport.calls), 8)
        self.assertEqual(transport.calls[2][2]["language"], "zh-CN")
        self.assertEqual(transport.calls[2][2]["region"], "CN")

    def test_movie_search_relaxes_primary_year_only_after_empty_strict_result(self) -> None:
        transport = FakeTransport(
            (
                FakeResponse(200, {"total_pages": 1, "results": []}),
                FakeResponse(
                    200,
                    {
                        "total_pages": 1,
                        "results": [
                            {
                                "id": 129,
                                "title": "千与千寻",
                                "original_title": "千と千尋の神隠し",
                                "release_date": "2019-06-21",
                            }
                        ],
                    },
                ),
            )
        )
        result = TMDBProvider(TMDBClient(config(), transport)).search_movie(
            ParseResult("千与千寻", year=2001),
            policy(language="zh-CN", region="CN", max_search_pages=1),
        )
        self.assertEqual(result[0].provider_id, "129")
        self.assertEqual(transport.calls[0][2]["primary_release_year"], 2001)
        self.assertNotIn("primary_release_year", transport.calls[1][2])

    def test_english_movie_fallback_is_one_page_and_does_not_relax_year(self) -> None:
        empty = FakeResponse(200, {"total_pages": 2, "results": []})
        transport = FakeTransport([empty, empty])
        provider = TMDBProvider(TMDBClient(config(language="zh-CN"), transport))
        parsed = ParseResult("Example", year=2024)
        localized = policy(region="CN")
        self.assertIsNone(
            provider.search_english(parsed, MediaType.MOVIE, replace(localized, language="en-GB"))
        )
        self.assertEqual((), provider.search_english(parsed, MediaType.MOVIE, localized))
        self.assertEqual((), provider.search_english(parsed, MediaType.MOVIE, localized))
        self.assertEqual(len(transport.calls), 1)
        self.assertEqual(
            {
                "query": "Example",
                "language": "en-US",
                "page": 1,
                "include_adult": "false",
                "primary_release_year": 2024,
                "region": "CN",
            },
            transport.calls[0][2],
        )
        self.assertEqual(
            (), provider.search_english(parsed, MediaType.MOVIE, localized, force_refresh=True)
        )
        self.assertEqual(len(transport.calls), 2)

    def test_movie_and_tv_details_map_internal_identity(self) -> None:
        movie = {
            "id": 603,
            "title": "矩阵",
            "original_title": "The Matrix",
            "release_date": "1999-03-30",
            "overview": "Overview",
            "genres": [{"id": 16, "name": "动画"}],
            "production_countries": [{"iso_3166_1": "JP", "name": "日本"}],
            "spoken_languages": [{"iso_639_1": "en"}],
            "alternative_titles": {"titles": [{"title": "Matrix"}]},
            "translations": {
                "translations": [
                    {"iso_639_1": "zh", "iso_3166_1": "CN", "data": {"title": "黑客帝国"}}
                ]
            },
            "external_ids": {"imdb_id": "tt0133093"},
        }
        tv = {
            "id": 1399,
            "name": "权力的游戏",
            "original_name": "Game of Thrones",
            "first_air_date": "2011-04-17",
            "genres": [{"name": "Drama"}],
            "origin_country": ["US"],
            "spoken_languages": [{"iso_639_1": "en"}],
            "alternative_titles": {"results": [{"title": "GOT"}]},
            "external_ids": {"imdb_id": "tt0944947"},
        }
        transport = FakeTransport((FakeResponse(200, movie), FakeResponse(200, tv)))
        provider = TMDBProvider(TMDBClient(config(), transport))
        movie_identity = provider.get_movie("603", policy())
        self.assertEqual(provider.get_movie("603", policy()), movie_identity)
        tv_identity = provider.get_tv("1399", policy(MediaType.TV))
        self.assertEqual(
            (
                movie_identity.title,
                movie_identity.original_title,
                movie_identity.genres,
                movie_identity.external_ids,
            ),
            ("矩阵", "The Matrix", ("Animation",), (("imdb_id", "tt0133093"),)),
        )
        self.assertEqual(movie_identity.translated_titles, ("黑客帝国",))
        self.assertEqual(
            transport.calls[0][2]["append_to_response"],
            "alternative_titles,translations,external_ids",
        )
        self.assertEqual(len(transport.calls), 2)
        self.assertEqual(
            (tv_identity.media_type, tv_identity.alternative_titles), (MediaType.TV, ("GOT",))
        )

    def test_localized_tmdb_genre_flows_into_development_classification_policy(self) -> None:
        details = {
            "id": 129,
            "title": "千与千寻",
            "original_title": "千と千尋の神隠し",
            "release_date": "2001-07-20",
            "genres": [{"id": 16, "name": "动画"}],
            "production_countries": [{"iso_3166_1": "JP", "name": "日本"}],
        }
        identity = TMDBProvider(
            TMDBClient(config(), FakeTransport((FakeResponse(200, details),)))
        ).get_movie("129", policy(language="zh-CN", region="CN"))
        policies = development_strategy_configuration().classification_policies
        classification = ClassificationPreviewService(
            ClassificationPolicyRegistry(policies)
        ).preview(
            ClassificationContext(
                RecognitionType("A", "A"),
                identity,
                ParseResult("千与千寻", year=2001),
                NamingResult("千与千寻 (2001)", "千与千寻 (2001).mkv"),
            ),
            "A",
        )
        self.assertEqual(("Animation",), identity.genres)
        self.assertEqual(("JP",), identity.countries)
        self.assertEqual(ClassificationStatus.CLASSIFIED, classification.status)
        self.assertEqual("anime-movie", classification.matched_rule_id)
        self.assertEqual("Movies/Anime", classification.relative_path)

    def test_tv_search_season_episode_and_external_id_endpoints(self) -> None:
        responses = (
            FakeResponse(
                200,
                {
                    "total_pages": 1,
                    "results": [
                        {
                            "id": 10,
                            "name": "Show",
                            "original_name": "Show",
                            "first_air_date": "2020-01-01",
                        }
                    ],
                },
            ),
            FakeResponse(
                200,
                {
                    "id": 10,
                    "name": "Show",
                    "season_number": 1,
                    "episodes": [
                        {"episode_number": 1, "name": "One"},
                        {"episode_number": 2, "name": "Two"},
                    ],
                },
            ),
            FakeResponse(
                200, {"id": 100, "episode_number": 2, "name": "Two", "air_date": "2020-01-02"}
            ),
            FakeResponse(
                200,
                {
                    "movie_results": [
                        {
                            "id": 603,
                            "title": "The Matrix",
                            "original_title": "The Matrix",
                            "release_date": "1999-01-01",
                        }
                    ],
                    "tv_results": [],
                },
            ),
        )
        transport = FakeTransport(responses)
        provider = TMDBProvider(TMDBClient(config(), transport))
        self.assertEqual(
            provider.search_tv(ParseResult("Show"), policy(MediaType.TV))[0].media_type,
            MediaType.TV,
        )
        self.assertEqual(
            tuple(
                item.episode
                for item in provider.get_season("10", 1, policy(MediaType.TV)).episode_metadata
            ),
            (1, 2),
        )
        self.assertEqual(
            provider.get_episode("10", 1, 2, policy(MediaType.TV)).episode_title, "Two"
        )
        self.assertEqual(
            provider.find_by_external_id("imdb_id", "tt0133093", policy())[0].provider_id, "603"
        )
        paths = [call[1].removeprefix("https://api.themoviedb.org/3/") for call in transport.calls]
        self.assertEqual(
            paths, ["search/tv", "tv/10/season/1", "tv/10/season/1/episode/2", "find/tt0133093"]
        )

    def test_malformed_candidate_and_unsupported_external_source(self) -> None:
        provider = TMDBProvider(
            TMDBClient(
                config(),
                FakeTransport(
                    (FakeResponse(200, {"total_pages": 1, "results": [{"title": "No ID"}]}),)
                ),
            )
        )
        with self.assertRaises(MetadataError) as caught:
            provider.search_movie(ParseResult("No ID"), policy())
        self.assertEqual(caught.exception.code, MetadataErrorCode.MALFORMED_RESPONSE)
        with self.assertRaises(MetadataError) as caught:
            provider.find_by_external_id("unsupported", "x", policy())
        self.assertEqual(caught.exception.code, MetadataErrorCode.UNSUPPORTED_OPERATION)


class CandidateMatcherTests(unittest.TestCase):
    def setUp(self) -> None:
        self.matcher = CandidateMatcher()
        self.policy = policy()

    def test_wrong_first_result_later_correct_result_is_selected(self) -> None:
        candidates = (
            MediaCandidate("tmdb", "1", MediaType.MOVIE, "The Matrix Resurrections", year=2021),
            MediaCandidate("tmdb", "603", MediaType.MOVIE, "The Matrix", year=1999),
        )
        result = self.matcher.match(ParseResult("The Matrix", year=1999), candidates, self.policy)
        self.assertEqual(result.status, CandidateMatchStatus.MATCHED)
        self.assertEqual(result.best_candidate.provider_id, "603")

    def test_same_title_different_year_original_and_alternative_titles(self) -> None:
        cases = (
            (
                ParseResult("Example", year=2024),
                (
                    MediaCandidate("tmdb", "1", MediaType.MOVIE, "Example", year=1999),
                    MediaCandidate("tmdb", "2", MediaType.MOVIE, "Example", year=2024),
                ),
                "2",
            ),
            (
                ParseResult("千と千尋の神隠し", year=2001),
                (
                    MediaCandidate(
                        "tmdb", "3", MediaType.MOVIE, "Spirited Away", "千と千尋の神隠し", 2001
                    ),
                ),
                "3",
            ),
            (
                ParseResult("Matrix", year=1999),
                (
                    MediaCandidate(
                        "tmdb",
                        "603",
                        MediaType.MOVIE,
                        "The Matrix",
                        year=1999,
                        alternative_titles=("Matrix",),
                    ),
                ),
                "603",
            ),
        )
        for parsed, candidates, expected in cases:
            with self.subTest(expected=expected):
                self.assertEqual(
                    self.matcher.match(parsed, candidates, self.policy).best_candidate.provider_id,
                    expected,
                )

    def test_missing_year_needs_confirmation_and_low_score_not_found(self) -> None:
        exact = self.matcher.match(
            ParseResult("The Matrix"),
            (MediaCandidate("tmdb", "603", MediaType.MOVIE, "The Matrix", year=1999),),
            self.policy,
        )
        low = self.matcher.match(
            ParseResult("Completely Different"),
            (MediaCandidate("tmdb", "1", MediaType.MOVIE, "Other"),),
            self.policy,
        )
        self.assertEqual(exact.status, CandidateMatchStatus.NEED_CONFIRM)
        self.assertEqual(low.status, CandidateMatchStatus.NOT_FOUND)

    def test_close_scores_are_ambiguous_and_order_is_deterministic(self) -> None:
        candidates = (
            MediaCandidate("tmdb", "20", MediaType.MOVIE, "Example", year=2024),
            MediaCandidate("tmdb", "10", MediaType.MOVIE, "Example", year=2024),
        )
        first = self.matcher.match(ParseResult("Example", year=2024), candidates, self.policy)
        second = self.matcher.match(
            ParseResult("Example", year=2024), tuple(reversed(candidates)), self.policy
        )
        self.assertEqual(first.status, CandidateMatchStatus.AMBIGUOUS)
        self.assertEqual(first, second)
        self.assertEqual(first.best_candidate.provider_id, "10")

    def test_localized_and_alternative_titles_are_strong_explainable_evidence(self) -> None:
        cases = (
            ("哈姆奈特", 2025, "Hamnet", ("哈姆奈特",)),
            ("千与千寻", 2001, "Spirited Away", ("千与千寻", "千と千尋の神隠し")),
        )
        for local_title, year, provider_title, alternatives in cases:
            with self.subTest(local_title=local_title):
                result = self.matcher.match(
                    ParseResult(local_title, year=year),
                    (
                        MediaCandidate(
                            "tmdb",
                            "858024",
                            MediaType.MOVIE,
                            provider_title,
                            year=year,
                            alternative_titles=alternatives,
                        ),
                    ),
                    self.policy,
                )
                self.assertEqual(result.status, CandidateMatchStatus.MATCHED)
                score = result.candidate_scores[0]
                self.assertEqual(score.matched_provider_title, local_title)
                self.assertEqual(score.matched_title_source, "alternative_title")
                self.assertIn("exact alternative_title match", score.components[0].reason)

    def test_same_year_without_title_evidence_does_not_match(self) -> None:
        result = self.matcher.match(
            ParseResult("完全不同的中文标题", year=2025),
            (MediaCandidate("tmdb", "1", MediaType.MOVIE, "Unrelated Film", year=2025),),
            self.policy,
        )
        self.assertEqual(result.status, CandidateMatchStatus.NOT_FOUND)

    def test_identical_alternative_titles_remain_ambiguous(self) -> None:
        candidates = tuple(
            MediaCandidate(
                "tmdb",
                str(number),
                MediaType.MOVIE,
                title,
                year=2025,
                alternative_titles=("同名电影",),
            )
            for number, title in ((1, "Film One"), (2, "Film Two"))
        )
        result = self.matcher.match(ParseResult("同名电影", year=2025), candidates, self.policy)
        self.assertEqual(result.status, CandidateMatchStatus.AMBIGUOUS)

    def test_canonical_year_outranks_regional_release_year(self) -> None:
        candidates = (
            MediaCandidate("tmdb", "535075", MediaType.MOVIE, "千与千寻诞生秘话", year=2001),
            MediaCandidate(
                "tmdb",
                "129",
                MediaType.MOVIE,
                "千与千寻",
                "千と千尋の神隠し",
                2001,
                canonical_release_date="2001-07-20",
                regional_release_date="2019-06-21",
            ),
        )
        result = self.matcher.match(ParseResult("千与千寻", year=2001), candidates, self.policy)
        self.assertEqual(result.status, CandidateMatchStatus.MATCHED)
        self.assertEqual(result.best_candidate.provider_id, "129")
        best = result.candidate_scores[0]
        self.assertTrue(best.exact_year)
        self.assertEqual(best.candidate.canonical_year, 2001)
        self.assertEqual(best.candidate.regional_year, 2019)
        self.assertIn("canonical year difference is 0", best.components[1].reason)
        self.assertEqual(
            next(item for item in best.components if item.name == "regional_year").score, 0
        )

    def test_regional_filename_year_does_not_redefine_canonical_identity(self) -> None:
        candidate = MediaCandidate(
            "tmdb",
            "129",
            MediaType.MOVIE,
            "千与千寻",
            year=2001,
            canonical_release_date="2001-07-20",
            regional_release_date="2019-06-21",
        )
        result = self.matcher.match(ParseResult("千与千寻", year=2019), (candidate,), self.policy)
        self.assertNotEqual(result.status, CandidateMatchStatus.MATCHED)
        self.assertFalse(result.candidate_scores[0].exact_year)

    def test_missing_local_year_has_no_date_penalty(self) -> None:
        candidate = MediaCandidate(
            "tmdb",
            "129",
            MediaType.MOVIE,
            "千与千寻",
            year=2001,
            regional_release_date="2019-06-21",
        )
        result = self.matcher.match(ParseResult("千与千寻"), (candidate,), self.policy)
        year = next(item for item in result.candidate_scores[0].components if item.name == "year")
        self.assertEqual(year.score, 0)

    def test_same_title_remake_uses_canonical_year(self) -> None:
        candidates = (
            MediaCandidate("tmdb", "1", MediaType.MOVIE, "Movie X", year=1999),
            MediaCandidate("tmdb", "2", MediaType.MOVIE, "Movie X", year=2024),
        )
        result = self.matcher.match(ParseResult("Movie X", year=2024), candidates, self.policy)
        self.assertEqual(result.best_candidate.provider_id, "2")


class BilingualTitleTests(unittest.TestCase):
    def test_bracketed_chinese_title_variants_keep_the_complete_title(self):
        for title, parts in (
            ("[三体] Three-Body", ("三体", "Three-Body")),
            (
                "[山间来信，海上回声] Echoes Across the Water",
                ("山间来信，海上回声", "Echoes Across the Water"),
            ),
            ("三体 Three-Body", ("三体", "Three-Body")),
            ("[亚当斯一家2] The Addams Family 2", ("亚当斯一家2", "The Addams Family 2")),
            ("亚当斯一家 2 The Addams Family 2", ("亚当斯一家 2", "The Addams Family 2")),
            ("A计划", ()),
            ("A计划2（终章）", ()),
            ("X战警", ()),
            ("星河 [回声] Echoes Across the Water", ()),
            ("[星河] Echoes (Across the Water)", ()),
            ("[星河 [回声]] Echoes Across the Water", ()),
            ("[原盘 中字] Echoes Across the Water", ()),
            ("[星河 Echoes Across the Water", ()),
            ("[星河] 2023", ()),
        ):
            with self.subTest(title=title):
                self.assertEqual((title, *parts), _title_variants(title))

    def test_either_complete_movie_title_earns_title_and_parse_points_once(self):
        filename = "吉星拱照.The.Fun, the.Luck, and.the.Tycoon.1990.iso"
        parsed = MediaParserService().parse(FileContext("local", "source", filename, filename))
        chinese, english = "吉星拱照", "The Fun, the Luck, and the Tycoon"
        matcher = CandidateMatcher()
        for title, original_title in ((chinese, None), (english, None), (chinese, english)):
            with self.subTest(title=title, original_title=original_title):
                candidate = MediaCandidate(
                    "tmdb", "1", MediaType.MOVIE, title, original_title, 1990
                )
                matched = matcher.match(parsed, (candidate,), policy())
                (score,) = matched.candidate_scores
                self.assertEqual(CandidateMatchStatus.MATCHED, matched.status)
                self.assertEqual(100, score.total_score)
                self.assertEqual(title, score.matched_local_title)
                self.assertEqual(title, score.matched_provider_title)
                self.assertEqual(
                    [("title", 65), ("parse_evidence", 10)],
                    [
                        (part.name, part.score)
                        for part in score.components
                        if part.name in {"title", "parse_evidence"}
                    ],
                )

    @staticmethod
    def tv(provider_id, title, year, **extra):
        return {"id": provider_id, "name": title, "first_air_date": f"{year}-01-01", **extra}

    @staticmethod
    def search(*candidates):
        return FakeResponse(200, {"results": list(candidates), "total_pages": 1})

    def identify(self, filename, responses, **limits):
        transport = FakeTransport(responses)
        provider = TMDBProvider(TMDBClient(config(), transport))
        parsed = MediaParserService().parse(FileContext("local", "source", filename, filename))
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            RecognitionResult(RecognitionType("B", "TV"), "rule-tv"),
            parsed,
            policy(MediaType.TV, **limits),
        )
        self.assertEqual([], transport.responses)
        return result, transport.calls

    @staticmethod
    def searches(calls):
        return [
            (params["query"], params.get("first_air_date_year"))
            for _, url, params, _, _ in calls
            if url.endswith("/search/tv")
        ]

    @staticmethod
    def season(*episodes):
        return FakeResponse(
            200,
            {
                "name": "Season 1",
                "episodes": [
                    {"episode_number": number, "name": f"Episode {number}"} for number in episodes
                ],
            },
        )

    def test_yearless_bilingual_episodes_earn_parse_and_verified_season_evidence_once(self):
        for query, work, matched, source in (
            (
                "远岸灯塔 Lanterns on the Far Shore",
                self.tv(100, "远岸灯塔", 2019, original_name="Lanterns on the Far Shore"),
                "远岸灯塔",
                "title",
            ),
            (
                "山间来信，海上回声 Echoes Across the Water",
                self.tv(
                    200,
                    "山間來信，海上回聲",
                    2020,
                    alternative_titles={"results": [{"title": "ECHOES ACROSS THE WATER"}]},
                ),
                "Echoes Across the Water",
                "alternative_title",
            ),
        ):
            with self.subTest(query=query):
                result, calls = self.identify(
                    f"{query}.S01E43-E57.mkv",
                    (
                        self.search(self.tv(1, "Unrelated Work", 2022), work),
                        self.season(*range(43, 58)),
                        FakeResponse(200, work),
                    ),
                    max_provider_requests=3,
                    max_candidate_enrichments=0,
                )
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual(
                    (1, tuple(range(43, 58))), (result.identity.season, result.identity.episodes)
                )
                self.assertEqual(95, result.match.score)
                score = result.match.candidate_scores[0]
                self.assertEqual(
                    (matched, source), (score.matched_local_title, score.matched_title_source)
                )
                self.assertEqual(
                    {"title": [65], "year": [0], "parse_evidence": [10], "season_episodes": [15]},
                    {
                        name: [part.score for part in score.components if part.name == name]
                        for name in ("title", "year", "parse_evidence", "season_episodes")
                    },
                )
                self.assertEqual([(query, None)], self.searches(calls))
                self.assertTrue(calls[1][1].endswith(f"/tv/{work['id']}/season/1"))
                self.assertTrue(calls[2][1].endswith(f"/tv/{work['id']}"))

    def test_exact_bilingual_query_does_not_stand_in_for_parser_title_evidence(self):
        query = "山间来信、海上回声 Echoes Across the Water"
        work = MediaCandidate(
            "tmdb",
            "200",
            MediaType.TV,
            "山间来信，海上回声",
            alternative_titles=("Echoes Across the Water",),
        )
        for evidence, expected in (
            ((), 0),
            (("title_candidate", "Unrelated Work"), 0),
            (("title_candidate", "Echoes Across the Waters"), 0),
            (("year", query), 0),
            (("title_candidate", query), 10),
        ):
            with self.subTest(evidence=evidence):
                parsed = ParseResult(
                    query,
                    evidence=(
                        ParseEvidence(*evidence, EvidenceSource.FILENAME, EvidenceConfidence.HIGH),
                    )
                    if evidence
                    else (),
                )
                result = CandidateMatcher().match(parsed, (work,), policy(MediaType.TV))
                score = result.candidate_scores[0]
                self.assertTrue(score.exact_title)
                self.assertEqual(70 + expected, result.score)
                self.assertEqual(
                    [expected],
                    [part.score for part in score.components if part.name == "parse_evidence"],
                )

    def test_punctuated_fallback_preserves_each_title_and_reserves_season_and_identity(self):
        for chinese in (
            "山间来信，海上回声",
            "山间来信,海上回声",
            "山间来信：海上回声",
            "山间来信、海上回声",
        ):
            with self.subTest(chinese=chinese):
                english = "Echoes Across the Water"
                query = f"{english} - {chinese}"
                work = self.tv(200, chinese, 2020)
                result, calls = self.identify(
                    f"{query}.EP19.mkv",
                    (
                        self.search(),
                        self.search(),
                        self.search(work),
                        self.season(19),
                        FakeResponse(200, work),
                    ),
                    max_provider_requests=5,
                    max_candidate_enrichments=0,
                )
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual(95, result.match.score)
                self.assertEqual(
                    [(query, None), (english, None), (chinese, None)], self.searches(calls)
                )
                self.assertEqual(5, len(calls))

    def test_yearless_bilingual_ambiguity_does_not_use_season_to_choose_a_work(self):
        chinese = "山间来信，海上回声"
        english = "Echoes Across the Water"
        query = f"{chinese} {english}"
        for other_title, gap in ((english, 0), (f"{english}s", 15)):
            with self.subTest(other_title=other_title, gap=gap):
                result, calls = self.identify(
                    f"{query}.EP19.mkv",
                    (self.search(self.tv(100, chinese, 2019), self.tv(200, other_title, 2020)),),
                    minimum_score_gap=gap,
                    max_candidate_enrichments=0,
                )
                self.assertEqual(MetadataIdentificationStatus.AMBIGUOUS, result.status)
                self.assertIsNone(result.identity)
                self.assertEqual(2, len(result.match.candidate_scores))
                self.assertEqual([(query, None)], self.searches(calls))

    def test_yearless_bilingual_episode_failure_does_not_adopt_the_work(self):
        query = "远岸灯塔 Lanterns on the Far Shore"
        work = self.tv(100, "远岸灯塔", 2019)
        for season, status in (
            (self.season(43), MetadataIdentificationStatus.METADATA_MISMATCH),
            (FakeResponse(404), MetadataIdentificationStatus.METADATA_MISMATCH),
            (FakeResponse(403), MetadataIdentificationStatus.PROVIDER_ERROR),
        ):
            with self.subTest(season=season.status_code, status=status):
                result, calls = self.identify(
                    f"{query}.S01E43E44.mkv",
                    (self.search(work), season),
                    max_provider_requests=3,
                    max_candidate_enrichments=0,
                )
                self.assertEqual(status, result.status)
                self.assertIsNone(result.identity)
                self.assertEqual(2, len(calls))
                self.assertTrue(calls[1][1].endswith("/tv/100/season/1"))
                if season.status_code == 200:
                    self.assertIn("missing episode(s) 44", result.match.reasons[0])
                if status is MetadataIdentificationStatus.PROVIDER_ERROR:
                    self.assertEqual(MetadataErrorCode.PERMISSION_DENIED, result.error.code)

    def test_full_query_scores_the_best_chinese_title_or_english_translation_once(self):
        for title, year, work, matched, title_source in (
            (
                "锦衣之下 Under the Power",
                2019,
                self.tv(
                    100,
                    "锦衣之下",
                    2019,
                    translations={"translations": [{"data": {"name": "Under the Power"}}]},
                ),
                "锦衣之下",
                "title",
            ),
            (
                "绝代双骄 Handsome Siblings",
                2020,
                self.tv(
                    200,
                    "絕代雙驕",
                    2020,
                    translations={"translations": [{"data": {"name": "Handsome Siblings"}}]},
                ),
                "Handsome Siblings",
                "translation",
            ),
        ):
            with self.subTest(title=title):
                result, calls = self.identify(
                    f"{title}.{year}.mkv", (self.search(work), FakeResponse(200, work))
                )
                self.assertEqual(title, result.query)
                self.assertEqual(100, result.match.score)
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual(100, result.identity.confidence)
                score = result.match.candidate_scores[0]
                self.assertEqual(matched, score.matched_local_title)
                self.assertEqual(title_source, score.matched_title_source)
                self.assertEqual(
                    [65], [part.score for part in score.components if part.name == "title"]
                )
                self.assertEqual([(title, year)], self.searches(calls))
                self.assertEqual(2, len(calls))

    def test_empty_full_search_merges_aliases_and_keeps_canonical_year(self):
        right = self.tv(200, "绝代双骄", 2020)
        old = self.tv(400, "绝代双骄", 1999)
        result, calls = self.identify(
            "绝代双骄.Handsome.Siblings.2020.mkv",
            (self.search(), self.search(old, right), self.search(right), FakeResponse(200, right)),
            max_candidates=2,
        )
        self.assertEqual(
            [("绝代双骄 Handsome Siblings", 2020), ("绝代双骄", 2020), ("Handsome Siblings", 2020)],
            self.searches(calls),
        )
        self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
        self.assertEqual("200", result.identity.provider_id)
        self.assertEqual(
            [("200", 100), ("400", 65)],
            [
                (score.candidate.provider_id, score.total_score)
                for score in result.match.candidate_scores
            ],
        )

    def test_fallback_keeps_close_candidates_for_confirmation(self):
        result, calls = self.identify(
            "Handsome Siblings - 绝代双骄.2020.mkv",
            (
                self.search(self.tv(1, "Unrelated Work", 2020)),
                self.search(self.tv(200, "Handsome Siblings", 2020)),
                self.search(self.tv(201, "绝代双骄", 2020)),
            ),
            max_candidates=2,
            max_candidate_enrichments=0,
        )
        self.assertEqual(MetadataIdentificationStatus.AMBIGUOUS, result.status)
        self.assertIsNone(result.identity)
        self.assertEqual([100, 100], [score.total_score for score in result.match.candidate_scores])
        self.assertEqual(3, len(self.searches(calls)))

    def test_confirmation_candidate_does_not_trigger_fallback(self):
        result, calls = self.identify(
            "锦衣之下 Under the Power.mkv",
            (self.search(self.tv(100, "锦衣之下", 2019)),),
            max_candidate_enrichments=0,
        )
        self.assertEqual(MetadataIdentificationStatus.NEED_CONFIRM, result.status)
        self.assertEqual(80, result.match.score)
        self.assertEqual([("锦衣之下 Under the Power", None)], self.searches(calls))

    def test_fallback_reserves_tv_identity_and_episode_requests(self):
        work = self.tv(100, "锦衣之下", 2019)
        season = FakeResponse(
            200, {"name": "Season 1", "episodes": [{"episode_number": 1, "name": "One"}]}
        )
        for title in ("锦衣之下 Under the Power", "[锦衣之下] Under the Power"):
            with self.subTest(title=title):
                filename = f"{title}.2019.S01E01.mkv"
                result, calls = self.identify(
                    filename,
                    (self.search(), self.search(work), FakeResponse(200, work), season),
                    max_provider_requests=4,
                )
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual((1,), result.identity.episodes)
                self.assertEqual([(title, 2019), ("锦衣之下", 2019)], self.searches(calls))
                self.assertEqual(4, len(calls))
                self.assertTrue(calls[-1][1].endswith("/tv/100/season/1"))
                result, calls = self.identify(
                    filename,
                    (self.search(),),
                    max_provider_requests=3,
                )
                self.assertEqual(MetadataIdentificationStatus.NOT_FOUND, result.status)
                self.assertEqual(1, len(calls))

    def test_technical_failure_is_not_an_empty_search(self):
        result, calls = self.identify("锦衣之下 Under the Power.2019.mkv", (FakeResponse(403),))
        self.assertEqual(MetadataIdentificationStatus.PROVIDER_ERROR, result.status)
        self.assertEqual(1, len(calls))

    def test_later_season_fallback_retains_unfiltered_search_and_verification(self):
        work = self.tv(100, "锦衣之下", 2019)
        season = FakeResponse(
            200, {"name": "Season 2", "episodes": [{"episode_number": 1, "name": "One"}]}
        )
        result, calls = self.identify(
            "锦衣之下 Under the Power.2024.S02E01.mkv",
            (self.search(), self.search(work), season, FakeResponse(200, work)),
            max_provider_requests=4,
            max_candidate_enrichments=0,
        )
        self.assertEqual(
            [("锦衣之下 Under the Power", None), ("锦衣之下", None)], self.searches(calls)
        )
        self.assertTrue(calls[-2][1].endswith("/tv/100/season/2"))
        self.assertEqual((2, (1,)), (result.identity.season, result.identity.episodes))
        self.assertEqual(95, result.match.score)
        self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)

    def test_plain_and_mixed_character_titles_stay_whole(self):
        for title in ("锦衣之下", "Under the Power", "A计划", "X战警", "X 战警", "W 酒店大堂"):
            with self.subTest(title=title):
                result, calls = self.identify(f"{title}.2019.mkv", (self.search(),))
                self.assertEqual(MetadataIdentificationStatus.NOT_FOUND, result.status)
                self.assertEqual([(title, 2019)], self.searches(calls))


class FakeProvider:
    provider_id = "tmdb"
    capabilities = ProviderCapabilities(True, True, True, True, True)

    def __init__(self, *, missing_episode=False) -> None:
        self.missing_episode = missing_episode
        self.calls = []

    def search_movie(self, query, policy=None, **kwargs):
        self.calls.append("search_movie")
        return (
            MediaCandidate("tmdb", "603", MediaType.MOVIE, query.title_candidate, year=query.year),
        )

    def get_movie(self, provider_id, policy=None, **kwargs):
        self.calls.append("get_movie")
        return MediaIdentity("tmdb", provider_id, MediaType.MOVIE, "The Matrix", year=1999)

    def search_tv(self, query, policy=None, **kwargs):
        self.calls.append("search_tv")
        return (MediaCandidate("tmdb", "10", MediaType.TV, query.title_candidate, year=query.year),)

    def get_tv(self, provider_id, policy=None, **kwargs):
        self.calls.append("get_tv")
        return MediaIdentity("tmdb", provider_id, MediaType.TV, "Show", year=2020)

    def get_season(self, provider_id, season, policy=None, **kwargs):
        self.calls.append("get_season")
        episodes = (
            (EpisodeIdentity(1, "One"),)
            if self.missing_episode
            else (EpisodeIdentity(1, "One"), EpisodeIdentity(2, "Two"))
        )
        return MediaIdentity(
            "tmdb", provider_id, MediaType.TV, "Season", season=season, episode_metadata=episodes
        )


class LocalizedProvider(FakeProvider):
    capabilities = ProviderCapabilities(True, True, True, True, True, False, True)

    def __init__(self, candidates, identities) -> None:
        super().__init__()
        self.candidates = tuple(candidates)
        self.identities = identities

    def search_movie(self, query, policy=None, **kwargs):
        self.calls.append("search_movie")
        return self.candidates

    def get_movie(self, provider_id, policy=None, **kwargs):
        self.calls.append(f"get_movie:{provider_id}")
        return self.identities[provider_id]


class MetadataServiceAndCacheTests(unittest.TestCase):
    def test_episode_in_cinedock_directory_does_not_send_a_year_filter(self) -> None:
        transport = FakeTransport([FakeResponse(200, {"results": [], "total_pages": 1})])
        provider = TMDBProvider(TMDBClient(config(), transport))
        runner = strategy_runner_from_configuration(
            development_strategy_configuration(), MetadataProviderRegistry((provider,))
        )
        result = runner.run_path(
            "/.cinedock-3eb2097ab329/纸上星河.S01E01.mkv",
            live_metadata=True,
            resource_library_id="tv",
        )

        self.assertEqual(len(transport.calls), 1)
        _, url, params, _, _ = transport.calls[0]
        self.assertTrue(url.endswith("/search/tv"))
        self.assertEqual(params["query"], "纸上星河")
        self.assertNotIn("first_air_date_year", params)
        self.assertIsNone(result.parsed.year)

    def test_movie_release_note_filename_reaches_existing_bilingual_fallback(self) -> None:
        filename = (
            "里约大冒险【国版新索原盘 上译国配 中字】 "
            "Rio.2011.CHN.2D.Blu-ray.1080p.AVC.DTS-HD.MA.5.1-doraemon.iso"
        )
        parsed = MediaParserService().parse(FileContext("local", "source", filename, filename))
        candidate = MediaCandidate("tmdb", "46195", MediaType.MOVIE, "里约大冒险", "Rio", 2011)
        provider = Mock(
            spec=FakeProvider, provider_id="tmdb", capabilities=FakeProvider.capabilities
        )
        provider.search_movie.side_effect = lambda query, *args, **kwargs: (
            (candidate,) if query.title_candidate in {"里约大冒险", "Rio"} else ()
        )
        provider.get_movie.return_value = MediaIdentity(
            "tmdb", "46195", MediaType.MOVIE, "里约大冒险", "Rio", 2011
        )
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            RecognitionResult(RecognitionType("movie", "Movie"), "rule-movie"),
            parsed,
            policy(),
        )

        self.assertEqual(
            [
                (query.title_candidate, query.year)
                for (query, _), _ in provider.search_movie.call_args_list
            ],
            [("里约大冒险 Rio", 2011), ("里约大冒险", 2011), ("Rio", 2011)],
        )
        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.identity.provider_id, "46195")
        self.assertEqual(result.match.score, 100)
        self.assertEqual(len(result.match.candidate_scores), 1)
        provider.get_movie.assert_called_once()

    def test_region_adjusted_search_year_is_replaced_by_bounded_canonical_details(self) -> None:
        search = {
            "total_pages": 1,
            "results": [
                {
                    "id": 535075,
                    "title": "千与千寻诞生秘话",
                    "original_title": "The Making of Spirited Away",
                    "release_date": "2001-01-01",
                },
                {
                    "id": 129,
                    "title": "千与千寻",
                    "original_title": "千と千尋の神隠し",
                    "release_date": "2019-06-21",
                },
            ],
        }
        correct_details = {
            "id": 129,
            "title": "千与千寻",
            "original_title": "千と千尋の神隠し",
            "release_date": "2001-07-20",
        }
        documentary_details = {
            "id": 535075,
            "title": "千与千寻诞生秘话",
            "original_title": "The Making of Spirited Away",
            "release_date": "2001-01-01",
        }
        transport = FakeTransport(
            tuple(
                FakeResponse(200, item) for item in (search, correct_details, documentary_details)
            )
        )
        service = MetadataIdentificationService(
            MetadataProviderRegistry((TMDBProvider(TMDBClient(config(), transport)),))
        )
        result = service.identify(
            RecognitionResult(RecognitionType("A", "A"), "movie"),
            ParseResult("千与千寻", year=2001),
            policy(language="zh-CN", region="CN", max_search_pages=1),
        )
        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.identity.provider_id, "129")
        self.assertEqual(result.identity.year, 2001)
        self.assertEqual(result.identity.regional_year, 2019)
        self.assertEqual(result.match.best_candidate.canonical_year, 2001)
        self.assertEqual(result.match.best_candidate.regional_year, 2019)

    def test_bounded_details_enrichment_matches_localized_title_and_preserves_c(self) -> None:
        candidates = (
            MediaCandidate("tmdb", "1", MediaType.MOVIE, "Wrong", year=2025),
            MediaCandidate("tmdb", "858024", MediaType.MOVIE, "Hamnet", year=2025),
            MediaCandidate("tmdb", "3", MediaType.MOVIE, "Another", year=2025),
        )
        identities = {
            "1": MediaIdentity("tmdb", "1", MediaType.MOVIE, "Wrong", year=2025),
            "858024": MediaIdentity(
                "tmdb",
                "858024",
                MediaType.MOVIE,
                "Hamnet",
                year=2025,
                translated_titles=("哈姆奈特",),
            ),
            "3": MediaIdentity("tmdb", "3", MediaType.MOVIE, "Another", year=2025),
        }
        provider = LocalizedProvider(candidates, identities)
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            RecognitionResult(RecognitionType("C", "C"), "rule-c"),
            ParseResult("哈姆奈特", year=2025),
            policy(max_candidate_enrichments=2),
        )
        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.identity.provider_id, "858024")
        self.assertEqual(result.recognition_type_id, "C")
        self.assertEqual(result.identity.recognition_type_id, "C")
        score = result.match.candidate_scores[0]
        self.assertEqual(score.matched_provider_title, "哈姆奈特")
        self.assertEqual(score.matched_title_source, "translation")
        self.assertEqual(provider.calls[0], "search_movie")
        self.assertEqual(len([call for call in provider.calls if call.startswith("get_movie:")]), 2)

    def test_movie_translated_detail_matches_within_two_requests(self) -> None:
        provider = LocalizedProvider(
            (MediaCandidate("tmdb", "858024", MediaType.MOVIE, "Hamnet", year=2025),),
            {
                "858024": MediaIdentity(
                    "tmdb",
                    "858024",
                    MediaType.MOVIE,
                    "Hamnet",
                    year=2025,
                    translated_titles=("哈姆奈特",),
                )
            },
        )
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            RecognitionResult(RecognitionType("A", "A"), "rule-a"),
            ParseResult("哈姆奈特", year=2025),
            policy(max_provider_requests=2),
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.identity.provider_id, "858024")
        self.assertEqual(result.identity.matched_by, "candidate_matcher")
        self.assertEqual(provider.calls, ["search_movie", "get_movie:858024"])

    def test_enrichment_does_not_accept_same_year_without_localized_title(self) -> None:
        candidate = MediaCandidate("tmdb", "1", MediaType.MOVIE, "Unrelated", year=2025)
        provider = LocalizedProvider(
            (candidate,),
            {"1": MediaIdentity("tmdb", "1", MediaType.MOVIE, "Unrelated", year=2025)},
        )
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            RecognitionResult(RecognitionType("A", "A"), "rule-a"),
            ParseResult("中文标题", year=2025),
            policy(),
        )
        self.assertEqual(result.status, MetadataIdentificationStatus.NOT_FOUND)

    def test_recognition_type_c_remains_c_after_movie_identification(self) -> None:
        provider = FakeProvider()
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
        recognition = RecognitionResult(RecognitionType("C", "C"), "rule-c")
        result = service.identify(recognition, ParseResult("The Matrix", year=1999), policy())
        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.recognition_type_id, "C")
        self.assertEqual(result.identity.recognition_type_id, "C")
        self.assertNotEqual(result.recognition_type_id, "A")

        direct = service.identify_by_provider_id(recognition, "603", MediaType.MOVIE, policy())
        self.assertEqual(direct.identity.provider_id, "603")
        self.assertEqual(direct.identity.recognition_type_id, "C")

    def test_multi_episode_is_verified_with_one_season_request(self) -> None:
        provider = FakeProvider()
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
        parsed = ParseResult("Show", year=2020, season=1, episode=1, episodes=(1, 2))
        result = service.identify(
            RecognitionResult(RecognitionType("B", "B"), "rule-b"), parsed, policy(MediaType.TV)
        )
        self.assertEqual(result.identity.episodes, (1, 2))
        self.assertEqual(
            tuple(item.title for item in result.identity.episode_metadata), ("One", "Two")
        )
        self.assertEqual(provider.calls.count("get_season"), 1)

    def test_invalid_episode_becomes_metadata_mismatch(self) -> None:
        provider = FakeProvider(missing_episode=True)
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
        parsed = ParseResult("Show", year=2020, season=1, episode=2, episodes=(2,))
        result = service.identify(
            RecognitionResult(RecognitionType("B", "B"), "rule-b"), parsed, policy(MediaType.TV)
        )
        self.assertEqual(result.status, MetadataIdentificationStatus.METADATA_MISMATCH)
        self.assertIsNone(result.identity)

    def test_request_budget_is_enforced(self) -> None:
        provider = FakeProvider()
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
        result = service.identify(
            RecognitionResult(RecognitionType("A", "A"), "rule-a"),
            ParseResult("The Matrix", year=1999),
            policy(max_provider_requests=1),
        )
        self.assertEqual(result.status, MetadataIdentificationStatus.PROVIDER_ERROR)
        self.assertEqual(result.error.code, MetadataErrorCode.INVALID_REQUEST)
        self.assertEqual(provider.calls, ["search_movie"])

    def test_cache_ttl_and_invalidation(self) -> None:
        now = [10.0]
        cache = MetadataCache(lambda: now[0])
        key = MetadataCacheKey("tmdb", "search_movie", (("query", "Matrix"),))
        cache.put(key, ("value",), 5)
        self.assertEqual(cache.get(key), ("value",))
        now[0] = 15.0
        self.assertIsNone(cache.get(key))
        cache.put(key, "new", 5)
        cache.invalidate(key)
        self.assertIsNone(cache.get(key))

    def test_registry_validation(self) -> None:
        provider = FakeProvider()
        self.assertIs(MetadataProviderRegistry((provider,)).resolve("tmdb"), provider)
        with self.assertRaises(ValueError):
            MetadataProviderRegistry((provider, provider))
        with self.assertRaises(LookupError):
            MetadataProviderRegistry(()).resolve("missing")


if __name__ == "__main__":
    unittest.main()


class SeasonRecordingProvider(FakeProvider):
    """One local TV Provider whose season availability is explicit per candidate."""

    capabilities = ProviderCapabilities(True, True, True, True, True, False, False)

    def __init__(self, candidates, seasons) -> None:
        super().__init__()
        self.candidates = tuple(candidates)
        self.seasons = dict(seasons)
        self.search_years = []

    def search_tv(self, query, policy=None, **kwargs):
        self.search_years.append(query.year)
        self.calls.append("search_tv")
        return self.candidates

    def get_tv(self, provider_id, policy=None, **kwargs):
        self.calls.append(f"get_tv:{provider_id}")
        candidate = next(
            (item for item in self.candidates if item.provider_id == provider_id), None
        )
        if candidate is None:
            raise MetadataError(MetadataErrorCode.NOT_FOUND, "identity not found")
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.TV,
            candidate.title,
            candidate.original_title,
            candidate.year,
        )

    def get_season(self, provider_id, season, policy=None, **kwargs):
        self.calls.append(f"get_season:{provider_id}:{season}")
        episodes = self.seasons.get(provider_id)
        if episodes is None:
            raise MetadataError(MetadataErrorCode.NOT_FOUND, "season not found")
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.TV,
            "Season",
            season=season,
            episode_metadata=tuple(
                EpisodeIdentity(number, f"Episode {number}") for number in episodes
            ),
        )


class DirectoryWorkIdentificationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.recognition = RecognitionResult(RecognitionType("C", "Type C"))
        self.policy = MetadataPolicy("auto", "tmdb")
        self.file = FileContext(
            "local", "source", "library/剧集/02红色2014/35高码.mp4", "35高码.mp4"
        )
        self.parsed = MediaParserService().parse(self.file, resource_root="library")
        self.tv = MediaCandidate("tmdb", "701", MediaType.TV, "红色", year=2014)
        self.movie = replace(self.tv, media_type=MediaType.MOVIE)
        self.provider = Mock()
        self.provider.provider_id = "tmdb"
        self.provider.capabilities = ProviderCapabilities(True, True, True, True, True)
        self.provider.search_movie.return_value = ()
        self.provider.search_tv.return_value = (self.tv,)
        self.provider.get_tv.return_value = MediaIdentity(
            "tmdb", "701", MediaType.TV, "红色", year=2014
        )
        self.service = MetadataIdentificationService(MetadataProviderRegistry((self.provider,)))

    def identify(self, policy=None, **kwargs):
        return self.service.identify(self.recognition, self.parsed, policy or self.policy, **kwargs)

    def test_both_catalogs_checked_and_tv_work_matches_without_episodes(self):
        self.provider.search_movie.return_value = (replace(self.movie, year=2000),)
        result = self.identify()
        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.identity.recognition_type_id, "C")
        self.assertEqual(
            (result.identity.title, result.identity.year, result.lookup_media_type),
            ("红色", 2014, MediaType.TV),
        )
        self.assertEqual(
            (result.identity.season, result.identity.episode, result.identity.episodes),
            (None, None, ()),
        )
        for search in (self.provider.search_movie, self.provider.search_tv):
            query = search.call_args.args[0]
            self.assertEqual((query.title_candidate, query.year), ("红色", 2014))
        self.assertEqual(
            [call[0] for call in self.provider.method_calls],
            ["search_movie", "search_tv", "get_tv"],
        )

    def test_same_title_year_and_catalog_id_still_require_a_type_choice(self):
        self.provider.search_movie.return_value = (self.movie,)
        result = self.identify(replace(self.policy, minimum_score_gap=0))
        self.assertEqual(result.status, MetadataIdentificationStatus.AMBIGUOUS)
        self.assertIsNone(result.identity)
        self.assertEqual(
            {score.candidate.media_type for score in result.match.candidate_scores},
            {MediaType.MOVIE, MediaType.TV},
        )
        self.provider.get_tv.assert_not_called()
        self.provider.get_movie.assert_not_called()

    def test_weak_number_checks_only_the_confirmed_series_within_the_same_budget(self):
        self.provider.get_tv.return_value = replace(
            self.provider.get_tv.return_value, season_numbers=(0, 4)
        )
        self.provider.get_season.return_value = MediaIdentity(
            "tmdb",
            self.tv.provider_id,
            MediaType.TV,
            "Season 4",
            season=4,
            episode_metadata=(EpisodeIdentity(35, "Episode 35"),),
        )
        result = self.identify(replace(self.policy, max_provider_requests=3))
        self.assertEqual(MetadataIdentificationStatus.PROVIDER_ERROR, result.status)
        self.assertEqual(self.tv.provider_id, result.identity.provider_id)
        self.assertEqual((), result.identity.episodes)
        self.provider.get_season.assert_not_called()

        result = self.identify(replace(self.policy, max_provider_requests=4))
        self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
        self.assertEqual((4, (35,)), (result.identity.season, result.identity.episodes))
        self.provider.get_season.assert_called_once()
        self.assertEqual((self.tv.provider_id, 4), self.provider.get_season.call_args.args[:2])

    def test_one_failed_search_cannot_promote_the_other_catalog(self):
        self.provider.search_movie.return_value = (self.movie,)
        self.provider.search_tv.side_effect = MetadataError(MetadataErrorCode.TIMEOUT, "timeout")
        result = self.identify()
        self.assertEqual(result.status, MetadataIdentificationStatus.PROVIDER_ERROR)
        self.assertEqual(result.error.code, MetadataErrorCode.TIMEOUT)
        self.provider.get_movie.assert_not_called()

    def test_two_search_budget_leaves_details_for_an_explicit_choice(self):
        result = self.identify(replace(self.policy, max_provider_requests=2))
        self.assertEqual(result.status, MetadataIdentificationStatus.NEED_CONFIRM)
        self.provider.get_tv.assert_not_called()

    def test_missing_year_or_conflicting_details_never_auto_adopt(self):
        self.provider.search_tv.return_value = (replace(self.tv, year=None),)
        self.assertEqual(self.identify().status, MetadataIdentificationStatus.NEED_CONFIRM)
        self.provider.get_tv.assert_not_called()
        self.provider.search_tv.return_value = (self.tv,)
        self.provider.get_tv.return_value = replace(self.provider.get_tv.return_value, year=2015)
        self.assertEqual(self.identify().status, MetadataIdentificationStatus.NEED_CONFIRM)

    def test_explicit_type_does_not_probe_the_other_catalog(self):
        result = self.identify(media_type_override=MediaType.TV)
        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.provider.search_movie.assert_not_called()

    def test_conflicting_directory_is_not_an_alias_for_a_reliable_filename(self):
        filename = "独立作品.2014.mp4"
        parsed = MediaParserService().parse(
            replace(self.file, path=f"library/红色 2014/{filename}", filename=filename),
            resource_root="library",
        )
        self.provider.search_movie.return_value = (self.movie,)
        result = self.service.identify(self.recognition, parsed, self.policy)
        self.assertEqual(result.query, "独立作品")
        self.assertEqual(result.status, MetadataIdentificationStatus.NOT_FOUND)
        self.provider.get_movie.assert_not_called()


class FilenameNumberIdentificationTests(unittest.TestCase):
    def setUp(self):
        self.recognition = RecognitionResult(RecognitionType("C", "Type C"))
        self.policy = MetadataPolicy("auto", "tmdb")
        self.candidate = MediaCandidate("tmdb", "97", MediaType.TV, "父母爱情", year=2014)
        self.provider = Mock(provider_id="tmdb", capabilities=ProviderCapabilities())
        self.provider.search_movie.return_value = ()
        self.provider.search_tv.return_value = (self.candidate,)
        self.provider.get_tv.return_value = MediaIdentity(
            "tmdb", "97", MediaType.TV, "父母爱情", year=2014, season_numbers=(0, 1)
        )
        self.provider.get_season.return_value = MediaIdentity(
            "tmdb",
            "97",
            MediaType.TV,
            "Season 1",
            season=1,
            episode_metadata=(EpisodeIdentity(1, "First"), EpisodeIdentity(45, "Last")),
        )
        self.service = MetadataIdentificationService(MetadataProviderRegistry((self.provider,)))

    def identify(self, filename="父母爱情.H265.1080P.未删减版.45.mkv", *, folder="下载", **kwargs):
        parsed = MediaParserService().parse(
            FileContext("local", "source", f"{folder}/{filename}", filename)
        )
        return self.service.identify(self.recognition, parsed, self.policy, **kwargs)

    def test_exact_yearless_work_and_sole_regular_season_verify_the_tail(self):
        for episode in (1, 45):
            with self.subTest(episode=episode):
                result = self.identify(f"父母爱情.H265.1080P.未删减版.{episode:02}.mkv")
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual(MediaType.TV, result.lookup_media_type)
                self.assertEqual(
                    (1, (episode,)), (result.identity.season, result.identity.episodes)
                )
                self.assertGreaterEqual(result.identity.confidence, self.policy.automatic_threshold)
        for search in (self.provider.search_movie, self.provider.search_tv):
            query = search.call_args.args[0]
            self.assertEqual(("父母爱情", None), (query.title_candidate, query.year))

    def test_movie_keeps_its_sequel_number_and_ignores_the_release_tail(self):
        candidate = MediaCandidate("tmdb", "42", MediaType.MOVIE, "太空续集 2", year=2018)
        self.provider.search_movie.return_value = (candidate,)
        self.provider.get_movie.return_value = MediaIdentity(
            "tmdb",
            "42",
            MediaType.MOVIE,
            candidate.title,
            year=candidate.year,
        )
        self.provider.search_tv.return_value = ()
        result = self.identify("太空续集.2.2018.H265.1080P.45.mkv")
        self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
        self.assertEqual("太空续集 2", result.identity.title)
        self.assertEqual(
            (MediaType.MOVIE, ()), (result.identity.media_type, result.identity.episodes)
        )
        self.provider.get_season.assert_not_called()

    def test_two_exact_works_cannot_be_disambiguated_using_the_episode(self):
        for other_type in (MediaType.MOVIE, MediaType.TV):
            with self.subTest(other_type=other_type):
                other = replace(self.candidate, media_type=other_type, provider_id="98", year=2018)
                self.provider.search_movie.return_value = (
                    (other,) if other_type is MediaType.MOVIE else ()
                )
                self.provider.search_tv.return_value = (
                    (self.candidate, other) if other_type is MediaType.TV else (self.candidate,)
                )
                result = self.identify()
                self.assertEqual(MetadataIdentificationStatus.AMBIGUOUS, result.status)
                self.assertIn("多个可信作品", result.match.reasons[0])
                self.assertIsNone(result.identity)
        self.provider.get_tv.assert_not_called()
        self.provider.get_season.assert_not_called()

    def test_matching_work_stays_unready_for_multiple_seasons_or_a_missing_episode(self):
        self.provider.get_tv.return_value = replace(
            self.provider.get_tv.return_value, season_numbers=(1, 2)
        )
        result = self.identify()
        self.assertIn("该剧有多季", result.episode_issue)
        self.assertEqual(("97", ()), (result.identity.provider_id, result.identity.episodes))
        self.provider.get_season.assert_not_called()

        self.provider.get_season.return_value = replace(
            self.provider.get_season.return_value, episode_metadata=(EpisodeIdentity(1, "First"),)
        )
        result = self.identify(folder="父母爱情/Season 01")
        self.assertIn("第 1 季缺少第 45 集", result.episode_issue)
        self.assertEqual(("97", ()), (result.identity.provider_id, result.identity.episodes))
        self.provider.get_season.assert_called_once()

    def test_uncorroborated_work_does_not_get_a_season_check(self):
        self.provider.get_tv.return_value = replace(
            self.provider.get_tv.return_value, title="另一部剧"
        )
        result = self.identify()
        self.assertEqual(MetadataIdentificationStatus.NEED_CONFIRM, result.status)
        self.assertIsNone(result.identity)
        self.assertIn("作品详情未核实", result.match.reasons[0])
        self.provider.get_season.assert_not_called()

    def test_failed_movie_search_is_not_evidence_for_tv(self):
        self.provider.search_movie.side_effect = MetadataError(MetadataErrorCode.TIMEOUT, "timeout")
        result = self.identify()
        self.assertEqual(MetadataIdentificationStatus.PROVIDER_ERROR, result.status)
        self.assertIsNone(result.identity)
        self.provider.get_tv.assert_not_called()
        self.provider.get_season.assert_not_called()

    def test_manual_movie_choice_does_not_consult_the_tv_catalog(self):
        parsed = MediaParserService().parse(
            FileContext(
                "local", "source", "父母爱情.H265.1080P.45.mkv", "父母爱情.H265.1080P.45.mkv"
            )
        )
        self.provider.get_movie.return_value = MediaIdentity("tmdb", "42", MediaType.MOVIE, "Movie")
        result = self.service.identify_by_provider_id(
            self.recognition, "42", MediaType.MOVIE, self.policy, parsed=parsed
        )
        self.assertEqual(
            (MediaType.MOVIE, ()), (result.identity.media_type, result.identity.episodes)
        )
        self.provider.search_tv.assert_not_called()
        self.provider.get_season.assert_not_called()


class EpisodeOnlyIdentificationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.recognition = RecognitionResult(RecognitionType("C", "Type C"))
        self.policy = MetadataPolicy("auto", "tmdb", automatic_threshold=80)
        self.candidate = MediaCandidate("tmdb", "55", MediaType.TV, "剧名")

    @staticmethod
    def parse(filename):
        return MediaParserService().parse(FileContext("local", "source", filename, filename))

    def test_numeric_episode_candidates_use_only_the_confirmed_season(self):
        for filename, folder, seasons, expected, reason in (
            ("22.mp4", "剧名/Season 02", (1, 2), (2, 22), None),
            ("35高码.mp4", "别名 第二季", (1, 2), (2, 35), None),
            ("22.mp4", "剧名", (0, 4), (4, 22), None),
            ("22.mp4", "剧名", (1, 2), (None, None), "该剧有多季"),
            ("22.mp4", "剧名", (0,), (None, None), "唯一常规季"),
            ("22.mp4", "剧名", None, (None, None), "唯一常规季"),
            ("22.mp4", "其他剧 第二季", (1, 2), (None, None), "该剧有多季"),
            ("22.mp4", "剧名/Season 03", (1, 2), (None, None), "未列出第 3 季"),
            ("22.mp4", "剧名/Season 02", (1, 2), (None, None), "缺少第 22 集"),
            (
                "剧名.S01E22.mp4",
                "别名 第二季",
                (1, 2),
                (None, None),
                "文件名标注第 1 季，作品目录标注第 2 季",
            ),
            ("剧名.E22.mp4", "别名 第二季", (1, 2), (2, 22), None),
            ("剧名.S01E01-E30.mp4", "剧名", (1,), (None, None), "缺少第 3-30 集"),
        ):
            with self.subTest(filename=filename, folder=folder, seasons=seasons, reason=reason):
                path = f"library/{folder}/{filename}"
                parsed = MediaParserService().parse(
                    FileContext("local", "source", path, filename), resource_root="library"
                )
                fake = FakeProvider()
                provider = Mock(wraps=fake, provider_id="tmdb", capabilities=fake.capabilities)
                provider.get_tv.return_value = MediaIdentity(
                    "tmdb",
                    "55",
                    MediaType.TV,
                    "剧名",
                    alternative_titles=("别名",),
                    season_numbers=seasons,
                )
                available = (
                    (35,)
                    if reason and "22 集" in reason
                    else ((1, 2) if filename.endswith("E01-E30.mp4") else (22, 35))
                )
                provider.get_season.side_effect = lambda pid, num, *args, **kwargs: MediaIdentity(
                    "tmdb",
                    pid,
                    MediaType.TV,
                    "Season",
                    season=num,
                    episode_metadata=tuple(
                        EpisodeIdentity(number, str(number)) for number in available
                    ),
                )
                result = MetadataIdentificationService(
                    MetadataProviderRegistry((provider,))
                ).identify_by_provider_id(
                    self.recognition,
                    "55",
                    MediaType.TV,
                    self.policy,
                    parsed=parsed,
                )
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual("55", result.identity.provider_id)
                self.assertEqual(expected, (result.identity.season, result.identity.episode))
                if reason:
                    self.assertIn(reason, result.episode_issue)
                    if "缺少第" not in reason:
                        provider.get_season.assert_not_called()
                else:
                    self.assertIsNone(result.episode_issue)
                    provider.get_season.assert_called_once_with(
                        "55",
                        expected[0],
                        self.policy,
                        force_refresh=False,
                    )

    def test_season_lookup_timeout_keeps_work_but_not_a_plan_identity(self):
        fake = FakeProvider()
        provider = Mock(wraps=fake, provider_id="tmdb", capabilities=fake.capabilities)
        provider.get_tv.return_value = MediaIdentity(
            "tmdb", "55", MediaType.TV, "剧名", season_numbers=(2,)
        )
        provider.get_season.side_effect = MetadataError(MetadataErrorCode.TIMEOUT, "private detail")
        result = MetadataIdentificationService(
            MetadataProviderRegistry((provider,))
        ).identify_by_provider_id(
            self.recognition,
            "55",
            MediaType.TV,
            self.policy,
            parsed=self.parse("22.mp4"),
        )
        self.assertEqual(MetadataIdentificationStatus.PROVIDER_ERROR, result.status)
        self.assertEqual(MetadataErrorCode.TIMEOUT, result.error.code)
        self.assertEqual(
            ("55", None, ()),
            (result.identity.provider_id, result.identity.season, result.identity.episodes),
        )
        self.assertIsNone(result.episode_issue)

    def test_auto_queries_tv_and_verifies_the_requested_episode_in_the_effective_season(self):
        for marker, parsed_season, effective_season in (
            ("EP55", None, 1),
            ("E55", None, 1),
            ("第55集", None, 1),
            ("S00E55", 0, 0),
            ("S02E55", 2, 2),
        ):
            with self.subTest(marker=marker):
                provider = SeasonRecordingProvider((self.candidate,), {"55": (55,)})
                service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
                parsed = self.parse(f"剧名 {marker}.mkv")
                self.assertEqual((parsed.season, parsed.episodes), (parsed_season, (55,)))

                result = service.identify(self.recognition, parsed, self.policy)

                self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
                self.assertEqual(result.lookup_media_type, MediaType.TV)
                self.assertEqual(result.identity.recognition_type_id, "C")
                self.assertEqual(result.identity.season, effective_season)
                self.assertEqual(result.identity.episodes, (55,))
                self.assertEqual(result.identity.episode_title, "Episode 55")
                season_call = f"get_season:55:{effective_season}"
                self.assertEqual(
                    provider.calls,
                    ["search_tv", season_call, "get_tv:55"]
                    if parsed_season == 2
                    else ["search_tv", "get_tv:55", season_call],
                )

    def test_auto_ordinary_movie_and_explicit_movie_policy_only_search_movies(self):
        for query_type, filename in (
            (MediaQueryType.AUTO, "Movie.1999.mkv"),
            (MediaQueryType.MOVIE, "剧名 EP55.mkv"),
        ):
            with self.subTest(query_type=query_type):
                provider = SeasonRecordingProvider((self.candidate,), {"55": (55,)})
                service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
                result = service.identify(
                    self.recognition,
                    self.parse(filename),
                    replace(self.policy, media_query_type=query_type),
                )
                self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
                self.assertEqual(result.identity.media_type, MediaType.MOVIE)
                self.assertEqual(provider.calls, ["search_movie", "get_movie"])

    def test_unavailable_default_season_episode_is_a_metadata_mismatch(self):
        provider = SeasonRecordingProvider((self.candidate,), {"55": (54,)})
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
        result = service.identify(self.recognition, self.parse("剧名 EP55.mkv"), self.policy)

        self.assertEqual(result.status, MetadataIdentificationStatus.METADATA_MISMATCH)
        self.assertIsNone(result.identity)
        self.assertEqual(result.lookup_media_type, MediaType.TV)
        self.assertEqual(provider.calls, ["search_tv", "get_tv:55", "get_season:55:1"])
        self.assertIn("Season 1 for '剧名' is missing episode(s) 55", result.match.reasons)

    def test_manual_search_requires_confirmation_then_selection_verifies_season(self):
        provider = SeasonRecordingProvider((self.candidate,), {"55": (55,)})
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))
        parsed = self.parse("剧名 EP55.mkv")
        policy = replace(self.policy, automatic_threshold=90)

        result = service.identify(self.recognition, parsed, policy, search_year=None)
        self.assertEqual(result.status, MetadataIdentificationStatus.NEED_CONFIRM)
        self.assertIsNone(result.identity)
        self.assertEqual(provider.calls, ["search_tv"])

        selected = service.identify_by_provider_id(
            self.recognition,
            result.match.best_candidate.provider_id,
            MediaType.TV,
            policy,
            parsed=parsed,
        )
        self.assertEqual(selected.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual((selected.identity.season, selected.identity.episode), (1, 55))
        self.assertEqual(provider.calls, ["search_tv", "get_tv:55", "get_season:55:1"])


class YearlessTVIdentificationTests(unittest.TestCase):
    def identify(
        self,
        filename,
        candidates,
        seasons,
        *,
        provider_class=SeasonRecordingProvider,
        **policy_options,
    ):
        parsed = EpisodeOnlyIdentificationTests.parse(filename)
        self.assertIsNone(parsed.year)
        provider = provider_class(candidates, seasons)
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            RecognitionResult(RecognitionType("C", "TV")),
            parsed,
            policy(MediaType.TV, **policy_options),
        )
        self.assertEqual([None], provider.search_years)
        return result, provider.calls

    def test_exact_title_can_earn_the_existing_season_evidence(self):
        for title, marker, season, episodes in (
            ("潮汐档案", "S01E07", 1, (7,)),
            ("Lantern Station", "S01E11E12", 1, (11, 12)),
            ("纸上星河", "EP19", 1, (19,)),
            ("North Pier", "S00E03", 0, (3,)),
        ):
            with self.subTest(title=title, marker=marker):
                candidate = MediaCandidate("tmdb", "41", MediaType.TV, title, year=2018)
                result, calls = self.identify(
                    f"{title}.{marker}.mkv",
                    (candidate,),
                    {"41": episodes},
                    max_provider_requests=3,
                )
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual(95, result.identity.confidence)
                self.assertEqual("C", result.identity.recognition_type_id)
                self.assertEqual(
                    (season, episodes), (result.identity.season, result.identity.episodes)
                )
                components = result.match.candidate_scores[0].components
                self.assertEqual(
                    80, sum(part.score for part in components if part.name != "season_episodes")
                )
                self.assertEqual(
                    [15], [part.score for part in components if part.name == "season_episodes"]
                )
                self.assertEqual(["search_tv", f"get_season:41:{season}", "get_tv:41"], calls)

    def test_one_exact_title_with_weaker_search_results_is_still_verified(self):
        for title, episode in (("潮汐档案", 7), ("Lantern Station", 11)):
            with self.subTest(title=title):
                candidates = (
                    MediaCandidate("tmdb", "42", MediaType.TV, "Unrelated Work", year=2021),
                    MediaCandidate("tmdb", "41", MediaType.TV, title, year=2018),
                    MediaCandidate("tmdb", "43", MediaType.TV, f"{title} Revisited"),
                )
                result, calls = self.identify(
                    f"{title}.S01E{episode:02}.mkv",
                    candidates,
                    {"41": (episode,)},
                )
                self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
                self.assertEqual("41", result.identity.provider_id)
                self.assertEqual(95, result.match.score)
                self.assertEqual(["search_tv", "get_season:41:1", "get_tv:41"], calls)

    def test_enriched_tv_identity_is_reused_within_a_three_request_budget(self):
        work = {"id": 41, "name": "Lantern Station", "first_air_date": "2018-01-01"}
        transport = FakeTransport(
            (
                FakeResponse(200, {"results": [work], "total_pages": 1}),
                FakeResponse(200, work),
                FakeResponse(
                    200,
                    {"name": "Season 1", "episodes": [{"episode_number": 11, "name": "Eleven"}]},
                ),
            )
        )
        provider = TMDBProvider(TMDBClient(config(), transport))
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            RecognitionResult(RecognitionType("C", "TV")),
            EpisodeOnlyIdentificationTests.parse("Lantern Station.S01E11.mkv"),
            policy(MediaType.TV, max_provider_requests=3),
        )
        self.assertEqual(MetadataIdentificationStatus.MATCHED, result.status)
        self.assertEqual((11,), result.identity.episodes)
        self.assertEqual([], transport.responses)
        self.assertEqual(3, len(transport.calls))

    def test_ambiguity_stays_with_the_operator_without_a_season_call(self):
        for title, alternative, marker, gap in (
            ("潮汐档案", "潮汐档案", "S01E07", 5),
            ("Lantern Station", "Lantern Station", "S01E11", 0),
            ("Signals from Station Orion", "Signals from Station Orio", "EP19", 20),
        ):
            with self.subTest(title=title, alternative=alternative, gap=gap):
                candidates = (
                    MediaCandidate("tmdb", "41", MediaType.TV, title, year=2018),
                    MediaCandidate("tmdb", "42", MediaType.TV, alternative, year=2021),
                )
                result, calls = self.identify(
                    f"{title}.{marker}.mkv",
                    candidates,
                    {"41": (7, 11, 19)},
                    minimum_score_gap=gap,
                )
                self.assertEqual(MetadataIdentificationStatus.AMBIGUOUS, result.status)
                self.assertIsNone(result.identity)
                self.assertEqual(2, len(result.match.candidate_scores))
                self.assertEqual(["search_tv"], calls)

    def test_single_fuzzy_candidate_or_missing_episode_marker_does_not_earn_evidence(self):
        for filename, title in (
            ("Lantern Station.S01E11.mkv", "Lantern Stations"),
            ("潮汐档案.S01.mkv", "潮汐档案"),
        ):
            with self.subTest(filename=filename):
                result, calls = self.identify(
                    filename,
                    (MediaCandidate("tmdb", "41", MediaType.TV, title),),
                    {"41": (11,)},
                )
                self.assertIsNone(result.identity)
                self.assertEqual(["search_tv"], calls)

    def test_missing_season_or_missing_one_of_multiple_episodes_is_a_mismatch(self):
        for title, marker, seasons, reason in (
            ("潮汐档案", "S01E07", {}, "Season 1 is not available"),
            ("Lantern Station", "S01E11E12", {"41": (11,)}, "missing episode(s) 12"),
        ):
            with self.subTest(title=title):
                result, calls = self.identify(
                    f"{title}.{marker}.mkv",
                    (MediaCandidate("tmdb", "41", MediaType.TV, title),),
                    seasons,
                )
                self.assertEqual(MetadataIdentificationStatus.METADATA_MISMATCH, result.status)
                self.assertIsNone(result.identity)
                self.assertIn(reason, result.match.reasons[0])
                self.assertEqual(["search_tv", "get_season:41:1"], calls)

    def test_provider_error_remains_a_technical_failure(self):
        class TimeoutProvider(SeasonRecordingProvider):
            def get_season(self, provider_id, season, policy=None, **kwargs):
                self.calls.append(f"get_season:{provider_id}:{season}")
                raise MetadataError(MetadataErrorCode.TIMEOUT, "slow provider")

        result, calls = self.identify(
            "纸上星河.EP19.mkv",
            (MediaCandidate("tmdb", "41", MediaType.TV, "纸上星河"),),
            {},
            provider_class=TimeoutProvider,
        )
        self.assertEqual(MetadataIdentificationStatus.PROVIDER_ERROR, result.status)
        self.assertIsNone(result.identity)
        self.assertIs(result.error.code, MetadataErrorCode.TIMEOUT)
        self.assertEqual(["search_tv", "get_season:41:1"], calls)

    def test_request_budget_and_policy_threshold_still_require_confirmation(self):
        for title, episode, budget, threshold, score, expected_calls, reason in (
            ("潮汐档案", 7, 2, 90, 80, ["search_tv"], "request budget"),
            ("Lantern Station", 11, 3, 98, 95, ["search_tv", "get_season:41:1"], "98.0"),
        ):
            with self.subTest(title=title, budget=budget, threshold=threshold):
                result, calls = self.identify(
                    f"{title}.S01E{episode:02}.mkv",
                    (MediaCandidate("tmdb", "41", MediaType.TV, title),),
                    {"41": (episode,)},
                    max_provider_requests=budget,
                    automatic_threshold=threshold,
                )
                self.assertEqual(MetadataIdentificationStatus.NEED_CONFIRM, result.status)
                self.assertIsNone(result.identity)
                self.assertEqual(score, result.match.score)
                self.assertIn(reason, " ".join(result.match.reasons))
                self.assertEqual(expected_calls, calls)


class TVSeasonIdentificationTests(unittest.TestCase):
    """S02+ TV files are verified by season/episodes, not the filename premiere year."""

    def setUp(self) -> None:
        self.policy = policy(
            MediaType.TV,
            max_provider_requests=6,
            confirmation_threshold=70,
            automatic_threshold=90,
        )
        self.recognition = RecognitionResult(RecognitionType("B", "B"), "rule-b")
        # The real parser always records the filename title evidence, so the
        # title-based score of an exact match is 80 before any season evidence.
        self.parsed = ParseResult(
            "黑袍纠察队",
            year=2024,
            season=4,
            episode=1,
            episodes=(1,),
            evidence=(
                ParseEvidence(
                    "title_candidate",
                    "黑袍纠察队",
                    EvidenceSource.FILENAME,
                    EvidenceConfidence.HIGH,
                ),
            ),
        )

    @staticmethod
    def candidates():
        return (
            MediaCandidate("tmdb", "2024", MediaType.TV, "黑袍纠察队", year=2024),
            MediaCandidate("tmdb", "2019", MediaType.TV, "黑袍纠察队", year=2019),
        )

    def test_automatic_s02_search_keeps_year_as_evidence_and_matches_the_verified_work(self):
        provider = SeasonRecordingProvider(self.candidates(), {"2019": tuple(range(1, 9))})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition, self.parsed, self.policy
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.identity.provider_id, "2019")
        self.assertEqual(result.identity.season, 4)
        self.assertEqual(result.identity.episodes, (1,))
        self.assertEqual(provider.search_years, [None])
        year_component = next(
            item for item in result.match.candidate_scores[0].components if item.name == "year"
        )
        self.assertEqual(year_component.score, 0)
        self.assertIn("only to prioritize verification", year_component.reason)
        season_component = next(
            item
            for item in result.match.candidate_scores[0].components
            if item.name == "season_episodes"
        )
        self.assertEqual(15.0, season_component.score)
        self.assertIn("Season 4 episodes 1 verified", season_component.reason)
        self.assertEqual(95.0, result.match.score)
        self.assertEqual(95.0, result.identity.confidence)
        self.assertIn("Season 4 episodes 1 verified", result.match.reasons[0])
        self.assertIn("reached the automatic threshold 90.0", result.match.reasons[1])
        self.assertIn("Season 4 is not available", result.match.warnings[0])

    def test_verified_season_below_the_automatic_threshold_waits_for_selection(self):
        provider = SeasonRecordingProvider(self.candidates(), {"2019": tuple(range(1, 9))})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition,
            self.parsed,
            replace(self.policy, automatic_threshold=100),
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.NEED_CONFIRM)
        self.assertIsNone(result.identity)
        best = result.match.candidate_scores[0]
        self.assertEqual("2019", best.candidate.provider_id)
        self.assertEqual(95.0, best.total_score)
        self.assertIn(
            "Season 4 episodes 1 verified",
            next(item.reason for item in best.components if item.name == "season_episodes"),
        )
        self.assertIn("below the automatic threshold 100.0", result.match.reasons[1])
        self.assertEqual([None], provider.search_years)

    def test_confirmation_threshold_admits_the_bounded_season_evidence(self):
        """A candidate is season-checked when the evidence could reach the threshold.

        The exact-title score of both same-title works is 80, below a published
        85 confirmation threshold.  The bounded season evidence could take
        either work to 95, so both are checked; the verified 2019 work then
        reaches the published 90 automatic threshold and is adopted.
        """

        provider = SeasonRecordingProvider(self.candidates(), {"2019": tuple(range(1, 9))})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition,
            self.parsed,
            replace(self.policy, automatic_threshold=90, confirmation_threshold=85),
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual("2019", result.identity.provider_id)
        self.assertEqual(95.0, result.match.score)
        self.assertIn("reached the automatic threshold 90.0", result.match.reasons[1])
        self.assertEqual(
            {"get_season:2019:4", "get_season:2024:4"},
            {call for call in provider.calls if call.startswith("get_season:")},
        )

    def test_candidate_below_the_season_evidence_ceiling_is_not_season_checked(self):
        """A work that cannot reach confirmation is not given a season request.

        The same 80-point title evidence can reach at most 95 with the bounded
        season evidence, so a published 96 confirmation threshold leaves the
        file in the existing metadata search correction without a Provider
        season read.
        """

        provider = SeasonRecordingProvider(self.candidates(), {"2019": tuple(range(1, 9))})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition,
            self.parsed,
            replace(self.policy, automatic_threshold=100, confirmation_threshold=96),
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.NOT_FOUND)
        self.assertFalse(
            [call for call in provider.calls if call.startswith("get_season:")], provider.calls
        )
        self.assertTrue(
            any(
                "confirmation threshold 96.0" in reason and "season/episode evidence" in reason
                for reason in result.match.reasons
            ),
            result.match.reasons,
        )

    def test_candidate_order_does_not_change_the_single_verified_work(self):
        outcomes = []
        for candidates in (self.candidates(), tuple(reversed(self.candidates()))):
            provider = SeasonRecordingProvider(candidates, {"2019": tuple(range(1, 9))})
            result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
                self.recognition, self.parsed, self.policy
            )
            outcomes.append(result.identity.provider_id)
        self.assertEqual(outcomes, ["2019", "2019"])

    def test_multiple_verified_works_require_candidate_confirmation(self):
        provider = SeasonRecordingProvider(
            self.candidates(),
            {"2024": tuple(range(1, 9)), "2019": tuple(range(1, 9))},
        )
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition, self.parsed, self.policy
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.NEED_CONFIRM)
        self.assertEqual(
            {score.candidate.provider_id for score in result.match.candidate_scores},
            {"2019", "2024"},
        )
        self.assertEqual({95.0}, {score.total_score for score in result.match.candidate_scores})
        self.assertTrue(
            all(
                any(item.name == "season_episodes" for item in score.components)
                for score in result.match.candidate_scores
            ),
            result.match.candidate_scores,
        )
        self.assertTrue(
            all("verified" in reason for reason in result.match.reasons),
            result.match.reasons,
        )

    def test_season_missing_episode_is_a_readable_mismatch(self):
        provider = SeasonRecordingProvider(self.candidates(), {"2024": (2, 3), "2019": (2, 3)})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition, self.parsed, self.policy
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.METADATA_MISMATCH)
        self.assertEqual(result.match.candidate_scores, ())
        self.assertTrue(
            any("missing episode(s) 1" in reason for reason in result.match.reasons),
            result.match.reasons,
        )

    def test_all_comparable_works_without_the_season_are_a_readable_mismatch(self):
        provider = SeasonRecordingProvider(self.candidates(), {})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition, self.parsed, self.policy
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.METADATA_MISMATCH)
        self.assertEqual(result.match.candidate_scores, ())
        self.assertEqual(len(result.match.reasons), 2)
        self.assertTrue(
            all("Season 4 is not available" in reason for reason in result.match.reasons),
            result.match.reasons,
        )

    def test_exhausted_budget_keeps_unvalidated_candidates_for_confirmation(self):
        provider = SeasonRecordingProvider(self.candidates(), {"2019": (1,), "2024": (1,)})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition,
            self.parsed,
            replace(self.policy, max_provider_requests=3),
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.NEED_CONFIRM)
        self.assertEqual(["search_tv", "get_season:2024:4"], provider.calls)
        self.assertEqual(
            ["2024", "2019"],
            [score.candidate.provider_id for score in result.match.candidate_scores],
        )
        self.assertTrue(
            any("request budget" in reason for reason in result.match.reasons),
            result.match.reasons,
        )

    def test_year_match_does_not_overtake_stronger_title_evidence(self):
        matching_year, stronger_title = self.candidates()
        weaker_title = replace(matching_year, title="黑袍纠察队剧")
        provider = SeasonRecordingProvider(
            (weaker_title, stronger_title), {"2019": (1,), "2024": (1,)}
        )
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition,
            self.parsed,
            replace(self.policy, max_provider_requests=3),
        )

        self.assertEqual(MetadataIdentificationStatus.NEED_CONFIRM, result.status)
        self.assertEqual(["search_tv", "get_season:2019:4"], provider.calls)
        self.assertEqual(
            ["2019", "2024"],
            [score.candidate.provider_id for score in result.match.candidate_scores],
        )

    def test_season_transport_failure_remains_a_technical_provider_error(self):
        class TimeoutProvider(SeasonRecordingProvider):
            def get_season(self, provider_id, season, policy=None, **kwargs):
                raise MetadataError(MetadataErrorCode.TIMEOUT, "slow provider")

        provider = TimeoutProvider(self.candidates(), {})
        result = MetadataIdentificationService(MetadataProviderRegistry((provider,))).identify(
            self.recognition, self.parsed, self.policy
        )

        self.assertEqual(result.status, MetadataIdentificationStatus.PROVIDER_ERROR)
        self.assertIs(result.error.code, MetadataErrorCode.TIMEOUT)

    def test_first_season_and_movie_keep_the_existing_year_filter(self):
        tv_provider = SeasonRecordingProvider(
            (MediaCandidate("tmdb", "10", MediaType.TV, "Show", year=2020),),
            {"10": (1,)},
        )
        tv_result = MetadataIdentificationService(
            MetadataProviderRegistry((tv_provider,))
        ).identify(
            self.recognition,
            ParseResult("Show", year=2020, season=1, episode=1, episodes=(1,)),
            self.policy,
        )
        self.assertEqual(tv_result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(tv_provider.search_years, [2020])

        movie_provider = SeasonRecordingProvider(
            (MediaCandidate("tmdb", "603", MediaType.MOVIE, "Probe", year=2024),),
            {},
        )
        movie_provider.search_movie = lambda query, policy=None, **kwargs: (
            movie_provider.search_years.append(query.year)
            or (MediaCandidate("tmdb", "603", MediaType.MOVIE, "Probe", year=2024),)
        )
        movie_provider.get_movie = lambda provider_id, policy=None, **kwargs: MediaIdentity(
            "tmdb", provider_id, MediaType.MOVIE, "Probe", year=2024
        )
        movie_result = MetadataIdentificationService(
            MetadataProviderRegistry((movie_provider,))
        ).identify(
            self.recognition,
            ParseResult("Probe", year=2024),
            policy(MediaType.MOVIE),
        )
        self.assertEqual(movie_result.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(movie_provider.search_years, [2024])

    def test_operator_year_is_the_search_condition_and_cleared_year_is_unbounded(self):
        provider = SeasonRecordingProvider(
            (MediaCandidate("tmdb", "2019", MediaType.TV, "黑袍纠察队", year=2019),),
            {"2019": tuple(range(1, 9))},
        )
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))

        explicit = service.identify(
            self.recognition,
            self.parsed,
            self.policy,
            search_year=2019,
        )
        cleared = service.identify(
            self.recognition,
            self.parsed,
            self.policy,
            search_year=None,
        )

        self.assertEqual(explicit.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(cleared.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(provider.search_years, [2019, None])

    def test_direct_tv_identity_is_episode_verified_and_mismatch_stays_editable(self):
        provider = SeasonRecordingProvider(
            (
                MediaCandidate("tmdb", "2019", MediaType.TV, "黑袍纠察队", year=2019),
                MediaCandidate("tmdb", "wrong", MediaType.TV, "黑袍纠察队", year=2024),
            ),
            {"2019": (1, 2)},
        )
        service = MetadataIdentificationService(MetadataProviderRegistry((provider,)))

        good = service.identify_by_provider_id(
            self.recognition,
            "2019",
            MediaType.TV,
            self.policy,
            parsed=self.parsed,
            missing_identity_is_mismatch=True,
        )
        wrong_season = service.identify_by_provider_id(
            self.recognition,
            "wrong",
            MediaType.TV,
            self.policy,
            parsed=self.parsed,
            missing_identity_is_mismatch=True,
        )
        missing = service.identify_by_provider_id(
            self.recognition,
            "missing",
            MediaType.TV,
            self.policy,
            parsed=self.parsed,
            missing_identity_is_mismatch=True,
        )

        self.assertEqual(good.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(good.identity.episodes, (1,))
        self.assertEqual(wrong_season.status, MetadataIdentificationStatus.METADATA_MISMATCH)
        self.assertIn("Season 4 is not available", wrong_season.match.reasons[0])
        self.assertEqual(missing.status, MetadataIdentificationStatus.METADATA_MISMATCH)
        self.assertIn("was not found", missing.match.reasons[0])
