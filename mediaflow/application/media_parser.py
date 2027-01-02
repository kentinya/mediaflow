from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import PurePosixPath

from mediaflow.domain.parser import (
    EvidenceConfidence,
    EvidenceSource,
    FileContext,
    NfoMediaType,
    ParseEvidence,
    ParserError,
    ParserErrorCode,
    ParseResult,
    ParseWarning,
    ParseWarningCode,
    WorkSeasonCandidate,
)


@dataclass(frozen=True)
class ParserOptions:
    episode_range_limit: int = 100
    year_min: int = 1900
    year_max: int = 2100
    enable_chinese_episode_patterns: bool = True

    def __post_init__(self) -> None:
        if self.episode_range_limit < 1:
            raise ValueError("episode range limit must be positive")
        if self.year_min < 1 or self.year_max < self.year_min:
            raise ValueError("invalid year range")


RESOLUTION_RULES = (
    (re.compile(r"(?i)(?<!\w)(?:2160p|4k(?:[hx]?26[45])?|uhd)(?!\w)"), "2160p"),
    (re.compile(r"(?i)(?<!\w)(1080[pi]|720p|576p|480p)(?!\w)"), None),
)
SOURCE_RULES = (
    (re.compile(r"(?i)(?<!\w)(?:uhd[ ._-]*)?blu[ ._-]*ray(?!\w)"), "BLURAY"),
    (re.compile(r"(?i)(?<!\w)brrip(?!\w)"), "BRRIP"),
    (re.compile(r"(?i)(?<!\w)b[dr]rip(?!\w)"), "BDRIP"),
    (re.compile(r"(?i)(?<!\w)remux(?!\w)"), "REMUX"),
    (re.compile(r"(?i)(?<!\w)web[ ._-]*dl(?!\w)"), "WEB-DL"),
    (re.compile(r"(?i)(?<!\w)web[ ._-]*rip(?!\w)"), "WEBRIP"),
    (re.compile(r"(?i)(?<!\w)hdtv(?!\w)"), "HDTV"),
    (re.compile(r"(?i)(?<!\w)(?:dvd[ ._-]*rip|dvd)(?!\w)"), "DVD"),
)
VIDEO_RULES = (
    (re.compile(r"(?i)(?<!\w)(?:h[ .]?264|x264|avc|4k[hx]?264)(?!\w)"), "H264"),
    (re.compile(r"(?i)(?<!\w)(?:h[ .]?265|x265|hevc|4k[hx]?265)(?!\w)"), "H265"),
    (re.compile(r"(?i)(?<!\w)av1(?!\w)"), "AV1"),
    (re.compile(r"(?i)(?<!\w)vp9(?!\w)"), "VP9"),
)
_CHANNEL_LAYOUT = r"(?:2[ .]0|5[ .]1|7[ .]1)"
AUDIO_RULES = (
    (re.compile(r"(?i)(?<!\w)(?:true[ ._-]*hd)(?:[ ._-]*atmos)?(?!\w)"), "TRUEHD"),
    (
        re.compile(rf"(?i)(?<!\w)dts[ ._-]*hd(?:[ ._-]*ma)?(?={_CHANNEL_LAYOUT}(?!\d)|\W|$)"),
        "DTS-HD MA",
    ),
    (re.compile(r"(?i)(?<!\w)dts(?!\w)"), "DTS"),
    (re.compile(r"(?i)(?<!\w)(?:e[ ._-]*ac3|ddp|dd\+)(?=\d|\b)"), "EAC3"),
    (re.compile(r"(?i)(?<!\w)(?:ac3|dolby[ ._-]*digital|dd)(?=\d|\b)"), "AC3"),
    (re.compile(r"(?i)(?<!\w)aac(?!\w)"), "AAC"),
    (re.compile(r"(?i)(?<!\w)(?:lpcm|pcm)(?!\w)"), "PCM"),
    (re.compile(r"(?i)(?<!\w)flac(?!\w)"), "FLAC"),
    (re.compile(r"(?i)(?<!\w)opus(?!\w)"), "OPUS"),
)
HDR_RULES = (
    (re.compile(r"(?i)(?<!\w)(?:dolby[ ._-]*vision|dovi|dv)(?!\w)"), "DV"),
    (re.compile(r"(?i)(?<!\w)(?:hdr10\+|hdr10plus)(?!\w)"), "HDR10+"),
    (re.compile(r"(?i)(?<!\w)hdr10(?!\w)"), "HDR10"),
    (re.compile(r"(?i)(?<!\w)hdr(?!\w)"), "HDR"),
)
VERSION_RULES = (
    (re.compile(r"(?i)(?<!\w)extended(?:[ ._-]*cut)?(?!\w)"), "EXTENDED"),
    (re.compile(r"(?i)(?<!\w)director'?s?[ ._-]*cut(?!\w)"), "DIRECTOR'S CUT"),
    (re.compile(r"(?i)(?<!\w)theatrical(?!\w)"), "THEATRICAL"),
    (re.compile(r"(?i)(?<!\w)unrated(?!\w)"), "UNRATED"),
    (re.compile(r"(?i)(?<!\w)imax(?!\w)"), "IMAX"),
    (re.compile(r"(?i)(?<!\w)remastered(?!\w)"), "REMASTERED"),
    (re.compile(r"(?i)(?<!\w)special[ ._-]*edition(?!\w)"), "SPECIAL EDITION"),
    (re.compile(r"(?i)(?<!\w)anniversary(?!\w)"), "ANNIVERSARY"),
)
LANGUAGE_RULES = (
    (re.compile(r"(?i)(?<![\w-])(?:chs|zh-cn)(?![\w-])"), "zh-CN"),
    (re.compile(r"(?i)(?<![\w-])(?:cht|zh-tw)(?![\w-])"), "zh-TW"),
    (re.compile(r"(?i)(?<![\w-])zh(?![\w-])"), "zh"),
    (re.compile(r"(?i)(?<![\w-])(?:eng|en)(?![\w-])"), "en"),
    (re.compile(r"(?i)(?<![\w-])(?:jpn|ja)(?![\w-])"), "ja"),
    (re.compile(r"(?i)(?<![\w-])(?:kor|ko)(?![\w-])"), "ko"),
)
NOISE_PATTERN = re.compile(
    r"(?i)(?<!\w)(?:proper|repack|rerip|internal|multi|dual|10bit|8bit)(?!\w)"
)
CHANNEL_PATTERN = re.compile(rf"(?<!\d)({_CHANNEL_LAYOUT})(?!\d)")
FRAME_SIZE_PATTERN = re.compile(r"(?<!\d)\d{3,5} *[xX×] *\d{3,5}(?!\d)")
_TITLE_BOUNDARY_PATTERNS = (
    *(
        pattern
        for rules in (
            RESOLUTION_RULES,
            SOURCE_RULES,
            VIDEO_RULES,
            AUDIO_RULES,
            HDR_RULES,
            VERSION_RULES,
        )
        for pattern, _ in rules
    ),
    CHANNEL_PATTERN,
    FRAME_SIZE_PATTERN,
    NOISE_PATTERN,
)
_TECHNICAL_TAG_PATTERNS = (*_TITLE_BOUNDARY_PATTERNS, *(pattern for pattern, _ in LANGUAGE_RULES))
STANDARD_EPISODE = re.compile(
    r"(?i)(?<![A-Za-z0-9])S(?P<season>\d{1,2})[ .-]*E(?P<first>\d{1,4})"
    r"(?P<extra>(?:[ .]*E\d{1,4})*)(?:[ ]*-[ ]*E?(?P<end>\d{1,6}))?"
)
X_EPISODE = re.compile(r"(?i)(?<!\w)(?P<season>\d{1,2})x(?P<episode>\d{1,4})(?!\d)")
BARE_EPISODE = re.compile(r"(?i)(?<![A-Za-z0-9])(?:EP|E)[ ._-]?(?P<episode>\d{1,3})(?!\d)")
_CHINESE_SEASON = (
    r"第 *(?P<season>0*\d{1,2}|[零一二两三四五六七八九]|"
    r"[一二三四五六七八九]?十[一二三四五六七八九]?) *季"
)
CHINESE_EPISODE = re.compile(
    rf"(?:(?<!\S){_CHINESE_SEASON} *)?第 *0*(?P<episode>\d{{1,4}}) *(?:集|话)"
)
SEASON_DIRECTORY = re.compile(
    rf"(?:season[ ._-]*|s)0*(?P<latin_season>\d{{1,2}})|{_CHINESE_SEASON}", re.IGNORECASE
)
_WORK_SEASON_SUFFIX = re.compile(
    rf" +(?:season *|s)0*(?P<latin_season>[0-9]{{1,2}})$| *{_CHINESE_SEASON}$",
    re.IGNORECASE,
)
MALFORMED_EPISODE = re.compile(r"(?i)(?:S\d{1,2}E(?!\d)|SXXE\d|S\d{1,2}EXX)")
GENERIC_DIRECTORIES = {
    "download",
    "downloads",
    "movie",
    "movies",
    "tv",
    "tv shows",
    "series",
    "media",
    "video",
    "videos",
    "extras",
    "bonus",
    "sample",
    "samples",
    "电影",
    "电视",
    "剧集",
    "电视剧",
    "影视",
    "视频",
    "下载",
    "合集",
    "花絮",
}
_NUMBERED_VERSION = r"高码率?|低码率?"
_WEAK_WORK_TITLE = re.compile(rf"(?:[0-9]{{1,3}}|[0-9]{{1,4}}[ ._-]*(?:{_NUMBERED_VERSION}))")
_NUMBERED_EPISODE = re.compile(
    rf"(?P<episode>[0-9]{{1,3}})(?:[ ._-]*(?P<version>{_NUMBERED_VERSION}))?"
)
_115_NUMBERED_STEM = re.compile(r"115___([0-9]+)")
_TRAILING_EPISODE = re.compile(r"\.(?P<episode>[0-9]{1,3})$")
_EXTRA_DIRECTORY = re.compile(
    r"(?:extras?|bonus(?: features)?|featurettes?|specials|samples?|trailers?|花絮|预告片?)",
    re.IGNORECASE,
)
_ORDERED_FOLDER_TITLE = re.compile(r"^0[1-9][ ._-]*(?=[\u3400-\u9fff])")
_STAGING_DIRECTORY = re.compile(r"\.cinedock-[0-9a-f]{12}", re.IGNORECASE)
_TMDB_DIRECTORY_ID = re.compile(r"\[tmdbid-([1-9][0-9]{0,9})\]", re.IGNORECASE)
_EPISODE_TOTAL = re.compile(r"(?<![\w/])([0-9]{1,4})_([0-9]{1,4})(?![\w/])")
_RELEASE_SITE = r"www\.(?:[a-z0-9-]+\.)+[a-z]{2,}"
_RELEASE_SITE_PREFIX = re.compile(
    rf"(?:(?P<group>[^.()\[\]{{}}（）【】]+)(?<!\s)\({_RELEASE_SITE}\)[._]+"
    rf"|\[{_RELEASE_SITE}\][\s._]*)",
    re.IGNORECASE | re.ASCII,
)
_FILENAME_SEPARATORS = re.compile(r"[\s._\[\]{}()]+")
_TITLE_BRACKET_PAIRS = dict(zip("[【(（［{", "]】)）］}", strict=True))
_TITLE_BRACKET = re.compile(r"[\[\]【】()（）［］{}]")
_SQUARE_CLOSERS = frozenset("]】］")
# Match a disc label with the extra closer, alone or before a bracketed work and year.
_DISC_RELEASE_PREFIX = re.compile(r"^\[[A-Z]{2,8}-[0-9]{2,4}\]\]+[\s._]*(?=\[[^\[\]]+\s+\d{4}\]|$)")
_RELEASE_NOTE_SEPARATOR = re.compile(r"[\s._,，、+]+")
_RELEASE_NOTE_TOKEN = re.compile(
    r"(?:对应)?(?:(?:国配|粤配|中文|中英|简英|繁英|简中|繁中|简繁|简体|繁体|国粤|无)"
    r"(?:双语)?|双语)字幕"
    r"|(?:(?:国|港|台|日|美|英|法|德|意|意大利)版)?(?:新索|蓝光)?原盘(?:中字)?"
    r"|(?:国粤|国语|普通话|粤语)(?:双语|音轨|配音)"
    r"|(?:上译|央视)?国配|粤配|国(?:台)?粤配"
    r"|(?:原生|简体|繁体)?中字|中英双字|邵氏"
)
_RELEASE_NOTE_QUALIFIER = re.compile(r"DIY|简繁", re.IGNORECASE)
_RELEASE_NOTE_SCRIPT_BOUNDARY = re.compile(
    r"(?<=[\u3400-\u9fff])(?=[a-zA-Z0-9])|(?<=[a-zA-Z0-9])(?=[\u3400-\u9fff])"
)
_RELEASE_NOTE_TECHNICAL_PATTERNS = (
    *(
        pattern
        for rules in (RESOLUTION_RULES, SOURCE_RULES, VIDEO_RULES, AUDIO_RULES, HDR_RULES)
        for pattern, _ in rules
    ),
    CHANNEL_PATTERN,
)
_BARE_AUDIO_LABEL = re.compile(r"(?<=\S) 国粤(?:双语|音轨) *$")
_STUDIO_LABEL = re.compile(r"(?<=\S) 邵氏 *$")


