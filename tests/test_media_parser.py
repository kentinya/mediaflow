from __future__ import annotations

import time
import unittest

from mediaflow.application.media_parser import MediaParserService, ParserOptions
from mediaflow.domain.parser import (
    EvidenceConfidence,
    EvidenceSource,
    FileContext,
    ParseEvidence,
    ParserError,
    ParseWarningCode,
)


def context(filename: str, *directories: str) -> FileContext:
    path = "/".join((*directories, filename))
    return FileContext("storage", "library", path, filename, tuple(directories))


class EpisodeCandidateParsingTests(unittest.TestCase):
    def test_115_numbered_stems_borrow_the_work_but_not_the_episode_from_the_directory(self):
        parser = MediaParserService()
        for suffix, number in (("01", 1), ("16", 16)):
            with self.subTest(suffix=suffix):
                filename = f"115___{suffix}.mp4"
                parsed = parser.parse(
                    context(filename, "library", "匆匆那年 (2014)"), resource_root="library"
                )
                self.assertEqual(("匆匆那年", 2014), (parsed.title_candidate, parsed.year))
                self.assertTrue(parsed.title_from_directory)
                self.assertEqual((None, None, ()), (parsed.season, parsed.episode, parsed.episodes))
                self.assertEqual(number, parsed.episode_candidate)
                self.assertIn(
                    ParseEvidence(
                        "episode_candidate",
                        str(number),
                        EvidenceSource.FILENAME,
                        EvidenceConfidence.LOW,
                    ),
                    parsed.evidence,
                )
                self.assertEqual(filename, parsed.original_filename)

    def test_115_numbered_stem_requires_an_eligible_work_directory(self):
        parser = MediaParserService()
        root = "匆匆那年 (2014)"
        for directories in ((root,), (root, "下载")):
            with self.subTest(directories=directories):
                parsed = parser.parse(context("115___01.mp4", *directories), resource_root=root)
                self.assertEqual(
                    ("", None, 1), (parsed.title_candidate, parsed.year, parsed.episode_candidate)
                )

    def test_115_numbered_stem_reuses_standalone_episode_limits(self):
        for suffix in ("00", "480", "576", "720", "2014"):
            with self.subTest(suffix=suffix):
                parsed = MediaParserService().parse(context(f"115___{suffix}.mp4"))
                self.assertEqual(
                    ("", None, None),
                    (parsed.title_candidate, parsed.year, parsed.episode_candidate),
                )

    def test_115_numbered_stem_does_not_match_partial_or_normalized_names(self):
        for stem in ("115_01", "115____01", "115 01", "1115___01", "115___01版", "片名.115___01"):
            with self.subTest(stem=stem):
                parsed = MediaParserService().parse(context(stem + ".mp4"))
                self.assertIsNone(parsed.episode_candidate)
                self.assertTrue(parsed.title_candidate)
        parsed = MediaParserService().parse(context("115___S01E04.mp4", "匆匆那年 (2014)"))
        self.assertEqual(
            ("匆匆那年", 1, (4,), None),
            (parsed.title_candidate, parsed.season, parsed.episodes, parsed.episode_candidate),
        )
        parsed = MediaParserService().parse(context("1917.mp4", "匆匆那年 (2014)"))
        self.assertEqual(("1917", None), (parsed.title_candidate, parsed.episode_candidate))

    def test_standalone_numbers_with_optional_version_are_weak(self):
        for name, number, version in (
            ("22.mp4", 22, None),
            ("01高码.mkv", 1, "高码"),
            ("35高码.mp4", 35, "高码"),
            ("35_低码率.mp4", 35, "低码率"),
            ("2014.mp4", None, None),
            ("1917.mp4", None, None),
            ("1080.mp4", None, None),
            ("720p.mp4", None, None),
            ("35花絮.mp4", None, None),
            ("35剪辑.mp4", None, None),
            ("剪辑 35.mp4", None, None),
            ("35[4K].mp4", None, None),
            ("22_48.mp4", None, None),
        ):
            with self.subTest(name=name):
                parsed = MediaParserService().parse(context(name, "show", "S02"))
                self.assertEqual((number, version), (parsed.episode_candidate, parsed.version_tag))
                self.assertEqual((2, ()), (parsed.season, parsed.episodes))

    def test_release_suffix_is_weak_and_does_not_replace_the_work_title(self):
        for suffix, number in (("01", 1), ("45", 45)):
            with self.subTest(suffix=suffix):
                parsed = MediaParserService().parse(
                    context(f"父母爱情.H265.1080P.未删减版.{suffix}.mkv", "下载")
                )
                self.assertEqual("父母爱情", parsed.title_candidate)
                self.assertEqual(("H265", "1080p"), (parsed.video_codec_tag, parsed.resolution_tag))
                self.assertEqual((None, None, ()), (parsed.season, parsed.episode, parsed.episodes))
                self.assertEqual(number, parsed.episode_candidate)
                self.assertIn(
                    ParseEvidence(
                        "episode_candidate",
                        str(number),
                        EvidenceSource.FILENAME,
                        EvidenceConfidence.LOW,
                    ),
                    parsed.evidence,
                )

    def test_technical_numbers_and_explicit_episode_markers_are_not_weak_suffixes(self):
        for stem in (
            "电影.2",
            "电影.2.H265.1080p",
            "剧名.H265.1080p.2014",
            "剧名.H265.1080p.720",
            "剧名.H265.1080p.DDP5.1",
            "剧名.H265.1080p.AAC.2",
            "剧名.H265.1080p.音轨.2",
            "剧名.H265.1080p.v.2",
            "剧名.H265.1080p.未删减版.v2",
            "剧名.H265.1080p.00",
            "剧名.S01E.H265.1080p.45",
        ):
            with self.subTest(stem=stem):
                parsed = MediaParserService().parse(context(stem + ".mkv"))
                self.assertIsNone(parsed.episode_candidate)
        parsed = MediaParserService().parse(context("剧名.S01E01.H265.1080p.未删减版.45.mkv"))
        self.assertEqual(
            (1, (1,), None), (parsed.season, parsed.episodes, parsed.episode_candidate)
        )

    def test_work_season_candidate_does_not_become_a_parsed_season(self):
        for directory, title, year, number in (
            ("剧名 第二季", "剧名", None, 2),
            ("剧名 (2020) 第二季", "剧名", 2020, 2),
            ("剧名 第二季 (2020)", "剧名", 2020, 2),
            ("Show Season 03", "Show", None, 3),
            ("剧名 2", "剧名 2", None, None),
            ("剧名 2020", "剧名", 2020, None),
            ("剧集 第二季", "剧集 第二季", None, None),
        ):
            with self.subTest(directory=directory):
                parsed = MediaParserService().parse(
                    context("35高码.mp4", "library", directory), resource_root="library"
                )
                self.assertEqual(
                    (title, year, None), (parsed.title_candidate, parsed.year, parsed.season)
                )
                hint = parsed.work_season_candidate
                self.assertEqual(number, hint.season if hint else None)
                if hint:
                    self.assertEqual(title, hint.title)

    def test_library_root_and_extras_do_not_supply_new_season_evidence(self):
        parser = MediaParserService()
        parsed = parser.parse(context("22.mp4", "剧名 第二季"), resource_root="剧名 第二季")
        self.assertIsNone(parsed.work_season_candidate)
        self.assertEqual(22, parsed.episode_candidate)
        for extra in ("Extras", "花絮", "Trailers"):
            parsed = parser.parse(context("35高码.mp4", "Show", extra, "Season 02"))
            self.assertIsNone(parsed.episode_candidate)
            self.assertEqual("高码", parsed.version_tag)


