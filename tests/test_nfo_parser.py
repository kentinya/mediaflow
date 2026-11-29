from __future__ import annotations

import io
import unittest
from datetime import UTC, datetime

from mediaflow.application.media_parser import MediaParserService
from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.application.nfo_parser import (
    NfoParser,
    NfoParserOptions,
    StorageNfoEnricher,
    merge_nfo,
)
from mediaflow.application.strategy_test import (
    SyntheticMetadataProvider,
    strategy_runner_from_configuration,
)
from mediaflow.domain.metadata import MediaCandidate, MediaType, MetadataIdentificationStatus
from mediaflow.domain.parser import (
    EvidenceSource,
    FileContext,
    NfoErrorCode,
    NfoMediaType,
    NfoParserError,
    ParseWarningCode,
)
from mediaflow.domain.storage import (
    StorageCapabilities,
    StorageEntry,
    StorageEntryType,
    StorageError,
    StorageErrorCode,
)
from mediaflow.infrastructure.strategy_configuration import smoke_strategy_configuration
from mediaflow.infrastructure.tmdb import TMDBClient, TMDBConfig, TMDBProvider


def file_context(filename: str = "Wrong.Title.1999.mkv") -> FileContext:
    return FileContext("source", "movies", f"incoming/{filename}", filename, ("incoming",))


class ReadOnlyMemoryStorage:
    def __init__(self, files: dict[str, bytes]) -> None:
        self.files = files
        self.calls = {
            name: 0
            for name in (
                "list",
                "read",
                "write",
                "create_directory",
                "move",
                "copy",
                "delete",
                "hard_link",
                "soft_link",
            )
        }
        self.read_sizes: list[int] = []

    storage_id = "source"
    name = "memory"
    read_only = True
    capabilities = StorageCapabilities()

    def list(self, path):
        self.calls["list"] += 1
        prefix = path.rstrip("/") + "/" if path else ""
        return tuple(
            StorageEntry(
                name[len(prefix) :], name, StorageEntryType.FILE, len(value), datetime.now(UTC)
            )
            for name, value in self.files.items()
            if name.startswith(prefix) and "/" not in name[len(prefix) :]
        )

    def read(self, path):
        self.calls["read"] += 1
        owner = self

        class Tracked(io.BytesIO):
            def read(self, size=-1):
                owner.read_sizes.append(size)
                return super().read(size)

        return Tracked(self.files[path])

    def _mutation(self, name):
        self.calls[name] += 1
        raise AssertionError(f"unexpected Storage mutation: {name}")

    def write(self, *args, **kwargs):
        self._mutation("write")

    def create_directory(self, *args, **kwargs):
        self._mutation("create_directory")

    def move(self, *args, **kwargs):
        self._mutation("move")

    def copy(self, *args, **kwargs):
        self._mutation("copy")

    def delete(self, *args, **kwargs):
        self._mutation("delete")

    def hard_link(self, *args, **kwargs):
        self._mutation("hard_link")

    def soft_link(self, *args, **kwargs):
        self._mutation("soft_link")


class TMDBFakeResponse:
    def __init__(self, payload) -> None:
        self.status_code = 200
        self.payload = payload
        self.headers = {}

    def json(self):
        return self.payload


class TMDBFakeTransport:
    def __init__(self, payloads) -> None:
        self.payloads = list(payloads)
        self.calls = []

    def request(self, method, url, *, params, headers, timeout):
        self.calls.append((method, url, params, headers, timeout))
        return TMDBFakeResponse(self.payloads.pop(0))


def tmdb_provider(payloads) -> tuple[TMDBProvider, TMDBFakeTransport]:
    transport = TMDBFakeTransport(payloads)
    provider = TMDBProvider(TMDBClient(TMDBConfig("test-token", retry_count=0), transport))
    return provider, transport