class FilenameNormalizer:
    @staticmethod
    def normalize(value: str) -> str:
        return _FILENAME_SEPARATORS.sub(" ", value).strip()


@dataclass(frozen=True)
class _EpisodeInfo:
    season: int | None = None
    episodes: tuple[int, ...] = ()
    span: tuple[int, int] | None = None
    confidence: EvidenceConfidence = EvidenceConfidence.LOW
    warnings: tuple[ParseWarning, ...] = ()


class FilenameParser:
    def __init__(self, options: ParserOptions | None = None) -> None:
        self.options = options or ParserOptions()

    def parse(self, context: FileContext) -> ParseResult:
        filename = context.filename.strip()
        if not filename or filename in {".", ".."}:
            raise ParserError(ParserErrorCode.INVALID_INPUT, "filename is empty or invalid")
        actual_name = PurePosixPath(filename.replace("\\", "/")).name
        extension = context.extension.lower().lstrip(".")
        if not extension and "." in actual_name:
            extension = actual_name.rsplit(".", 1)[1].lower()
        stem = (
            actual_name[: -(len(extension) + 1)]
            if extension and actual_name.lower().endswith("." + extension)
            else actual_name
        )
        if not stem or not re.search(r"\w", stem, re.UNICODE):
            raise ParserError(ParserErrorCode.INVALID_INPUT, "filename has no parseable content")
        if prefix := _RELEASE_SITE_PREFIX.match(stem):
            # Exclude the entire prefix before interpreting title or tag evidence.
            result = self._parse_text(actual_name, stem[prefix.end() :], extension)
            # A named site prefix followed only by a year-like number can be
            # a parenthetical in the title followed by its year.
            candidate = result.title_candidate
            year_like = candidate.isdecimal() and len(candidate) == 4
            if candidate and not (prefix.group("group") and year_like):
                return replace(
                    result,
                    normalized_filename=FilenameNormalizer.normalize(stem),
                    release_group=result.release_group or prefix.group("group"),
                )
        return self._parse_text(actual_name, stem, extension)

    def _parse_text(self, original: str, stem: str, extension: str) -> ParseResult:
        original_stem = PurePosixPath(original).stem
        export_number = _115_NUMBERED_STEM.fullmatch(original_stem)
        normalized = FilenameNormalizer.normalize(stem)
        # A 115 export label supplies no work title, year, or release tags.
        title_stem, tag_stem = ("", "") if export_number else _release_texts(stem)
        title_text = FilenameNormalizer.normalize(title_stem)
        tag_text = FilenameNormalizer.normalize(tag_stem) if tag_stem != stem else normalized
        warnings: list[ParseWarning] = []
        evidence: list[ParseEvidence] = []
        episode = self._episode(title_text)
        warnings.extend(episode.warnings)
        malformed_episode = MALFORMED_EPISODE.search(title_text)
        if malformed_episode:
            warnings.append(
                ParseWarning(ParseWarningCode.MALFORMED_EPISODE, "malformed episode marker")
            )

        year, year_span, year_candidates = self._year(title_text)
        if len(year_candidates) > 1:
            warnings.append(
                ParseWarning(ParseWarningCode.MULTIPLE_YEAR_CANDIDATES, "multiple filename years")
            )
        resolution, _ = _first_rule(tag_text, RESOLUTION_RULES)
        source, _ = _first_rule(tag_text, SOURCE_RULES)
        video, _ = _first_rule(tag_text, VIDEO_RULES)
        audio, _ = _first_rule(tag_text, AUDIO_RULES)
        hdr_tags, _ = _all_rules(tag_text, HDR_RULES)
        versions, _ = _all_rules(tag_text, VERSION_RULES)
        languages, _ = _all_rules(tag_text, LANGUAGE_RULES)
        channel_match = CHANNEL_PATTERN.search(tag_text)
        channels = channel_match.group(1).replace(" ", ".") if channel_match else None
        technical_start = min(
            (
                match.start()
                for pattern in _TITLE_BOUNDARY_PATTERNS
                if (match := pattern.search(title_text))
            ),
            default=None,
        )
        boundaries = [span[0] for span in (episode.span, year_span) if span is not None]
        if technical_start is not None:
            boundaries.append(technical_start)
        boundary = min(boundaries, default=None)
        title = _filename_title(title_stem, boundary, year_span)
        audio_label = _BARE_AUDIO_LABEL.search(title)
        if audio_label:
            title = title[: audio_label.start()]
        if audio_label or (boundary is not None and boundary == technical_start):
            title = _STUDIO_LABEL.sub("", title)
        release_group = self._release_group(
            stem, normalized, boundary is not None or resolution is not None
        )
        if release_group and title.endswith("-" + release_group):
            title = title[: -(len(release_group) + 1)].rstrip()
        raw_region = title_text[boundary:].strip() if boundary is not None else ""
        raw_tags = tuple(dict.fromkeys(token for token in raw_region.split() if token))

        if title:
            evidence.append(
                ParseEvidence(
                    "title_candidate", title, EvidenceSource.FILENAME, EvidenceConfidence.HIGH
                )
            )
        if year is not None:
            evidence.append(
                ParseEvidence("year", str(year), EvidenceSource.FILENAME, EvidenceConfidence.HIGH)
            )
        if episode.season is not None:
            evidence.append(
                ParseEvidence(
                    "season", str(episode.season), EvidenceSource.FILENAME, episode.confidence
                )
            )
        if episode.episodes:
            evidence.append(
                ParseEvidence(
                    "episodes",
                    ",".join(map(str, episode.episodes)),
                    EvidenceSource.FILENAME,
                    episode.confidence,
                )
            )
        for field, value in (
            ("resolution_tag", resolution),
            ("source_tag", source),
            ("video_codec_tag", video),
            ("audio_codec_tag", audio),
        ):
            if value:
                evidence.append(
                    ParseEvidence(field, value, EvidenceSource.FILENAME, EvidenceConfidence.HIGH)
                )

        episode_candidate = None
        # A standalone number must occupy the original stem. In a titled
        # release, accept only a dot-delimited number after known release tags.
        numbered = _NUMBERED_EPISODE.fullmatch(export_number[1] if export_number else original_stem)
        trailing = (
            _trailing_episode(stem)
            if title
            and technical_start is not None
            and episode.span is None
            and not malformed_episode
            else None
        )
        if number_match := numbered or trailing:
            number = int(number_match["episode"])
            if number > 0 and number not in {480, 576, 720}:
                episode_candidate = number
                evidence.append(
                    ParseEvidence(
                        "episode_candidate",
                        str(number),
                        EvidenceSource.FILENAME,
                        EvidenceConfidence.LOW,
                    )
                )
        if numbered:
            if version := numbered["version"]:
                versions = (version, *versions)
                evidence.append(
                    ParseEvidence(
                        "version_tag", version, EvidenceSource.FILENAME, EvidenceConfidence.HIGH
                    )
                )

        return ParseResult(
            title_candidate=title,
            episode_candidate=episode_candidate,
            year=year,
            season=episode.season,
            episode=episode.episodes[0] if episode.episodes else None,
            episodes=episode.episodes,
            resolution_tag=resolution,
            source_tag=source,
            video_codec_tag=video,
            audio_tag=audio,
            hdr_tag=hdr_tags[0] if hdr_tags else None,
            version_tag=versions[0] if versions else None,
            release_group=release_group,
            original_filename=original,
            normalized_filename=normalized,
            audio_codec_tag=audio,
            audio_channels_tag=channels,
            hdr_tags=hdr_tags,
            version_tags=versions,
            language_tags=languages,
            extension=extension,
            raw_tags=raw_tags,
            evidence=tuple(evidence),
            warnings=tuple(dict.fromkeys(warnings)),
        )

    def _year(self, normalized: str) -> tuple[int | None, tuple[int, int] | None, tuple[int, ...]]:
        valid = tuple(
            match
            for match in _year_matches(normalized)
            if self.options.year_min <= int(match.group(1)) <= self.options.year_max
        )
        if not valid:
            return None, None, ()
        selected = valid[0]
        if len(valid) > 1:
            between = normalized[valid[0].end() : valid[-1].start()]
            has_release_version = any(pattern.search(between) for pattern, _ in VERSION_RULES)
            if not has_release_version:
                selected = valid[-1]
        return (
            int(selected.group(1)),
            selected.span(),
            tuple(int(match.group(1)) for match in valid),
        )

    def _episode(self, normalized: str) -> _EpisodeInfo:
        match = STANDARD_EPISODE.search(normalized)
        if match:
            season = int(match.group("season"))
            first = int(match.group("first"))
            extras = tuple(
                int(value) for value in re.findall(r"(?i)E(\d{1,4})", match.group("extra"))
            )
            end_text = match.group("end")
            if end_text:
                end = int(end_text)
                if end < first or end - first + 1 > self.options.episode_range_limit:
                    warning = ParseWarning(
                        ParseWarningCode.INVALID_EPISODE_RANGE,
                        "episode range exceeds safety limit or is reversed",
                    )
                    return _EpisodeInfo(
                        season, (first,), match.span(), EvidenceConfidence.HIGH, (warning,)
                    )
                episodes = tuple(range(first, end + 1))
            else:
                episodes = tuple(dict.fromkeys((first, *extras)))
            return _EpisodeInfo(season, episodes, match.span(), EvidenceConfidence.HIGH)
        match = X_EPISODE.search(normalized)
        if match:
            return _EpisodeInfo(
                int(match.group("season")),
                (int(match.group("episode")),),
                match.span(),
                EvidenceConfidence.HIGH,
            )
        if self.options.enable_chinese_episode_patterns:
            match = CHINESE_EPISODE.search(normalized)
            if match:
                season = match.group("season")
                return _EpisodeInfo(
                    _season_number(season) if season else None,
                    (int(match.group("episode")),),
                    match.span(),
                    EvidenceConfidence.HIGH,
                )
        match = BARE_EPISODE.search(normalized)
        if match:
            return _EpisodeInfo(
                None, (int(match.group("episode")),), match.span(), EvidenceConfidence.LOW
            )
        return _EpisodeInfo()

    @staticmethod
    def _release_group(stem: str, normalized: str, has_release_tag: bool) -> str | None:
        if not has_release_tag:
            return None
        match = re.search(r"-([A-Za-z0-9][A-Za-z0-9_.]{1,31})$", stem)
        if not match:
            return None
        # The hyphen survives normalization, so this maps the group start
        # into the text used by the existing tag rules.
        start = len(normalized) - len(FilenameNormalizer.normalize(match[0])) + 1
        if any(
            tag.start() <= start < tag.end()
            for pattern in _TECHNICAL_TAG_PATTERNS
            for tag in pattern.finditer(normalized)
        ):
            return None
        return match[1]


