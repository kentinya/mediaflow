from __future__ import annotations

import io
import posixpath
import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import Mock

from mediaflow.application.library_pipeline import MediaLibraryResolver, ResourceLibraryScanner
from mediaflow.application.media_organizer import MediaOrganizerService
from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.application.scanner import StorageScanner
from mediaflow.application.strategy_test import (
    SyntheticMetadataProvider,
    strategy_runner_from_configuration,
)
from mediaflow.domain.classification import ClassificationPolicy, ClassificationRule
from mediaflow.domain.library import MediaLibrary, ResourceLibrary
from mediaflow.domain.metadata import MediaCandidate, MediaType, MetadataIdentificationStatus
from mediaflow.domain.organizer import ExecutionStatus
from mediaflow.domain.storage import StorageCapabilities, StorageEntry, StorageEntryType
from mediaflow.infrastructure.json_history import JsonLinesOperationHistoryRepository
from mediaflow.infrastructure.strategy_configuration import development_strategy_configuration
from mediaflow.infrastructure.tmdb import TMDBClient, TMDBConfig, TMDBProvider


class MemoryStorage:
    """Storage-protocol fake used as a remote/OpenList boundary, not a filesystem."""

    def __init__(self, storage_id: str, files: dict[str, bytes] | None = None) -> None:
        self.storage_id = storage_id
        self.name = storage_id
        self.read_only = False
        self.capabilities = StorageCapabilities(True, True, True, False, False)
        self.files = dict(files or {})
        self.directories = {""}
        self.mutations = 0
        for path in self.files:
            parent = posixpath.dirname(path)
            while parent:
                self.directories.add(parent)
                parent = posixpath.dirname(parent)

    def list(self, path):
        prefix = f"{path.rstrip('/')}/" if path else ""
        children = {}
        for candidate, content in self.files.items():
            if not candidate.startswith(prefix):
                continue
            remainder = candidate[len(prefix) :]
            name = remainder.split("/", 1)[0]
            child = f"{prefix}{name}".strip("/")
            is_directory = "/" in remainder
            children[name] = StorageEntry(
                name,
                child,
                StorageEntryType.DIRECTORY if is_directory else StorageEntryType.FILE,
                0 if is_directory else len(content),
                datetime(2020, 1, 1, tzinfo=UTC),
            )
        return tuple(children.values())

    def stat(self, path):
        if path in self.files:
            return StorageEntry(
                posixpath.basename(path),
                path,
                StorageEntryType.FILE,
                len(self.files[path]),
                datetime(2020, 1, 1, tzinfo=UTC),
            )
        if path in self.directories or any(
            item.startswith(f"{path.rstrip('/')}/") for item in self.files
        ):
            return StorageEntry(
                posixpath.basename(path),
                path,
                StorageEntryType.DIRECTORY,
                0,
                datetime(2020, 1, 1, tzinfo=UTC),
            )
        raise FileNotFoundError(path)

    def exists(self, path):
        return path in self.files or path in self.directories

    def read(self, path):
        return io.BytesIO(self.files[path])

    def write(self, path, data, *, overwrite=False):
        self.mutations += 1
        if path in self.files and not overwrite:
            raise FileExistsError(path)
        self.files[path] = bytes(data) if isinstance(data, bytes) else data.read()

    def create_directory(self, path):
        self.mutations += 1
        current = ""
        for part in path.split("/"):
            current = posixpath.join(current, part)
            self.directories.add(current)

    def move(self, source, target, *, overwrite=False):
        self.copy(source, target, overwrite=overwrite)
        self.delete(source)

    def copy(self, source, target, *, overwrite=False):
        self.mutations += 1
        self.files[target] = self.files[source]

    def delete(self, path):
        self.mutations += 1
        del self.files[path]

    def hard_link(self, source, target):
        raise NotImplementedError

    def soft_link(self, source, target):
        raise NotImplementedError