def episode_context(filename: str, directories: tuple[str, ...] = ("downloads",)) -> FileContext:
    parent = "/".join(directories)
    path = "/".join((*directories, filename))
    return FileContext(
        "source",
        "tv",
        path,
        filename,
        directories,
        filename.rsplit(".", 1)[-1].lower(),
        parent,
    )


class NfoParserTests(unittest.TestCase):
    def test_movie_fields_and_ids_are_normalized(self) -> None:
        result = NfoParser().parse("""
            <movie><title>  流浪\u3000地球 </title>
            <originaltitle>The Wandering Earth</originaltitle>
            <premiered>2019-02-05</premiered>
            <uniqueid type="tmdb" default="true">535167</uniqueid><imdbid>tt7605074</imdbid></movie>
        """)
        self.assertEqual(result.media_type, NfoMediaType.MOVIE)
        self.assertEqual(
            (result.title, result.original_title, result.year),
            ("流浪 地球", "The Wandering Earth", 2019),
        )
        self.assertEqual(result.default_provider_id, ("tmdb", "535167"))
        self.assertIn(("imdb", "tt7605074"), result.external_ids)

    def test_tv_and_multi_episode_fields(self) -> None:
        tv = NfoParser().parse(
            "<tvshow><title>Show</title><year>2024</year><tvdbid>42</tvdbid></tvshow>"
        )
        episode = NfoParser().parse(
            "<episodedetails><title>Pair</title><season>0</season><episode>1</episode><episode>3</episode></episodedetails>"
        )
        self.assertEqual(tv.media_type, NfoMediaType.TVSHOW)
        self.assertEqual(episode.media_type, NfoMediaType.EPISODE)
        self.assertEqual((episode.season, episode.episode, episode.episodes), (0, 1, (1, 3)))

    def test_episode_show_title_is_normalized_limited_and_episode_only(self) -> None:
        parser = NfoParser()
        episode = parser.parse(
            "<episodedetails><showtitle>  无耻之徒\u3000 </showtitle>"
            "<title>试播集</title><originaltitle>Pilot</originaltitle>"
            "<season>1</season><episode>1</episode></episodedetails>"
        )
        self.assertEqual(
            (episode.show_title, episode.title, episode.original_title),
            ("无耻之徒", "试播集", "Pilot"),
        )
        self.assertIsNone(
            parser.parse("<episodedetails><showtitle>   </showtitle></episodedetails>").show_title
        )
        self.assertIsNone(parser.parse("<movie><showtitle>Ignored</showtitle></movie>").show_title)
        with self.assertRaises(NfoParserError) as raised:
            NfoParser(NfoParserOptions(maximum_text_length=3)).parse(
                "<episodedetails><showtitle>long</showtitle></episodedetails>"
            )
        self.assertEqual(raised.exception.code, NfoErrorCode.INVALID_VALUE)

    def test_default_and_non_default_unique_ids_are_deterministic(self) -> None:
        result = NfoParser().parse(
            "<movie><uniqueid type='imdb'>tt1</uniqueid>"
            "<uniqueid type='tmdb' default='true'>9</uniqueid>"
            "<id>tt2</id></movie>"
        )
        self.assertEqual(result.default_provider_id, ("tmdb", "9"))
        self.assertEqual(result.provider_ids, (("imdb", "tt1"), ("tmdb", "9"), ("imdb", "tt2")))

    def test_unsafe_malformed_unsupported_and_invalid_values_fail_typed(self) -> None:
        cases = (
            (b"<!DOCTYPE movie><movie/>", NfoErrorCode.UNSAFE_XML),
            (b"<movie>", NfoErrorCode.MALFORMED_XML),
            (b"<musicvideo/>", NfoErrorCode.UNSUPPORTED_ROOT),
            (b"<movie><year>later</year></movie>", NfoErrorCode.INVALID_VALUE),
            (b"<movie><premiered>2025-junk</premiered></movie>", NfoErrorCode.INVALID_VALUE),
            (b"<episodedetails><episode>-1</episode></episodedetails>", NfoErrorCode.INVALID_VALUE),
        )
        for payload, code in cases:
            with self.subTest(code=code), self.assertRaises(NfoParserError) as raised:
                NfoParser().parse(payload)
            self.assertEqual(raised.exception.code, code)

    def test_size_depth_text_id_and_episode_limits(self) -> None:
        cases = (
            (NfoParserOptions(maximum_bytes=7), b"<movie/>", NfoErrorCode.INPUT_TOO_LARGE),
            (
                NfoParserOptions(maximum_depth=2),
                b"<movie><a><b/></a></movie>",
                NfoErrorCode.EXCESSIVE_STRUCTURE,
            ),
            (
                NfoParserOptions(maximum_text_length=3),
                b"<movie><title>long</title></movie>",
                NfoErrorCode.INVALID_VALUE,
            ),
            (
                NfoParserOptions(maximum_ids=1),
                b"<movie><tmdbid>1</tmdbid><imdbid>tt2</imdbid></movie>",
                NfoErrorCode.EXCESSIVE_STRUCTURE,
            ),
            (
                NfoParserOptions(maximum_episodes=1),
                b"<episodedetails><episode>1</episode><episode>2</episode></episodedetails>",
                NfoErrorCode.EXCESSIVE_STRUCTURE,
            ),
        )
        for options, payload, code in cases:
            with self.subTest(code=code), self.assertRaises(NfoParserError) as raised:
                NfoParser(options).parse(payload)
            self.assertEqual(raised.exception.code, code)

    def test_merge_prefers_nfo_semantics_and_preserves_release_tags(self) -> None:
        parsed = MediaParserService().parse(file_context("Wrong.Title.1999.2160p.WEB-DL.mkv"))
        nfo = NfoParser().parse(
            "<movie><title>Correct Title</title><originaltitle>原题</originaltitle>"
            "<year>2025</year><tmdbid>7</tmdbid></movie>"
        )
        merged = merge_nfo(parsed, nfo, "incoming/Wrong.Title.1999.2160p.WEB-DL.nfo")
        self.assertEqual((merged.title_candidate, merged.year), ("Correct Title", 2025))
        self.assertEqual(merged.original_title_candidate, "原题")
        self.assertEqual((merged.resolution_tag, merged.source_tag), ("2160p", "WEB-DL"))
        self.assertIn("Wrong Title", merged.alternative_title_candidates)
        self.assertIn("原题", merged.alternative_title_candidates)
        self.assertEqual(merged.provider_id_candidates, (("tmdb", "7"),))
        self.assertTrue(any(item.source is EvidenceSource.NFO for item in merged.evidence))
        codes = {item.code for item in merged.warnings}
        self.assertIn(ParseWarningCode.CONFLICTING_NFO_TITLE, codes)
        self.assertIn(ParseWarningCode.CONFLICTING_NFO_YEAR, codes)

    def test_storage_discovery_prefers_exact_stem_and_is_read_only(self) -> None:
        exact = b"<movie><title>Exact</title><year>2020</year></movie>"
        storage = ReadOnlyMemoryStorage(
            {
                "incoming/movie.nfo": b"<movie><title>Generic</title></movie>",
                "incoming/Film.2020.nfo": exact,
                "incoming/nested/Film.2020.nfo": b"<movie><title>Nested</title></movie>",
            }
        )
        context = file_context("Film.2020.mkv")
        parsed = MediaParserService().parse(context)
        result = StorageNfoEnricher().enrich(storage, context, parsed)
        self.assertEqual(result.title_candidate, "Exact")
        self.assertEqual(result.nfo_path, "incoming/Film.2020.nfo")
        self.assertEqual(storage.calls["list"], 1)
        self.assertEqual(storage.calls["read"], 1)
        self.assertEqual(storage.read_sizes, [1_048_577])
        self.assertEqual(
            sum(storage.calls[name] for name in storage.calls if name not in {"list", "read"}), 0
        )

    def test_missing_nfo_is_noop_and_invalid_nfo_is_warning(self) -> None:
        context = file_context("Film.2020.mkv")
        parsed = MediaParserService().parse(context)
        self.assertIs(
            StorageNfoEnricher().enrich(ReadOnlyMemoryStorage({}), context, parsed), parsed
        )
        invalid = StorageNfoEnricher().enrich(
            ReadOnlyMemoryStorage({"incoming/Film.2020.nfo": b"<!DOCTYPE movie><movie/>"}),
            context,
            parsed,
        )
        self.assertIn(ParseWarningCode.INVALID_NFO, {item.code for item in invalid.warnings})

    def test_conventional_discovery_order_and_storage_failures_are_bounded(self) -> None:
        context = file_context("Film.2020.mkv")
        parsed = MediaParserService().parse(context)
        conventional = ReadOnlyMemoryStorage(
            {
                "incoming/tvshow.nfo": b"<tvshow><title>TV</title></tvshow>",
                "incoming/movie.nfo": b"<movie><title>Movie</title></movie>",
            }
        )
        self.assertEqual(
            StorageNfoEnricher().enrich(conventional, context, parsed).title_candidate,
            "Movie",
        )

        class FailingList(ReadOnlyMemoryStorage):
            def list(self, path):
                raise StorageError(StorageErrorCode.PERMISSION_DENIED, "list", path, "denied")

        failed = StorageNfoEnricher().enrich(FailingList({}), context, parsed)
        self.assertIn(ParseWarningCode.NFO_READ_FAILED, {item.code for item in failed.warnings})

        oversized = ReadOnlyMemoryStorage({"incoming/Film.2020.nfo": b"x" * (1_048_576 + 1)})
        rejected = StorageNfoEnricher().enrich(oversized, context, parsed)
        self.assertIn(ParseWarningCode.INVALID_NFO, {item.code for item in rejected.warnings})
        self.assertEqual(oversized.calls["read"], 0)

    def test_output_is_deterministic(self) -> None:
        parser = NfoParser()
        payload = (
            "<movie><title>Amélie</title><year>2001</year>"
            "<uniqueid type='tmdb'>194</uniqueid></movie>"
        )
        self.assertEqual(parser.parse(payload), parser.parse(payload))

    def test_strategy_pipeline_uses_nfo_and_preserves_recognition_type_c(self) -> None:
        storage = ReadOnlyMemoryStorage(
            {
                "incoming/Wrong.2020.nfo": (
                    b"<movie><title>Correct</title><year>2025</year>"
                    b"<uniqueid type='tmdb'>7</uniqueid></movie>"
                )
            }
        )
        runner = strategy_runner_from_configuration(
            smoke_strategy_configuration(), storages={"source": storage}
        )
        result = runner.run_path(
            "/C/Wrong.2020.mkv",
            resource_library_id="C",
            storage_id="source",
            storage_path="incoming/Wrong.2020.mkv",
        )
        self.assertEqual(result.parsed.title_candidate, "Correct")
        self.assertEqual(result.parsed.provider_id_candidates, (("tmdb", "7"),))
        self.assertEqual(result.recognition.recognition_type_id, "C")
        self.assertEqual(result.policy.naming_policy_id, "A")
        self.assertEqual(
            sum(storage.calls[name] for name in storage.calls if name not in {"list", "read"}), 0
        )

    def test_nfo_evidence_reaches_existing_metadata_matcher(self) -> None:
        storage = ReadOnlyMemoryStorage(
            {
                "incoming/Wrong.1999.nfo": (
                    b"<movie><title>Correct Movie</title><year>2025</year></movie>"
                )
            }
        )
        provider = SyntheticMetadataProvider(
            (MediaCandidate("tmdb", "7", MediaType.MOVIE, "Correct Movie", year=2025),)
        )
        runner = strategy_runner_from_configuration(
            smoke_strategy_configuration(),
            MetadataProviderRegistry((provider,)),
            storages={"source": storage},
        )
        result = runner.run_path(
            "/A/Wrong.1999.mkv",
            live_metadata=True,
            resource_library_id="A",
            storage_id="source",
            storage_path="incoming/Wrong.1999.mkv",
        )
        self.assertEqual(result.metadata.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.metadata.identity.provider_id, "7")