@dataclass(frozen=True)
class PathParseResult:
    title_candidate: str = ""
    year: int | None = None
    season: int | None = None
    evidence: tuple[ParseEvidence, ...] = ()
    work_season_candidate: WorkSeasonCandidate | None = None
    in_extras: bool = False


class PathParser:
    def __init__(self, options: ParserOptions | None = None) -> None:
        self.options = options or ParserOptions()

    def parse(self, context: FileContext, *, resource_root: str | None = None) -> PathParseResult:
        directories = _work_directories(context, resource_root)
        in_extras = any(
            _EXTRA_DIRECTORY.fullmatch(FilenameNormalizer.normalize(directory))
            for directory in directories
        )
        directories = tuple(
            value
            for value in directories
            if value and value not in {"/", "."} and not _STAGING_DIRECTORY.fullmatch(value)
        )[-4:]
        season = None
        evidence: list[ParseEvidence] = []
        for index in range(len(directories) - 1, -1, -1):
            directory = FilenameNormalizer.normalize(directories[index])
            match = SEASON_DIRECTORY.fullmatch(directory)
            if match:
                season = _season_number(match.group("latin_season") or match.group("season"))
                evidence.append(
                    ParseEvidence(
                        "season",
                        str(season),
                        EvidenceSource.SEASON_DIRECTORY,
                        EvidenceConfidence.HIGH,
                    )
                )
                break
        title_directory = directories[-1] if directories else ""
        if SEASON_DIRECTORY.fullmatch(FilenameNormalizer.normalize(title_directory)):
            title_directory = directories[-2] if len(directories) >= 2 else ""
        work_season = None
        title, year = self.work_title(title_directory)
        if not in_extras:
            cleaned, _ = _release_texts(_TMDB_DIRECTORY_ID.sub("", title_directory))
            normalized = FilenameNormalizer.normalize(cleaned)
            season_label = normalized
            suffix = _WORK_SEASON_SUFFIX.search(season_label)
            if suffix is None and year is not None:
                # Also accept a season marker immediately before the recognized year.
                season_label = title
                suffix = _WORK_SEASON_SUFFIX.search(season_label)
            if suffix and suffix.start():
                base_title, base_year = self.work_title(season_label[: suffix.start()])
                base_year = base_year or year
                if usable_work_title(base_title, year=base_year):
                    number = _season_number(suffix["latin_season"] or suffix["season"])
                    if base_year is not None:
                        base_title = _ORDERED_FOLDER_TITLE.sub("", base_title, count=1)
                    work_season = WorkSeasonCandidate(base_title, number)
                    evidence.append(
                        ParseEvidence(
                            "season_candidate",
                            str(number),
                            EvidenceSource.PARENT_DIRECTORY,
                            EvidenceConfidence.LOW,
                        )
                    )
                    title, year = base_title, base_year
        if not usable_work_title(title, year=year) or SEASON_DIRECTORY.fullmatch(
            FilenameNormalizer.normalize(title_directory)
        ):
            title, year = "", None
        if title:
            evidence.append(
                ParseEvidence(
                    "title_candidate",
                    title,
                    EvidenceSource.PARENT_DIRECTORY,
                    EvidenceConfidence.MEDIUM,
                )
            )
        if year is not None:
            evidence.append(
                ParseEvidence(
                    "year", str(year), EvidenceSource.PARENT_DIRECTORY, EvidenceConfidence.MEDIUM
                )
            )
        return PathParseResult(title, year, season, tuple(evidence), work_season, in_extras)

    def work_title(self, directory: str) -> tuple[str, int | None]:
        title_stem, _ = _release_texts(directory)
        normalized = FilenameNormalizer.normalize(title_stem)
        year, span = self._year(normalized)
        boundary = span[0] if span else len(normalized)
        if frame_size := FRAME_SIZE_PATTERN.search(normalized):
            boundary = min(boundary, frame_size.start())
        title = _clean_title(normalized[:boundary])
        if title.casefold() in GENERIC_DIRECTORIES:
            title = ""
        return title, year

    def _year(self, value: str) -> tuple[int | None, tuple[int, int] | None]:
        for match in _year_matches(value):
            year = int(match.group(1))
            if self.options.year_min <= year <= self.options.year_max:
                return year, match.span()
        return None, None