# More than fifty deliberately varied real-world-style cases. Expected values are
# partial because absence is as meaningful as presence in a best-effort parser.
CASES = (
    (
        "The.Matrix.1999.1080p.BluRay.x264-GRP.mkv",
        (),
        {
            "title_candidate": "The Matrix",
            "year": 1999,
            "resolution_tag": "1080p",
            "source_tag": "BLURAY",
            "video_codec_tag": "H264",
            "release_group": "GRP",
        },
    ),
    (
        "Dune.Part.Two.2024.2160p.WEB-DL.H265.mkv",
        (),
        {
            "title_candidate": "Dune Part Two",
            "year": 2024,
            "resolution_tag": "2160p",
            "source_tag": "WEB-DL",
            "video_codec_tag": "H265",
        },
    ),
    (
        "2001.A.Space.Odyssey.1968.1080p.mkv",
        (),
        {"title_candidate": "2001 A Space Odyssey", "year": 1968},
    ),
    (
        "Title.1999.Remastered.2024.1080p.mkv",
        (),
        {"title_candidate": "Title", "year": 1999, "version_tag": "REMASTERED"},
    ),
    (
        "Blade.Runner.2049.2017.2160p.mkv",
        (),
        {"title_candidate": "Blade Runner 2049", "year": 2017},
    ),
    ("十二怒汉.1957.1080p.mkv", (), {"title_candidate": "十二怒汉", "year": 1957}),
    ("千と千尋の神隠し.2001.BluRay.mkv", (), {"title_candidate": "千と千尋の神隠し", "year": 2001}),
    ("Amélie.2001.1080p.mkv", (), {"title_candidate": "Amélie", "year": 2001}),
    ("Cidade de Deus (2002) [1080p].mkv", (), {"title_candidate": "Cidade de Deus", "year": 2002}),
    ("Wall-E.2008.720p.mkv", (), {"title_candidate": "Wall-E", "year": 2008}),
    (
        "The.Last.of.Us.S01E03.2160p.WEB-DL.DDP5.1.H.265.mkv",
        ("The.Last.of.Us.2023", "Season 01"),
        {
            "title_candidate": "The Last of Us",
            "year": 2023,
            "season": 1,
            "episode": 3,
            "episodes": (3,),
            "audio_codec_tag": "EAC3",
            "audio_channels_tag": "5.1",
            "video_codec_tag": "H265",
        },
    ),
    ("Breaking.Bad.S1E1.720p.mkv", (), {"season": 1, "episode": 1}),
    ("Show.S01E01E02.1080p.mkv", (), {"episodes": (1, 2)}),
    ("Show.S01E01E02E03.mkv", (), {"episodes": (1, 2, 3)}),
    ("Show.S01E01-E03.1080p.mkv", (), {"episodes": (1, 2, 3)}),
    ("Show.S01E01-03.1080p.mkv", (), {"episodes": (1, 2, 3)}),
    ("Show.1x01.HDTV.mkv", (), {"season": 1, "episode": 1, "source_tag": "HDTV"}),
    ("Show.01x01.mkv", (), {"season": 1, "episode": 1}),
    ("Show.EP01.mkv", (), {"episode": 1}),
    ("Show.ep02.mkv", (), {"episode": 2}),
    ("Show.E01.mkv", (), {"episode": 1}),
    ("动画.第01集.1080p.mkv", (), {"episode": 1}),
    ("动画.第1集.mkv", (), {"episode": 1}),
    ("动画.第01话.mkv", (), {"episode": 1}),
    ("动画.第1话.1080p.mkv", (), {"episode": 1}),
    (
        "S01E03.mkv",
        ("The Last of Us 2023", "Season 1"),
        {"title_candidate": "The Last of Us", "year": 2023, "season": 1, "episode": 3},
    ),
    (
        "03.mkv",
        ("Some Show 2020", "S02"),
        {"title_candidate": "Some Show", "year": 2020, "season": 2},
    ),
    ("Show.S02.E05.WEBRip.mkv", (), {"season": 2, "episode": 5, "source_tag": "WEBRIP"}),
    ("Show.S02-E05.mkv", (), {"season": 2, "episode": 5}),
    ("Show.12x123.mkv", (), {"season": 12, "episode": 123}),
    ("Show.E123.mkv", (), {"episode": 123}),
    (
        "Film.2020.4K.UHD.BluRay.REMUX.mkv",
        (),
        {"year": 2020, "resolution_tag": "2160p", "source_tag": "BLURAY"},
    ),
    ("Film.2020.1080i.BDRip.mkv", (), {"resolution_tag": "1080i", "source_tag": "BDRIP"}),
    ("Film.2020.720p.BRRip.mkv", (), {"source_tag": "BRRIP"}),
    ("Film.2020.576p.DVDRip.mkv", (), {"resolution_tag": "576p", "source_tag": "DVD"}),
    ("Film.2020.480p.WEBRip.mkv", (), {"resolution_tag": "480p", "source_tag": "WEBRIP"}),
    ("Film.2020.WEBDL.mkv", (), {"source_tag": "WEB-DL"}),
    ("Film.2020.WEB-Rip.mkv", (), {"source_tag": "WEBRIP"}),
    ("Film.2020.REMUX.mkv", (), {"source_tag": "REMUX"}),
    ("Film.2020.x265.mkv", (), {"video_codec_tag": "H265"}),
    ("Film.2020.HEVC.mkv", (), {"video_codec_tag": "H265"}),
    ("Film.2020.AVC.mkv", (), {"video_codec_tag": "H264"}),
    ("Film.2020.AV1.mkv", (), {"video_codec_tag": "AV1"}),
    ("Film.2020.VP9.mkv", (), {"video_codec_tag": "VP9"}),
    (
        "Film.2020.TrueHD.Atmos.7.1.mkv",
        (),
        {"audio_codec_tag": "TRUEHD", "audio_channels_tag": "7.1"},
    ),
    (
        "Film.2020.DTS-HD.MA.5.1.mkv",
        (),
        {"audio_codec_tag": "DTS-HD MA", "audio_channels_tag": "5.1"},
    ),
    ("Film.2020.AAC.2.0.mkv", (), {"audio_codec_tag": "AAC", "audio_channels_tag": "2.0"}),
    ("Film.2020.AC3.mkv", (), {"audio_codec_tag": "AC3"}),
    ("Film.2020.DD.mkv", (), {"audio_codec_tag": "AC3"}),
    ("Film.2020.E-AC3.mkv", (), {"audio_codec_tag": "EAC3"}),
    ("Film.2020.DTS.mkv", (), {"audio_codec_tag": "DTS"}),
    ("Film.2020.FLAC.mkv", (), {"audio_codec_tag": "FLAC"}),
    ("Film.2020.OPUS.mkv", (), {"audio_codec_tag": "OPUS"}),
    ("Film.2020.PCM.mkv", (), {"audio_codec_tag": "PCM"}),
    ("Film.2020.DV.HDR10Plus.mkv", (), {"hdr_tags": ("DV", "HDR10+")}),
    ("Film.2020.HDR10.mkv", (), {"hdr_tag": "HDR10"}),
    ("Film.2020.HDR.mkv", (), {"hdr_tag": "HDR"}),
    ("Film.2020.Extended.Cut.mkv", (), {"version_tag": "EXTENDED"}),
    ("Film.2020.Directors.Cut.mkv", (), {"version_tag": "DIRECTOR'S CUT"}),
    ("Film.2020.Theatrical.mkv", (), {"version_tag": "THEATRICAL"}),
    ("Film.2020.Unrated.mkv", (), {"version_tag": "UNRATED"}),
    ("Film.2020.IMAX.mkv", (), {"version_tag": "IMAX"}),
    ("Film.2020.Special.Edition.mkv", (), {"version_tag": "SPECIAL EDITION"}),
    ("Film.2020.Anniversary.mkv", (), {"version_tag": "ANNIVERSARY"}),
    ("Film.2020.CHS.ENG.mkv", (), {"language_tags": ("zh-CN", "en")}),
    ("Film.2020.zh-TW.jpn.mkv", (), {"language_tags": ("zh-TW", "ja")}),
    ("Film.2020.kor.mkv", (), {"language_tags": ("ko",)}),
    ("Movie_Name__2023__1080p.mkv", (), {"title_candidate": "Movie Name", "year": 2023}),
    (
        "Movie (2023) [WEB-DL] {H265}.mkv",
        (),
        {"title_candidate": "Movie", "year": 2023, "source_tag": "WEB-DL"},
    ),
    (
        "A.B.C.2022.PROPER.REPACK.1080p-GROUP.mkv",
        (),
        {"title_candidate": "A B C", "year": 2022, "release_group": "GROUP"},
    ),
    ("No.Year.Movie.1080p.mkv", (), {"title_candidate": "No Year Movie", "year": None}),
    ("Future.Movie.2200.1080p.mkv", (), {"year": None}),
    ("Old.Movie.1899.1080p.mkv", (), {"year": None}),
    ("Show.S01E03.mkv", ("Other Show 2021", "Season 02"), {"season": 1, "episode": 3}),
    ("Movie.2020.1080p.mkv", ("Movie 2019",), {"title_candidate": "Movie", "year": 2020}),
    (
        "episode.S03E07.mkv",
        ("Downloads", "TV", "Unicode 剧集 2024", "第03季"),
        {"season": 3, "episode": 7, "year": 2024},
    ),
    (
        "plain-file.mp4",
        ("Movies", "Plain File"),
        {"title_candidate": "plain-file", "extension": "mp4"},
    ),
)