class ResourceLibraryPipelineTests(unittest.TestCase):
    def _organize_tmdb_fixture(self, filename, library_id, replies, *, budget=6):
        (item,), calls = self._organize_tmdb_batch((filename,), library_id, replies, budget=budget)
        return item, calls

    def _organize_tmdb_batch(self, filenames, library_id, replies, *, budget):
        configuration = development_strategy_configuration(language="zh-CN")
        configuration = replace(
            configuration,
            metadata_policies=tuple(
                replace(policy, max_provider_requests=budget)
                for policy in configuration.metadata_policies
            ),
            classification_policies=(
                ClassificationPolicy(
                    "A", "Movies", (ClassificationRule("movies", "Movies", "Movies"),)
                ),
                configuration.classification_policies[1],
            ),
        )
        root = "Imports/Incoming"
        source = MemoryStorage("source", {f"{root}/{filename}": b"media" for filename in filenames})
        target = MemoryStorage("target")
        storages = {"source": source, "target": target}
        calls = []

        def request(method, url, *, params, headers, timeout):
            endpoint = url.split("/3/", 1)[1]
            calls.append((endpoint, params))
            payload = replies[(endpoint, params["language"])]
            return Mock(status_code=200, json=Mock(return_value=payload))

        provider = TMDBProvider(TMDBClient(TMDBConfig("offline-token"), Mock(request=request)))
        with tempfile.TemporaryDirectory() as temp:
            service = MediaOrganizerService(
                strategy_runner_from_configuration(
                    configuration, MetadataProviderRegistry((provider,)), storages=storages
                ),
                StorageScanner(storages),
                storages,
                {library_id: MediaLibrary(library_id, library_id, "target", "Library")},
                configuration.recognition_type_policies,
                JsonLinesOperationHistoryRepository(Path(temp, "history.jsonl")),
            )
            library = ResourceLibrary(
                library_id, library_id, "source", root, file_extensions=("iso", "mkv")
            )
            items = service.process_library(library).items
        self.assertEqual(0, source.mutations + target.mutations)
        return items, calls

    def test_english_title_fallback_uses_localized_details_and_verifies_episode(self):
        filename = "The.Story.Untold.S01E01.2026.2160p.WEB-DL.mkv"

        def work(work_id, name):
            return {"id": work_id, "name": name, "first_air_date": "2026-10-01"}

        localized = work(292044, "不为人知的故事")
        first = work(41, "The Long Story")
        second = work(42, "The Tale")
        english = work(292044, "The Story Untold")
        detail = {
            **localized,
            "translations": {"translations": [{"data": {"name": english["name"]}}]},
        }
        for budget, english_hits, episodes, status in (
            (4, [english], [1], MetadataIdentificationStatus.MATCHED),
            (4, [english], [2], MetadataIdentificationStatus.METADATA_MISMATCH),
            (4, [english, work(43, english["name"])], [1], MetadataIdentificationStatus.AMBIGUOUS),
            (3, [english], [1], MetadataIdentificationStatus.NOT_FOUND),
            (6, [], [1], MetadataIdentificationStatus.NOT_FOUND),
        ):
            with self.subTest(budget=budget, status=status):
                item, calls = self._organize_tmdb_fixture(
                    filename,
                    "tv",
                    {
                        ("search/tv", "zh-CN"): {"results": [first, second, localized]},
                        ("search/tv", "en-US"): {"results": english_hits, "total_pages": 3},
                        ("tv/41", "zh-CN"): first,
                        ("tv/42", "zh-CN"): second,
                        ("tv/43", "zh-CN"): work(43, english["name"]),
                        ("tv/292044", "zh-CN"): detail,
                        ("tv/292044/season/1", "zh-CN"): {
                            "name": "第 1 季",
                            "episodes": [
                                {"episode_number": number, "name": f"第 {number} 集"}
                                for number in episodes
                            ],
                        },
                    },
                    budget=budget,
                )
                parsed = item.strategy.parsed
                self.assertEqual(
                    ("The Story Untold", 2026, 1, (1,)),
                    (parsed.title_candidate, parsed.year, parsed.season, parsed.episodes),
                )
                metadata = item.strategy.metadata
                self.assertEqual(status, metadata.status, item.error)
                calls_by_locale = [(endpoint, params["language"]) for endpoint, params in calls]
                self.assertEqual(("search/tv", "zh-CN"), calls_by_locale[0])
                for endpoint, params in calls:
                    if endpoint == "search/tv":
                        self.assertEqual(
                            (parsed.title_candidate, 2026, 1),
                            (params["query"], params["first_air_date_year"], params["page"]),
                        )
                if status is MetadataIdentificationStatus.NOT_FOUND:
                    self.assertEqual(
                        [("41", 64), ("42", 57.5), ("292044", 25)],
                        [
                            (score.candidate.provider_id, score.total_score)
                            for score in metadata.match.candidate_scores
                        ],
                    )
                    self.assertEqual(
                        [("tv/41", "zh-CN")]
                        if budget == 3
                        else [("search/tv", "en-US"), ("tv/41", "zh-CN"), ("tv/42", "zh-CN")],
                        calls_by_locale[1:],
                    )
                else:
                    (localized_score,) = (
                        score
                        for score in metadata.match.candidate_scores
                        if score.candidate.provider_id == "292044"
                    )
                    self.assertEqual(
                        ("The Story Untold", "translation"),
                        (
                            localized_score.matched_provider_title,
                            localized_score.matched_title_source,
                        ),
                    )
                    self.assertEqual("不为人知的故事", localized_score.candidate.title)
                    self.assertEqual(("search/tv", "en-US"), calls_by_locale[1])
                    if status is MetadataIdentificationStatus.AMBIGUOUS:
                        self.assertEqual(
                            2,
                            len(
                                [
                                    score
                                    for score in metadata.match.candidate_scores
                                    if score.exact_title
                                ]
                            ),
                        )
                        self.assertLessEqual(len(calls), budget)
                        self.assertFalse(any("/season/" in endpoint for endpoint, _ in calls))
                    else:
                        self.assertEqual(
                            [("tv/292044", "zh-CN"), ("tv/292044/season/1", "zh-CN")],
                            calls_by_locale[2:],
                        )
                if status is MetadataIdentificationStatus.MATCHED:
                    identity = metadata.identity
                    self.assertEqual(
                        ("292044", "不为人知的故事", 1, (1,)),
                        (identity.provider_id, identity.title, identity.season, identity.episodes),
                    )
                    self.assertEqual(ExecutionStatus.DRY_RUN, item.execution.status)
                else:
                    self.assertIsNone(metadata.identity)
                    self.assertIsNone(item.plan)

    @staticmethod
    def _invasion_tmdb_replies(episodes_2021, episodes_2005):
        def work(work_id, year):
            return {"id": work_id, "name": "Invasion", "first_air_date": f"{year}-10-01"}

        def season(episodes):
            return {
                "name": "Season 3",
                "episodes": [{"episode_number": number, "name": "Episode"} for number in episodes],
            }

        earlier = work(41, 2005)
        later = work(127235, 2021)
        return {
            ("search/tv", "zh-CN"): {"results": [earlier, later]},
            ("tv/41", "zh-CN"): earlier,
            ("tv/127235", "zh-CN"): later,
            ("tv/41/season/3", "zh-CN"): season(episodes_2005),
            ("tv/127235/season/3", "zh-CN"): season(episodes_2021),
        }

    def test_later_season_year_prioritizes_verification_without_deciding_the_match(self):
        for budget, year, episodes_2021, episodes_2005, checks, status in (
            (5, 2021, (5, 6), (5,), [127235], MetadataIdentificationStatus.NEED_CONFIRM),
            (6, 2021, (5, 6), (5,), [127235, 41], MetadataIdentificationStatus.MATCHED),
            (6, 2021, (5,), (6,), [127235, 41], MetadataIdentificationStatus.METADATA_MISMATCH),
            (6, 2021, (5, 6), (5, 6), [127235, 41], MetadataIdentificationStatus.NEED_CONFIRM),
            (6, 2025, (5, 6), (5,), [41, 127235], MetadataIdentificationStatus.MATCHED),
        ):
            with self.subTest(budget=budget, year=year, status=status):
                item, calls = self._organize_tmdb_fixture(
                    f"Invasion.S03E05E06.{year}.2160p.WEB-DL.mkv",
                    "tv",
                    self._invasion_tmdb_replies(episodes_2021, episodes_2005),
                    budget=budget,
                )
                parsed = item.strategy.parsed
                self.assertEqual(
                    ("Invasion", year, 3, (5, 6)),
                    (parsed.title_candidate, parsed.year, parsed.season, parsed.episodes),
                )
                self.assertEqual(
                    ["search/tv", "tv/41", "tv/127235", *(f"tv/{i}/season/3" for i in checks)],
                    [endpoint for endpoint, _ in calls],
                )
                self.assertEqual("Invasion", calls[0][1]["query"])
                self.assertNotIn("first_air_date_year", calls[0][1])
                metadata = item.strategy.metadata
                self.assertEqual(status, metadata.status, metadata.match)
                if status is MetadataIdentificationStatus.MATCHED:
                    identity = metadata.identity
                    self.assertEqual(
                        ("127235", 2021, 3, (5, 6)),
                        (identity.provider_id, identity.year, identity.season, identity.episodes),
                    )
                    self.assertEqual(95, metadata.match.score)
                    self.assertIsNotNone(item.plan)
                    self.assertEqual(ExecutionStatus.DRY_RUN, item.execution.status)
                else:
                    self.assertIsNone(metadata.identity)
                    self.assertIsNone(item.plan)
                    if status is MetadataIdentificationStatus.METADATA_MISMATCH:
                        self.assertIn("missing episode(s) 6", metadata.match.reasons[0])
                    elif budget == 5:
                        self.assertIn("verified on 'Invasion' (2021)", metadata.match.reasons[0])
                        self.assertIn("request budget", metadata.match.reasons[1])
                    else:
                        self.assertEqual(
                            [95, 95],
                            [score.total_score for score in metadata.match.candidate_scores],
                        )

    def test_later_season_does_not_share_parsed_year_with_a_yearless_sibling(self):
        items, calls = self._organize_tmdb_batch(
            ("Invasion.S03E05.2021.mkv", "Invasion.S03E06.mkv"),
            "tv",
            self._invasion_tmdb_replies((5, 6), (6,)),
            budget=5,
        )
        by_episode = {item.strategy.parsed.episode: item for item in items}
        self.assertEqual([2021, None], [by_episode[i].strategy.parsed.year for i in (5, 6)])
        self.assertCountEqual(
            ["tv/127235/season/3", "tv/41/season/3"],
            [endpoint for endpoint, _ in calls if "/season/" in endpoint],
        )
        for episode, provider_id in ((5, "127235"), (6, "41")):
            item = by_episode[episode]
            metadata = item.strategy.metadata
            self.assertEqual(MetadataIdentificationStatus.NEED_CONFIRM, metadata.status)
            self.assertEqual(provider_id, metadata.match.best_candidate.provider_id)
            self.assertEqual(95, metadata.match.score)
            self.assertIsNone(item.plan)

    def test_disc_annotations_do_not_pollute_organizing_queries(self):
        for filename, query, year, title, original in (
            (
                "仙境之桥 [DIY简体中字】Bridge.to.Terabithia.2007.BluRay.iso",
                "仙境之桥 Bridge to Terabithia",
                2007,
                "仙境之桥",
                "Bridge to Terabithia",
            ),
            (
                "夏洛特的网[国台粤配 简英双语字幕]Charlotte's.Web.2006.BluRay.iso",
                "夏洛特的网 Charlotte's Web",
                2006,
                "夏洛特的网",
                "Charlotte's Web",
            ),
            (
                "[生命之书] [台版原盘 原生中字] The.Book.of.Life.2014.BluRay.iso",
                "[生命之书] The Book of Life",
                2014,
                "生命之书",
                "The Book of Life",
            ),
            (
                "[SGNB-334]][魔发奇缘 2010][4K 美版原盘 DIY ...].iso",
                "魔发奇缘",
                2010,
                "魔发奇缘",
                "Tangled",
            ),
            (
                "(500).Days.of.Summer.2009.iso",
                "(500) Days of Summer",
                2009,
                "(500) Days of Summer",
                None,
            ),
            ("A计划.1983.iso", "A计划", 1983, "A计划", "Project A"),
            ("X战警.2000.iso", "X战警", 2000, "X战警", "X-Men"),
        ):
            with self.subTest(filename=filename):
                movie = {
                    "id": 42,
                    "title": title,
                    "original_title": original,
                    "release_date": f"{year}-01-01",
                }
                item, calls = self._organize_tmdb_fixture(
                    filename,
                    "movies",
                    {("search/movie", "zh-CN"): {"results": [movie]}, ("movie/42", "zh-CN"): movie},
                )
                self.assertEqual(
                    [("search/movie", "zh-CN"), ("movie/42", "zh-CN")],
                    [(endpoint, params["language"]) for endpoint, params in calls],
                )
                self.assertEqual(
                    (query, year), (calls[0][1]["query"], calls[0][1]["primary_release_year"])
                )
                self.assertEqual(query, item.strategy.metadata.query)
                self.assertEqual(
                    MetadataIdentificationStatus.MATCHED, item.strategy.metadata.status
                )
                self.assertTrue(item.plan.destination.endswith(f"/{title} ({year}).iso"))

        for filename in (
            "[DIY简体中字】[台版原盘 原生中字].iso",
            "[SGNB-334]][4K 美版原盘 DIY ...].iso",
        ):
            with self.subTest(filename=filename):
                item, calls = self._organize_tmdb_fixture(filename, "movies", {})
                self.assertEqual([], calls)
                self.assertEqual("", item.strategy.parsed.title_candidate)
                self.assertEqual(
                    MetadataIdentificationStatus.MISSING_WORK_INFORMATION,
                    item.strategy.metadata.status,
                )
                self.assertIn(
                    "没有可用的作品标题或 TMDB ID", item.strategy.metadata.match.reasons[0]
                )
                self.assertIsNone(item.plan)

    def test_tv_lookup_uses_work_folders_but_not_the_resource_root(self) -> None:
        configuration = development_strategy_configuration()
        work = MediaCandidate("tmdb", "735", MediaType.TV, "山间来信", year=2020)
        for relative_path, root, status, calls in (
            (
                "S01E16.mp4",
                "Imports/Source",
                MetadataIdentificationStatus.MISSING_WORK_INFORMATION,
                0,
            ),
            ("16.mp4", "Imports/Source", MetadataIdentificationStatus.MISSING_WORK_INFORMATION, 0),
            (
                "S01E16.mp4",
                "Imports/[tmdbid-735]/Season 01",
                MetadataIdentificationStatus.MISSING_WORK_INFORMATION,
                0,
            ),
            (
                "山间来信/Season 01/S01E16.mp4",
                "Imports/Source",
                MetadataIdentificationStatus.MATCHED,
                3,
            ),
            (
                "[tmdbid-735]/Season 01/16.mp4",
                "Imports/Source",
                MetadataIdentificationStatus.MATCHED,
                2,
            ),
            (
                "Season 01/16.mp4",
                "Imports/Source [tmdbid-735]",
                MetadataIdentificationStatus.MATCHED,
                2,
            ),
        ):
            with self.subTest(path=relative_path), tempfile.TemporaryDirectory() as temp:
                source_path = f"{root}/{relative_path}"
                source = MemoryStorage("source", {source_path: b"episode"})
                target = MemoryStorage("target")
                storages = {"source": source, "target": target}
                provider = SyntheticMetadataProvider((work,), (16,))
                service = MediaOrganizerService(
                    strategy_runner_from_configuration(
                        configuration, MetadataProviderRegistry((provider,)), storages=storages
                    ),
                    StorageScanner(storages),
                    storages,
                    {"tv": MediaLibrary("tv", "TV", "target", "Library")},
                    configuration.recognition_type_policies,
                    JsonLinesOperationHistoryRepository(Path(temp, "history.jsonl")),
                    source_library_roots={"tv": root},
                )
                # For Automation a scoped scan still uses the configured ResourceLibrary root.
                scope = f"{root}/山间来信" if relative_path.startswith("山间来信/") else root
                library = ResourceLibrary("tv", "TV", "source", scope)
                (item,) = service.process_library(library).items
                metadata = item.strategy.metadata
                self.assertEqual((status, calls), (metadata.status, provider.calls))
                self.assertNotIn("Source", item.strategy.parsed.title_candidate)
                self.assertNotIn("Source", item.strategy.parsed.alternative_title_candidates)
                if status is MetadataIdentificationStatus.MATCHED:
                    self.assertEqual("735", metadata.identity.provider_id)
                    self.assertEqual(
                        (1, (16,)), (metadata.identity.season, metadata.identity.episodes)
                    )
                    self.assertEqual(ExecutionStatus.DRY_RUN, item.execution.status)
                else:
                    self.assertEqual("", metadata.query)
                    self.assertIn("缺少作品信息", metadata.match.reasons[0])
                    self.assertIsNone(item.plan)
                self.assertEqual(0, source.mutations + target.mutations)

    def test_bracketed_chinese_tv_title_requires_an_unambiguous_verified_episode(self) -> None:
        filename = "[三体].Three-Body.2023.S01E16.2160p.WEB-DL.HEVC.mp4"
        source_path = f"Incoming/{filename}"
        candidate = MediaCandidate("tmdb", "204541", MediaType.TV, "三体", "Three-Body", 2023)
        other = MediaCandidate("tmdb", "42", MediaType.TV, "Three-Body", year=2023)
        configuration = development_strategy_configuration()
        for candidates, episodes, status in (
            ((candidate,), (16,), MetadataIdentificationStatus.MATCHED),
            ((candidate,), (15,), MetadataIdentificationStatus.METADATA_MISMATCH),
            ((candidate, other), (16,), MetadataIdentificationStatus.AMBIGUOUS),
        ):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as temp:
                source = MemoryStorage("source", {source_path: b"episode"})
                target = MemoryStorage("target")
                storages = {"source": source, "target": target}
                provider = SyntheticMetadataProvider(candidates, episodes)
                service = MediaOrganizerService(
                    strategy_runner_from_configuration(
                        configuration, MetadataProviderRegistry((provider,)), storages=storages
                    ),
                    StorageScanner(storages),
                    storages,
                    {"tv": MediaLibrary("tv", "TV", "target", "Library")},
                    configuration.recognition_type_policies,
                    JsonLinesOperationHistoryRepository(Path(temp, "history.jsonl")),
                )
                library = ResourceLibrary("tv", "TV", "source", "Incoming")
                (item,) = service.process_library(library, execute=True).items
                parsed = item.strategy.parsed
                self.assertEqual(
                    ("[三体] Three-Body", 2023, 1, (16,)),
                    (parsed.title_candidate, parsed.year, parsed.season, parsed.episodes),
                )
                metadata = item.strategy.metadata
                self.assertEqual(status, metadata.status, metadata.match)
                self.assertEqual(parsed.title_candidate, metadata.query)
                if status is MetadataIdentificationStatus.MATCHED:
                    self.assertEqual(3, provider.calls)
                    self.assertEqual("204541", metadata.identity.provider_id)
                    self.assertEqual(100, metadata.match.score)
                    self.assertEqual(
                        (1, (16,)), (metadata.identity.season, metadata.identity.episodes)
                    )
                    self.assertEqual(ExecutionStatus.SUCCESS, item.execution.status)
                    self.assertFalse(source.exists(source_path))
                    self.assertTrue(target.exists(item.plan.destination_location.path))
                else:
                    self.assertIsNone(metadata.identity)
                    self.assertIsNone(item.plan)
                    self.assertEqual(0, source.mutations + target.mutations)
                    if status is MetadataIdentificationStatus.METADATA_MISMATCH:
                        self.assertEqual(3, provider.calls)
                        self.assertIn("missing episode(s) 16", metadata.match.reasons[-1])
                    else:
                        self.assertEqual(
                            [100, 100],
                            [score.total_score for score in metadata.match.candidate_scores],
                        )

    def test_bracketed_bilingual_movie_uses_existing_metadata_review_rules(self) -> None:
        filename = "[心灵厨房 Soul Kitchen 2009][原盘中字][21.06GB].iso"
        source_path = f"Incoming/{filename}"
        candidate = MediaCandidate(
            "tmdb", "31175", MediaType.MOVIE, "心灵厨房", "Soul Kitchen", 2009
        )
        configuration = development_strategy_configuration()
        configuration = replace(
            configuration,
            classification_policies=(
                ClassificationPolicy(
                    "A", "Movies", (ClassificationRule("movies", "Movies", "Movies"),)
                ),
                configuration.classification_policies[1],
            ),
        )
        for candidates, expected_status in (
            ((candidate,), MetadataIdentificationStatus.MATCHED),
            (
                (candidate, replace(candidate, provider_id="42")),
                MetadataIdentificationStatus.AMBIGUOUS,
            ),
        ):
            with (
                self.subTest(expected_status=expected_status),
                tempfile.TemporaryDirectory() as temp,
            ):
                source = MemoryStorage("source", {source_path: b"movie"})
                target = MemoryStorage("target")
                storages = {"source": source, "target": target}
                provider = SyntheticMetadataProvider(candidates)
                service = MediaOrganizerService(
                    strategy_runner_from_configuration(
                        configuration, MetadataProviderRegistry((provider,)), storages=storages
                    ),
                    StorageScanner(storages),
                    storages,
                    {"movies": MediaLibrary("movies", "Movies", "target", "Library")},
                    configuration.recognition_type_policies,
                    JsonLinesOperationHistoryRepository(Path(temp, "history.jsonl")),
                )
                library = ResourceLibrary(
                    "movies", "Movies", "source", "Incoming", file_extensions=("iso",)
                )
                (item,) = service.process_library(library).items
                metadata = item.strategy.metadata
                self.assertEqual(metadata.status, expected_status, metadata.match)
                self.assertEqual(metadata.query, "心灵厨房 Soul Kitchen")
                self.assertEqual(
                    [score.total_score for score in metadata.match.candidate_scores],
                    [100] * len(candidates),
                )
                if expected_status is MetadataIdentificationStatus.MATCHED:
                    self.assertEqual(metadata.identity.provider_id, "31175")
                    self.assertIsNone(item.error)
                    self.assertEqual(item.execution.status, ExecutionStatus.DRY_RUN)
                    self.assertTrue(item.plan.destination.endswith("/心灵厨房 (2009).iso"))
                else:
                    self.assertIsNone(metadata.identity)
                    self.assertIsNone(item.plan)
                self.assertEqual(source.mutations + target.mutations, 0)

    def test_scans_local_and_mock_openlist_without_mutation(self) -> None:
        local = MemoryStorage("local", {"Movies/Local.2024.mkv": b"local"})
        openlist = MemoryStorage("openlist", {"TV/Show.S01E01.mkv": b"remote"})
        libraries = (
            ResourceLibrary("movies", "Movies", "local", "Movies"),
            ResourceLibrary("tv", "TV", "openlist", "TV"),
        )
        found = []
        batch = ResourceLibraryScanner(
            StorageScanner({"local": local, "openlist": openlist}),
            libraries,
            {"local": local, "openlist": openlist},
        ).scan_all(
            on_discovered=lambda library, file: found.append((library.library_id, file.path))
        )
        self.assertEqual(2, batch.discovered)
        self.assertEqual(
            {("movies", "Movies/Local.2024.mkv"), ("tv", "TV/Show.S01E01.mkv")},
            set(found),
        )
        self.assertEqual(0, local.mutations + openlist.mutations)

    def test_media_library_resolver_selects_storage_and_rejects_unknown(self) -> None:
        storage = MemoryStorage("target")
        resolver = MediaLibraryResolver(
            (
                MediaLibrary("movies", "Movies", "target", "Movies"),
                MediaLibrary("tv", "TV", "target", "TV"),
            ),
            {"target": storage},
        )
        resolved = resolver.resolve("tv")
        self.assertEqual("target", resolved.storage_id)
        self.assertEqual("TV", resolved.root_path)
        with self.assertRaises(LookupError):
            resolver.resolve("missing")

    def test_storage_aware_end_to_end_all_local_openlist_combinations(self) -> None:
        combinations = (
            ("local", "local-target"),
            ("local", "openlist-target"),
            ("openlist", "local-target"),
            ("openlist-a", "openlist-c"),
        )
        for source_id, target_id in combinations:
            with (
                self.subTest(source=source_id, target=target_id),
                tempfile.TemporaryDirectory() as temp,
            ):
                source_root = "b" if source_id == "openlist-a" else "Incoming"
                source_path = f"{source_root}/Spirited.Away.2001.mkv"
                destination_root = "分类/Movies" if target_id == "openlist-c" else "Movies"
                source = MemoryStorage(source_id, {source_path: b"movie"})
                target = MemoryStorage(target_id)
                storages = {source_id: source, target_id: target}
                configuration = development_strategy_configuration()
                provider = SyntheticMetadataProvider(
                    (
                        MediaCandidate(
                            "tmdb",
                            "129",
                            MediaType.MOVIE,
                            "Spirited Away",
                            year=2001,
                            genres=("Animation",),
                            countries=("JP",),
                        ),
                    )
                )
                service = MediaOrganizerService(
                    strategy_runner_from_configuration(
                        configuration, MetadataProviderRegistry((provider,))
                    ),
                    StorageScanner(storages),
                    storages,
                    {"movies": MediaLibrary("movies", "Movies", target_id, destination_root)},
                    configuration.recognition_type_policies,
                    JsonLinesOperationHistoryRepository(Path(temp, "history.jsonl")),
                )
                library = ResourceLibrary("movies", "Movies", source_id, source_root)
                preview = service.process_all_libraries((library,))
                self.assertEqual(ExecutionStatus.DRY_RUN, preview.items[0].execution.status)
                self.assertEqual(0, source.mutations + target.mutations)
                plan = preview.items[0].plan
                self.assertEqual(source_id, plan.source_location.storage_id)
                self.assertEqual(source_path, plan.source_location.path)
                self.assertEqual(target_id, plan.destination_location.storage_id)
                self.assertTrue(
                    plan.destination_location.path.startswith(f"{destination_root}/Movies/Anime/")
                )
                executed = service.process_all_libraries((library,), execute=True)
                self.assertEqual(ExecutionStatus.SUCCESS, executed.items[0].execution.status)
                self.assertFalse(source.exists(source_path))
                self.assertTrue(target.exists(executed.items[0].plan.destination_location.path))


if __name__ == "__main__":
    unittest.main()