def _work_directories(
    context: FileContext, resource_root: str | None, *, include_root: bool = False
) -> tuple[str, ...]:
    if resource_root is not None:
        parent = PurePosixPath(context.path.lstrip("/")).parent
        root = PurePosixPath(resource_root.lstrip("/"))
        if not parent.is_relative_to(root):
            return ()
        directories = parent.relative_to(root).parts
        return (root.name, *directories) if include_root and root.name else directories
    if context.parent_directories:
        return context.parent_directories
    path = context.parent_path or str(PurePosixPath(context.path.replace("\\", "/")).parent)
    return tuple(part for part in PurePosixPath(path).parts if part not in {"/", "."})


def usable_work_title(title: str, *, year: int | None = None) -> bool:
    return bool(title) and (
        (year is not None and title.isdecimal()) or not _WEAK_WORK_TITLE.fullmatch(title)
    )


def _trailing_episode(stem: str) -> re.Match[str] | None:
    tail = _TRAILING_EPISODE.search(stem)
    if tail is None:
        return None
    prefix = FilenameNormalizer.normalize(stem[: tail.start()]).removesuffix(" 未删减版")
    # Audio/channel numbers and numbered versions are not episode evidence.
    if any(
        match.end() == len(prefix)
        for pattern, _ in (*RESOLUTION_RULES, *SOURCE_RULES, *VIDEO_RULES)
        for match in pattern.finditer(prefix)
    ):
        return tail
    return None