class MediaParserTests(unittest.TestCase):
    def setUp(self) -> None:
        self.parser = MediaParserService()

    def test_representative_filename_and_path_corpus(self) -> None:
        self.assertGreaterEqual(len(CASES), 50)
        for filename, directories, expected in CASES:
            with self.subTest(filename=filename, directories=directories):
                result = self.parser.parse(context(filename, *directories))
                for field, value in expected.items():
                    self.assertEqual(getattr(result, field), value, field)

    def test_release_notes_stay_out_of_title_without_changing_filename_tags(self) -> None:
        filename = (
            "里约大冒险【国版新索原盘 上译国配 中字】 "
            "Rio.2011.CHN.2D.Blu-ray.1080p.AVC.DTS-HD.MA.5.1-doraemon.iso"
        )
        result = self.parser.parse(context(filename))
        self.assertEqual(result.title_candidate, "里约大冒险 Rio")
        self.assertEqual(result.year, 2011)
        self.assertEqual(result.resolution_tag, "1080p")
        self.assertEqual(result.source_tag, "BLURAY")
        self.assertEqual(result.video_codec_tag, "H264")
        self.assertEqual(result.audio_codec_tag, "DTS-HD MA")
        self.assertEqual(result.audio_channels_tag, "5.1")
        self.assertEqual(result.release_group, "doraemon")
        self.assertEqual(result.extension, "iso")
        self.assertEqual(result.original_filename, filename)
        self.assertIn("国版新索原盘 上译国配 中字", result.normalized_filename)

    def test_only_whole_recognized_bracket_notes_are_removed(self) -> None:
        for filename, title in (
            ("片名[上译国配]（中英双字）【港版原盘】副标题.mkv", "片名 副标题"),
            ("(500).Days.of.Summer.(2009).[1080p].mkv", "(500) Days of Summer"),
            ("片名【中字往事】（终章）[上译国配].2024.mkv", "片名【中字往事】（终章）"),
            ("片名【中字 往事】[传说].2024.mkv", "片名【中字 往事】[传说]"),
            ("片名【关于[国配]的往事】[中字].2024.mkv", "片名【关于[国配]的往事】"),
            ("片名【中字.2024.mkv", "片名【中字"),
            ("片名 国配 中字.2024.mkv", "片名 国配 中字"),
            ("[THX-1138].1971.iso", "[THX-1138]"),
            ("[DIY].2024.iso", "[DIY]"),
        ):
            with self.subTest(filename=filename):
                self.assertEqual(self.parser.parse(context(filename)).title_candidate, title)

    def test_disc_note_technical_tags_do_not_truncate_the_title(self) -> None:
        result = self.parser.parse(context("[4K 美版原盘 DIY].片名.2020.iso"))
        self.assertEqual(
            ("片名", 2020, "2160p"), (result.title_candidate, result.year, result.resolution_tag)
        )
        result = self.parser.parse(context("片名.[4K 美版原盘 DIY]-GRP.iso"))
        self.assertEqual(
            ("片名", "2160p", "GRP"),
            (result.title_candidate, result.resolution_tag, result.release_group),
        )

    def test_movie_release_labels_and_title_boundaries(self) -> None:
        cases = (
            ("七侠五义_4K265.mp4", "七侠五义", None, "2160p", "H265", None, None),
            ("一乐也  邵氏  4K  国粤双语.mkv", "一乐也", None, "2160p", None, None, None),
            ("一乐也.国粤双语.mkv", "一乐也", None, None, None, None, None),
            (
                "[亚当斯一家2][意大利版原盘 DIY国粤双语 简繁 双语字幕]"
                ".The.Addams.Family.2.2021.iso",
                "[亚当斯一家2] The Addams Family 2",
                2021,
                None,
                None,
                None,
                None,
            ),
            (
                "和平饭店 [UHD原盘DIY国粤音轨DTS-HD5.1对应国配字幕]Peace Hotel 1995.iso",
                "和平饭店 Peace Hotel",
                1995,
                "2160p",
                None,
                "DTS-HD MA",
                "5.1",
            ),
            (
                "吉星拱照.The.Fun, the.Luck, and.the.Tycoon.1990.iso",
                "吉星拱照 The Fun, the Luck, and the Tycoon",
                1990,
                None,
                None,
                None,
                None,
            ),
            (
                "[www.example.com].A计划2（终章）.1987.4K265.mkv",
                "A计划2（终章）",
                1987,
                "2160p",
                "H265",
                None,
                None,
            ),
            ("1917_4K265.mkv", "1917", None, "2160p", "H265", None, None),
            (
                "胡越的故事+投奔怒海 2in1.mkv",
                "胡越的故事+投奔怒海 2in1",
                None,
                None,
                None,
                None,
                None,
            ),
        )
        for filename, *expected in cases:
            with self.subTest(filename=filename):
                result = self.parser.parse(context(filename))
                self.assertEqual(filename, result.original_filename)
                self.assertEqual(
                    expected,
                    [
                        result.title_candidate,
                        result.year,
                        result.resolution_tag,
                        result.video_codec_tag,
                        result.audio_codec_tag,
                        result.audio_channels_tag,
                    ],
                )

    def test_year_cut_removes_only_a_verified_title_wrapper(self) -> None:
        for filename, title in (
            ("[心灵厨房 Soul Kitchen 2009][原盘中字][21.06GB].iso", "心灵厨房 Soul Kitchen"),
            ("[故事（终章），再见! (2009)][中字].iso", "故事（终章），再见!"),
            ("【故事[中字]，再见！ 2009】[1080p].mkv", "故事[中字]，再见！"),
            ("[REC].2009.[中字].mkv", "[REC]"),
            ("[片名 2009)[中字].iso", "[片名"),
            ("[片名 2009 未完][中字].iso", "[片名"),
        ):
            with self.subTest(filename=filename):
                result = self.parser.parse(context(filename))
                self.assertEqual(result.title_candidate, title)
                self.assertEqual(result.year, 2009)

    def test_conflicts_are_preserved_as_warnings_and_alternatives(self) -> None:
        result = self.parser.parse(
            context("Movie.2020.S01E01.mkv", "Other Movie 2019", "Season 02")
        )
        codes = {warning.code for warning in result.warnings}
        self.assertTrue(
            {
                ParseWarningCode.CONFLICTING_TITLE,
                ParseWarningCode.CONFLICTING_YEAR,
                ParseWarningCode.CONFLICTING_SEASON,
            }
            <= codes
        )
        self.assertIn("Other Movie", result.alternative_title_candidates)

    def test_weak_stems_use_the_work_directory_without_inventing_an_episode(self) -> None:
        for filename in ("22.mp4", "35高码.mp4"):
            with self.subTest(filename=filename):
                parsed = self.parser.parse(
                    context(
                        filename,
                        "Library",
                        "剧集",
                        "02红色2014.[4Kx264]【242.62GB】豆瓣9.2[hongse]",
                    ),
                    resource_root="Library",
                )
                self.assertEqual((parsed.title_candidate, parsed.year), ("红色", 2014))
                self.assertTrue(parsed.title_from_directory)
                self.assertEqual((parsed.season, parsed.episode, parsed.episodes), (None, None, ()))

    def test_numeric_work_titles_keep_their_numbers(self) -> None:
        for title, year in (("1917", 2019), ("2001 太空漫游", 1968)):
            with self.subTest(title=title):
                parsed = self.parser.parse(
                    context(title + ".mp4", "Library", "Unrelated 2024"),
                    resource_root="Library",
                )
                self.assertEqual((parsed.title_candidate, parsed.year), (title, None))
                self.assertFalse(parsed.title_from_directory)
                folder = self.parser.parse(
                    context("22.mp4", "Library", f"{title} ({year})"), resource_root="Library"
                )
                self.assertEqual((folder.title_candidate, folder.year), (title, year))

    def test_ancestor_root_and_generic_directory_are_not_work_titles(self) -> None:
        for dirs in (
            ("Library 2014",),
            ("Library 2014", "剧集"),
            ("Library 2014", "Other Work 2020", "Season 01", "Extras"),
        ):
            with self.subTest(dirs=dirs):
                parsed = self.parser.parse(context("35高码.mp4", *dirs), resource_root=dirs[0])
                self.assertFalse(parsed.title_from_directory)
                self.assertIsNone(parsed.year)

    def test_frame_dimensions_do_not_supply_filename_year_candidates(self) -> None:
        for stem, year in (
            ("Film.1920x1080", None),
            ("Film.1080x1920", None),
            ("Film.2020.1920x1080", 2020),
            ("Film.1920 X 1080.2020", 2020),
            ("Film.2020.3840×1920", 2020),
        ):
            with self.subTest(stem=stem):
                result = self.parser.parse(context(stem + ".mkv"))
                self.assertEqual(result.year, year)
                self.assertEqual(result.title_candidate, "Film")
                self.assertNotIn(
                    ParseWarningCode.MULTIPLE_YEAR_CANDIDATES,
                    {warning.code for warning in result.warnings},
                )

    def test_frame_dimensions_do_not_pollute_parent_year_or_episode(self) -> None:
        for directory, year in (("Show.1920x1080", None), ("Show.1920x1080.2020", 2020)):
            with self.subTest(directory=directory):
                result = self.parser.parse(context("1x02.mkv", directory, "Season 1"))
                self.assertEqual(result.title_candidate, "Show")
                self.assertEqual(result.year, year)
                self.assertEqual(result.season, 1)
                self.assertEqual(result.episodes, (2,))

    def test_year_rejects_adjacent_ascii_letters_and_digits(self) -> None:
        for stem, year in (
            ("Film.v2019", None),
            ("Film.2019remaster", None),
            ("Film.12019", None),
            ("Film.20191", None),
            ("片名 (2019)", 2019),
            ("片名.2019", 2019),
            ("片名2019年", 2019),
        ):
            with self.subTest(stem=stem):
                self.assertEqual(self.parser.parse(context(stem + ".mkv")).year, year)

    def test_staging_directory_does_not_supply_title_or_year_evidence(self) -> None:
        filename = "爱，死亡和机器人.S01E01.mkv"
        staging = ".cinedock-3eb2097ab329"
        result = self.parser.parse(context(filename, staging))
        self.assertEqual(result.title_candidate, "爱，死亡和机器人")
        self.assertIsNone(result.year)
        self.assertEqual((result.season, result.episodes), (1, (1,)))
        self.assertEqual(result.alternative_title_candidates, ())

        for directories in (("爱，死亡和机器人 (2019)",), ("爱，死亡和机器人 (2019)", staging)):
            with self.subTest(directories=directories):
                result = self.parser.parse(context(filename, *directories))
                self.assertEqual(result.year, 2019)
                self.assertEqual(result.alternative_title_candidates, ())

    def test_site_marked_release_prefix_and_chinese_season(self) -> None:
        filename = "梦幻天堂·龙网(www.321n.net).爱，死亡和机器人.第四季.第01集.mkv"
        result = self.parser.parse(context(filename))
        self.assertEqual(result.title_candidate, "爱，死亡和机器人")
        self.assertEqual((result.season, result.episodes, result.year), (4, (1,), None))
        self.assertEqual(result.release_group, "梦幻天堂·龙网")
        self.assertEqual(result.original_filename, filename)

    def test_chinese_season_markers_keep_episode_and_title_boundaries(self) -> None:
        for suffix, directories, season, episode in (
            ("第04季.第01集", (), 4, 1),
            ("第十季第2话", (), 10, 2),
            ("第二十三季.第3集", (), 23, 3),
            ("第零季.第4话", (), 0, 4),
            ("第5集", ("片名 (2020)", "第四季"), 4, 5),
        ):
            with self.subTest(suffix=suffix, directories=directories):
                result = self.parser.parse(context(f"片名.{suffix}.mkv", *directories))
                self.assertEqual(result.title_candidate, "片名")
                self.assertEqual((result.season, result.episodes), (season, (episode,)))

        for stem, title in (
            ("我的第四季.第01集", "我的第四季"),
            ("故事.第四季.2024", "故事 第四季"),
            ("片名(终章).副标题.S04E01", "片名(终章) 副标题"),
            ("片名(www.example.com).2024", "片名(www example com)"),
            ("片名 (www.example.com).副标题.S04E01", "片名 (www example com) 副标题"),
        ):
            with self.subTest(stem=stem):
                self.assertEqual(self.parser.parse(context(stem + ".mkv")).title_candidate, title)

    def test_technical_suffixes_are_not_release_groups(self) -> None:
        cases = (
            ("Film.2024.WEB-DL", "source_tag", "WEB-DL"),
            ("Film.2024.WEB.DL.wEb-dL", "source_tag", "WEB-DL"),
            ("Film.2024.DTS-HD", "audio_codec_tag", "DTS-HD MA"),
            ("Film.2024.DTS-HD.MA.5.1", "audio_channels_tag", "5.1"),
            ("Film.2024.AAC-5.1", "audio_channels_tag", "5.1"),
            ("Film.2024.2160p-HDR10", "hdr_tag", "HDR10"),
            ("Film.2024.1080p-REPACK", "resolution_tag", "1080p"),
        )
        for stem, field, tag in cases:
            with self.subTest(stem=stem):
                result = self.parser.parse(context(stem + ".mkv"))
                self.assertEqual(getattr(result, field), tag)
                self.assertEqual(result.title_candidate, "Film")
                self.assertIsNone(result.release_group)

    def test_release_groups_after_technical_tags_keep_their_original_spelling(self) -> None:
        for suffix, group in (
            ("WEB-DL-DL", "DL"),
            ("DTS-HD.MA.5.1-Team.One", "Team.One"),
            ("HDR10-HDR10Fans", "HDR10Fans"),
            ("x265-HD", "HD"),
        ):
            with self.subTest(suffix=suffix):
                result = self.parser.parse(context(f"Film.2024.{suffix}.MKV"))
                self.assertEqual(result.release_group, group)

    def test_invalid_and_malformed_inputs_are_safe(self) -> None:
        for filename in ("", ".", "..", "....mkv"):
            with self.subTest(filename=filename), self.assertRaises(ParserError):
                self.parser.parse(context(filename))
        result = self.parser.parse(context("Show.S01EXX.1080p.mkv"))
        self.assertIn(ParseWarningCode.MALFORMED_EPISODE, {item.code for item in result.warnings})

    def test_episode_range_is_bounded(self) -> None:
        result = MediaParserService(ParserOptions(episode_range_limit=10)).parse(
            context("Show.S01E01-E999999.mkv")
        )
        self.assertEqual(result.episodes, (1,))
        self.assertIn(
            ParseWarningCode.INVALID_EPISODE_RANGE, {item.code for item in result.warnings}
        )

    def test_parser_is_deterministic_and_handles_long_adversarial_input_quickly(self) -> None:
        for value in (
            ("A." * 5000) + "S01E01.2024.1080p.mkv",
            "[片名" + ("】" * 5000) + ".2024.mkv",
        ):
            started = time.monotonic()
            first = self.parser.parse(context(value))
            second = self.parser.parse(context(value))
            self.assertEqual(first, second)
            self.assertLess(time.monotonic() - started, 1.0)

    def test_parser_does_not_change_input_or_touch_external_state(self) -> None:
        item = context("Film.2020.1080p.mkv", "Movies")
        before = repr(item)
        self.parser.parse(item)
        self.assertEqual(repr(item), before)


if __name__ == "__main__":
    unittest.main()