class NfoEpisodeMergeTests(unittest.TestCase):
    @staticmethod
    def nfo_fields(parsed):
        return {
            (item.field, item.value)
            for item in parsed.evidence
            if item.source is EvidenceSource.NFO
        }

    def assert_episode_titles_are_evidence(self, parsed):
        fields = self.nfo_fields(parsed)
        self.assertIn(("episode_title", "试播集"), fields)
        self.assertIn(("episode_original_title", "Pilot"), fields)
        self.assertNotIn("试播集", parsed.alternative_title_candidates)
        self.assertNotIn("Pilot", parsed.alternative_title_candidates)
        self.assertIsNone(parsed.original_title_candidate)

    def test_blank_show_title_falls_back_to_filename_and_directory_titles(self) -> None:
        nfo = NfoParser().parse(
            "<episodedetails><showtitle> \u3000 </showtitle><title>试播集</title>"
            "<originaltitle>Pilot</originaltitle><season>1</season><episode>1</episode>"
            "</episodedetails>"
        )
        by_filename = merge_nfo(
            MediaParserService().parse(episode_context("无耻之徒.2011.S01E01.mkv")),
            nfo,
            "incoming/无耻之徒.2011.S01E01.nfo",
        )
        self.assertEqual(by_filename.title_candidate, "无耻之徒")
        self.assertNotIn("title_candidate", {field for field, _ in self.nfo_fields(by_filename)})
        self.assertNotIn(
            ParseWarningCode.CONFLICTING_NFO_TITLE,
            {item.code for item in by_filename.warnings},
        )
        self.assert_episode_titles_are_evidence(by_filename)

        by_directory = merge_nfo(
            MediaParserService().parse(
                episode_context("S01E01.mkv", ("downloads", "Show Name", "Season 1"))
            ),
            nfo,
            "incoming/S01E01.nfo",
        )
        self.assertEqual(by_directory.title_candidate, "Show Name")
        self.assertNotIn(
            ParseWarningCode.CONFLICTING_NFO_TITLE,
            {item.code for item in by_directory.warnings},
        )
        self.assert_episode_titles_are_evidence(by_directory)

    def test_explicit_show_title_replaces_the_filename_work_title(self) -> None:
        parsed = MediaParserService().parse(episode_context("Wrong.Show.S01E01.mkv"))
        merged = merge_nfo(
            parsed,
            NfoParser().parse(
                "<episodedetails><showtitle>Correct Show</showtitle><title>试播集</title>"
                "<originaltitle>Pilot</originaltitle><season>1</season><episode>1</episode>"
                "</episodedetails>"
            ),
            "incoming/Wrong.Show.S01E01.nfo",
        )
        self.assertEqual(merged.title_candidate, "Correct Show")
        self.assertIn("Wrong Show", merged.alternative_title_candidates)
        self.assertIn(
            ParseWarningCode.CONFLICTING_NFO_TITLE,
            {item.code for item in merged.warnings},
        )
        self.assertIn(("title_candidate", "Correct Show"), self.nfo_fields(merged))
        self.assert_episode_titles_are_evidence(merged)