class ParseResultMerger:
    @staticmethod
    def merge(filename: ParseResult, path: PathParseResult) -> ParseResult:
        warnings = list(filename.warnings)
        alternatives = list(filename.alternative_title_candidates)
        title = filename.title_candidate
        path_evidence = path.evidence
        conflicting_title = False
        if path.title_candidate:
            if not usable_work_title(title, year=filename.year) or (
                title.casefold() == "episode" and filename.episodes and filename.year is None
            ):
                if title and title != path.title_candidate:
                    alternatives.append(title)
                title = (
                    _ORDERED_FOLDER_TITLE.sub("", path.title_candidate, count=1)
                    if path.year is not None
                    else path.title_candidate
                )
                path_evidence = tuple(
                    replace(evidence, value=title)
                    if evidence.field == "title_candidate"
                    else evidence
                    for evidence in path_evidence
                )
            elif _comparable(title) != _comparable(path.title_candidate):
                conflicting_title = True
                alternatives.append(path.title_candidate)
                warnings.append(
                    ParseWarning(
                        ParseWarningCode.CONFLICTING_TITLE,
                        "filename and directory title candidates conflict",
                    )
                )
        year = filename.year if filename.year is not None or conflicting_title else path.year
        if filename.year is not None and path.year is not None and filename.year != path.year:
            warnings.append(
                ParseWarning(
                    ParseWarningCode.CONFLICTING_YEAR,
                    "filename and directory year candidates conflict",
                )
            )
        season = filename.season if filename.season is not None else path.season
        if (
            filename.season is not None
            and path.season is not None
            and filename.season != path.season
        ):
            warnings.append(
                ParseWarning(
                    ParseWarningCode.CONFLICTING_SEASON,
                    "filename and directory season candidates conflict",
                )
            )
        return replace(
            filename,
            title_candidate=title,
            alternative_title_candidates=tuple(dict.fromkeys(alternatives)),
            year=year,
            season=season,
            episode_candidate=None if path.in_extras else filename.episode_candidate,
            work_season_candidate=path.work_season_candidate,
            evidence=tuple(
                item
                for item in filename.evidence
                if not path.in_extras or item.field != "episode_candidate"
            )
            + path_evidence,
            warnings=tuple(dict.fromkeys(warnings)),
        )


class MediaParserService:
    def __init__(self, options: ParserOptions | None = None) -> None:
        self.options = options or ParserOptions()
        self.filename_parser = FilenameParser(self.options)
        self.path_parser = PathParser(self.options)

    def parse(self, context: FileContext, *, resource_root: str | None = None) -> ParseResult:
        filename = self.filename_parser.parse(context)
        path = self.path_parser.parse(context, resource_root=resource_root)
        return ParseResultMerger.merge(filename, path)


@dataclass(frozen=True)
class TaggedEpisodeInference:
    directory_title: str
    filename_title: str
    episode: int | None = None
    season_total: int | None = None


@dataclass(frozen=True)
class TaggedTVDirectory:
    provider_id: str
    inference: TaggedEpisodeInference | None = None


def tagged_tv_directory(
    context: FileContext, parsed: ParseResult, *, resource_root: str | None = None
) -> TaggedTVDirectory | None:
    """Read local evidence without promoting a possible episode to a parsed episode."""
    # A deliberately tagged library root can supply an explicit ID, not a title.
    directories = _work_directories(context, resource_root, include_root=True)
    if not directories or parsed.nfo_media_type is NfoMediaType.MOVIE:
        return None
    index = -1
    if SEASON_DIRECTORY.fullmatch(FilenameNormalizer.normalize(directories[index])):
        if len(directories) < 2:
            return None
        index = -2
    directory = directories[index]
    ids = set(_TMDB_DIRECTORY_ID.findall(directory))
    if len(ids) != 1:
        return None
    provider_id = ids.pop()
    if parsed.episodes or parsed.episode_candidate is not None:
        return TaggedTVDirectory(provider_id)
    stem = PurePosixPath(parsed.original_filename).stem
    if any(warning.code is ParseWarningCode.MALFORMED_EPISODE for warning in parsed.warnings):
        return None
    directory_title = ""
    tagged_root = (
        resource_root is not None
        and bool(PurePosixPath(resource_root).name)
        and len(directories) + index == 0
    )
    if not tagged_root:
        if parsed.work_season_candidate:
            directory_title = parsed.work_season_candidate.title
        else:
            directory_title, _ = PathParser().work_title(_TMDB_DIRECTORY_ID.sub("", directory))
    pairs = tuple(_EPISODE_TOTAL.finditer(stem))
    if pairs:
        # A second pair is not an episode range or evidence for either number.
        pair = pairs[0]
        filename_title = (
            FilenameParser()
            ._parse_text(parsed.original_filename, stem[: pair.start()].strip(), parsed.extension)
            .title_candidate
        )
        episode, total = map(int, pair.groups()) if len(pairs) == 1 else (0, 0)
        inference = TaggedEpisodeInference(directory_title, filename_title, episode, total)
    else:
        filename_title = next(
            (
                item.value
                for item in parsed.evidence
                if item.field == "title_candidate" and item.source is EvidenceSource.FILENAME
            ),
            "",
        )
        if (
            not directory_title
            or not filename_title
            or _comparable(stem) != _comparable(filename_title)
        ):
            return None
        inference = TaggedEpisodeInference(directory_title, filename_title)
    return TaggedTVDirectory(provider_id, inference=inference)