class NfoTvAnalysisTests(unittest.TestCase):
    @staticmethod
    def runner(provider, files):
        storage = ReadOnlyMemoryStorage(files)
        runner = strategy_runner_from_configuration(
            smoke_strategy_configuration(),
            MetadataProviderRegistry((provider,)),
            storages={"source": storage},
        )
        return runner, storage

    @staticmethod
    def mutation_calls(storage) -> int:
        return sum(calls for name, calls in storage.calls.items() if name not in {"list", "read"})

    def test_episode_nfo_searches_the_show_and_selects_the_verified_episode(self) -> None:
        provider, transport = tmdb_provider(
            (
                {
                    "total_pages": 1,
                    "results": [
                        {
                            "id": 34307,
                            "name": "无耻之徒",
                            "original_name": "Shameless",
                            "first_air_date": "2011-01-09",
                            "origin_country": ["US"],
                        }
                    ],
                },
                {
                    "id": 34307,
                    "name": "无耻之徒",
                    "original_name": "Shameless",
                    "first_air_date": "2011-01-09",
                    "origin_country": ["US"],
                    "genres": [{"id": 18, "name": "Drama"}],
                },
                {
                    "name": "第 1 季",
                    "season_number": 1,
                    "episodes": [
                        {"episode_number": 2, "name": "第二集"},
                        {"episode_number": 1, "name": "试播集"},
                    ],
                },
            )
        )
        runner, storage = self.runner(
            provider,
            {
                "incoming/无耻之徒.2011.S01E01.nfo": (
                    b"<episodedetails><showtitle>\xe6\x97\xa0\xe8\x80\xbb\xe4\xb9\x8b\xe5\xbe\x92</showtitle>"
                    b"<title>\xe8\xaf\x95\xe6\x92\xad\xe9\x9b\x86</title>"
                    b"<originaltitle>Pilot</originaltitle><season>1</season><episode>1</episode>"
                    b"</episodedetails>"
                )
            },
        )
        result = runner.run_path(
            "/B/downloads/无耻之徒.2011.S01E01.mkv",
            live_metadata=True,
            resource_library_id="B",
            storage_id="source",
            storage_path="incoming/无耻之徒.2011.S01E01.mkv",
        )
        self.assertEqual(result.metadata.status, MetadataIdentificationStatus.MATCHED)
        identity = result.metadata.identity
        self.assertEqual(identity.title, "无耻之徒")
        self.assertEqual(identity.provider_id, "34307")
        self.assertEqual(
            (identity.season, identity.episode, identity.episodes, identity.episode_title),
            (1, 1, (1,), "试播集"),
        )
        self.assertEqual(identity.countries, ("US",))
        self.assertEqual(result.parsed.title_candidate, "无耻之徒")
        self.assertEqual(result.parsed.alternative_title_candidates, ())
        self.assertIsNone(result.parsed.original_title_candidate)
        self.assertIn(("episode_title", "试播集"), NfoEpisodeMergeTests.nfo_fields(result.parsed))
        self.assertIn(
            ("episode_original_title", "Pilot"), NfoEpisodeMergeTests.nfo_fields(result.parsed)
        )
        paths = [call[1].removeprefix("https://api.themoviedb.org/3/") for call in transport.calls]
        self.assertEqual(paths, ["search/tv", "tv/34307", "tv/34307/season/1"])
        search_params = transport.calls[0][2]
        self.assertEqual(search_params["query"], "无耻之徒")
        self.assertEqual(search_params["first_air_date_year"], 2011)
        self.assertEqual(self.mutation_calls(storage), 0)

    def test_tvshow_nfo_title_replaces_the_filename_and_is_the_tv_search(self) -> None:
        provider, transport = tmdb_provider(
            (
                {
                    "total_pages": 1,
                    "results": [
                        {
                            "id": 999,
                            "name": "Correct Show",
                            "original_name": "Correct Show",
                            "first_air_date": "2011-01-09",
                        }
                    ],
                },
                {
                    "id": 999,
                    "name": "Correct Show",
                    "original_name": "Correct Show",
                    "first_air_date": "2011-01-09",
                },
                {
                    "name": "Season 1",
                    "season_number": 1,
                    "episodes": [{"episode_number": 1, "name": "Pilot"}],
                },
            )
        )
        runner, storage = self.runner(
            provider,
            {"incoming/tvshow.nfo": b"<tvshow><title>Correct Show</title></tvshow>"},
        )
        result = runner.run_path(
            "/B/downloads/Wrong.Show.2011.S01E01.mkv",
            live_metadata=True,
            resource_library_id="B",
            storage_id="source",
            storage_path="incoming/Wrong.Show.2011.S01E01.mkv",
        )
        self.assertEqual(result.parsed.title_candidate, "Correct Show")
        self.assertIn("Wrong Show", result.parsed.alternative_title_candidates)
        self.assertIn(
            ParseWarningCode.CONFLICTING_NFO_TITLE,
            {item.code for item in result.parsed.warnings},
        )
        self.assertEqual(result.metadata.status, MetadataIdentificationStatus.MATCHED)
        self.assertEqual(result.metadata.identity.provider_id, "999")
        self.assertEqual(result.metadata.identity.episode_title, "Pilot")
        self.assertEqual(transport.calls[0][2]["query"], "Correct Show")
        self.assertEqual(self.mutation_calls(storage), 0)

    def test_missing_nfo_episode_is_a_mismatch_from_the_provider_season(self) -> None:
        provider, transport = tmdb_provider(
            (
                {
                    "total_pages": 1,
                    "results": [
                        {
                            "id": 77,
                            "name": "Show",
                            "original_name": "Show",
                            "first_air_date": "2011-01-09",
                        }
                    ],
                },
                {
                    "id": 77,
                    "name": "Show",
                    "original_name": "Show",
                    "first_air_date": "2011-01-09",
                },
                {
                    "name": "Season 1",
                    "season_number": 1,
                    "episodes": [{"episode_number": 2, "name": "Two"}],
                },
            )
        )
        runner, storage = self.runner(
            provider,
            {
                "incoming/Show.2011.S01E01.nfo": (
                    b"<episodedetails><showtitle>Show</showtitle><title>Pilot</title>"
                    b"<season>1</season><episode>1</episode></episodedetails>"
                )
            },
        )
        result = runner.run_path(
            "/B/downloads/Show.2011.S01E01.mkv",
            live_metadata=True,
            resource_library_id="B",
            storage_id="source",
            storage_path="incoming/Show.2011.S01E01.mkv",
        )
        self.assertEqual(result.metadata.status, MetadataIdentificationStatus.METADATA_MISMATCH)
        reasons = " ".join(result.metadata.match.reasons)
        self.assertIn("missing episode(s) 1", reasons)
        self.assertEqual(transport.calls[-1][1].rsplit("/", 1)[-1], "1")
        self.assertEqual(self.mutation_calls(storage), 0)

    def test_rejected_episode_nfo_keeps_the_local_title_and_never_mutates(self) -> None:
        storage = ReadOnlyMemoryStorage(
            {
                "incoming/Bad.Show.2011.S01E01.nfo": (
                    b"<!DOCTYPE episodedetails><episodedetails><showtitle>Ignored</showtitle>"
                    b"<title>Pilot</title><season>1</season><episode>1</episode>"
                    b"</episodedetails>"
                )
            }
        )
        runner = strategy_runner_from_configuration(
            smoke_strategy_configuration(), storages={"source": storage}
        )
        result = runner.run_path(
            "/B/downloads/Bad.Show.2011.S01E01.mkv",
            resource_library_id="B",
            storage_id="source",
            storage_path="incoming/Bad.Show.2011.S01E01.mkv",
        )
        self.assertEqual(result.parsed.title_candidate, "Bad Show")
        self.assertIn(
            ParseWarningCode.INVALID_NFO,
            {item.code for item in result.parsed.warnings},
        )
        self.assertIsNone(result.parsed.nfo_media_type)
        self.assertEqual(self.mutation_calls(storage), 0)


if __name__ == "__main__":
    unittest.main()