def _season_number(value: str) -> int:
    if value.isdecimal():
        return int(value)
    digits = "零一二三四五六七八九"
    if "十" not in value:
        return digits.index(value.replace("两", "二"))
    tens, _, ones = value.partition("十")
    return (digits.index(tens) if tens else 1) * 10 + (digits.index(ones) if ones else 0)


def _year_matches(value: str) -> Iterator[re.Match[str]]:
    # Mask dimensions without shifting the offsets used to extract titles.
    without_frame_sizes = FRAME_SIZE_PATTERN.sub(lambda match: " " * len(match[0]), value)
    # A leading number belongs to the title (1917, 2001 A Space Odyssey).
    return (
        match
        for match in re.finditer(r"(?<![A-Za-z\d])(\d{4})(?![A-Za-z\d])", without_frame_sizes)
        if match.start() != 0
    )


def _first_rule(value: str, rules):
    best = None
    normalized = None
    for pattern, output in rules:
        match = pattern.search(value)
        if match and (best is None or match.start() < best.start()):
            best = match
            normalized = output or match.group(1).lower()
    return normalized, best


def _all_rules(value: str, rules) -> tuple[tuple[str, ...], tuple[re.Match[str], ...]]:
    found: list[tuple[int, str, re.Match[str]]] = []
    for pattern, output in rules:
        if match := pattern.search(value):
            found.append((match.start(), output, match))
    found.sort(key=lambda item: item[0])
    values = tuple(dict.fromkeys(item[1] for item in found))
    return values, tuple(item[2] for item in found)


def _filename_title(stem: str, boundary: int | None, year_span: tuple[int, int] | None) -> str:
    start = 0
    if boundary is not None:
        # Map the evidence boundary back to the stem, where title brackets still exist.
        end = boundary
        for separator in _FILENAME_SEPARATORS.finditer(stem):
            if separator.start() >= end:
                break
            end += len(separator[0]) - (1 if separator.start() else 0)
        if year_span and boundary == year_span[0]:
            year_end = end + year_span[1] - year_span[0]
            if _has_title_year_wrapper(stem, end, year_end):
                start = 1
        # Do not keep the opening bracket of a year, episode or technical suffix.
        stem = stem[:end].rstrip().rstrip("._ \t([{（【［")

    return _clean_title(re.sub(r"[._]+", " ", stem[start:]))


def _has_title_year_wrapper(stem: str, year_start: int, year_end: int) -> bool:
    if not year_start or stem[0] not in _TITLE_BRACKET_PAIRS:
        return False
    # The first group must still enclose the year and close immediately after it.
    closers: list[str] = []
    for bracket in _TITLE_BRACKET.finditer(stem, 0, year_start):
        if closer := _TITLE_BRACKET_PAIRS.get(bracket[0]):
            closers.append(closer)
        elif not closers or bracket[0] != closers.pop() or not closers:
            return False
    suffix = (char for char in stem[year_end:] if not char.isspace())
    return all(next(suffix, None) == closer for closer in reversed(closers))


def is_release_note(value: str) -> bool:
    # Technical qualifiers do not alone make a bracketed title a release note.
    value = FilenameNormalizer.normalize(_RELEASE_NOTE_SCRIPT_BOUNDARY.sub(" ", value))
    for pattern in _RELEASE_NOTE_TECHNICAL_PATTERNS:
        value = pattern.sub(" ", value)
    has_note = False
    for token in _RELEASE_NOTE_SEPARATOR.split(value):
        if not token or _RELEASE_NOTE_QUALIFIER.fullmatch(token):
            continue
        end = 0
        while match := _RELEASE_NOTE_TOKEN.match(token, end):
            end = match.end()
        if end != len(token):
            return False
        has_note = True
    return has_note


def _release_texts(stem: str) -> tuple[str, str]:
    # Only remove complete top-level groups, not a note-like phrase nested in a title.
    closers: list[str] = []
    title_parts: list[str] = []
    tag_parts: list[str] = []
    start = kept_from = 0
    previous = -1
    for bracket in _TITLE_BRACKET.finditer(stem):
        flat_group = previous == start
        previous = bracket.start()
        value = bracket[0]
        if closer := _TITLE_BRACKET_PAIRS.get(value):
            if not closers:
                start = bracket.start()
            closers.append(closer)
        elif closers:
            note = (
                flat_group
                and len(closers) == 1
                and is_release_note(stem[start + 1 : bracket.start()])
            )
            if value != closers[-1] and not (
                note and value in _SQUARE_CLOSERS and closers[-1] in _SQUARE_CLOSERS
            ):
                continue
            closers.pop()
            if note:
                title_parts.append(stem[kept_from:start])
                tag_parts.append(stem[kept_from : start + 1])
                tag_parts.append(
                    _RELEASE_NOTE_SCRIPT_BOUNDARY.sub(" ", stem[start + 1 : bracket.start()])
                )
                tag_parts.append(value)
                kept_from = bracket.end()
    title_parts.append(stem[kept_from:])
    tag_parts.append(stem[kept_from:])
    title = _DISC_RELEASE_PREFIX.sub("", " ".join(title_parts).strip())
    return title, "".join(tag_parts)


def _clean_title(value: str) -> str:
    value = re.sub(r"^[\s._-]+|[\s._-]+$", "", value)
    return re.sub(r"\s+", " ", value)


def _comparable(value: str) -> str:
    return re.sub(r"\W+", "", value, flags=re.UNICODE).casefold()
