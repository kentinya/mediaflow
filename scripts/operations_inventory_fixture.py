"""Temporary managed state, media files and Provider fixtures for browser acceptance."""

from __future__ import annotations

import dataclasses
import json
import os
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from mediaflow.application.accounts import hash_password
from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.application.scanner import StorageScanner
from mediaflow.application.strategy_test import (
    SyntheticMetadataProvider,
)
from mediaflow.domain.accounts import Account
from mediaflow.domain.configuration_management import (
    ConfigurationDestinationPrecheckStatus,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
)
from mediaflow.domain.metadata import (
    EpisodeIdentity,
    MediaCandidate,
    MediaIdentity,
    MediaType,
    MetadataError,
    MetadataErrorCode,
)
from mediaflow.domain.security import (
    ApiRole,
)
from mediaflow.infrastructure.runtime_configuration import (
    load_managed_runtime_configuration,
    with_managed_snapshot,
)
from mediaflow.infrastructure.sqlite_configuration_management import (
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import (
    SQLiteTaskRepository,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
E2E_ACCOUNT_PASSWORD = "e2e-password"
SCHEDULED_DEFINITION_ID = "harness-scheduled"
SCHEDULED_SCOPE = "Scheduled"
CONTINUATION_DEFINITION_ID = "harness-continuation"
CONTINUATION_SCOPE = "C/Continuation"


@dataclasses.dataclass(frozen=True)
class ManagedHarnessContext:
    """Temporary Active configuration used by the real Manual Organize proof."""

    root: Path
    configuration_repository: SQLiteConfigurationRepository
    configuration_service: ManagedConfigurationService
    bootstrap_document: dict[str, object]
    active: object
    runtime: object
    metadata_registry: MetadataProviderRegistry
    #: The exact JSON document path the resident Worker is given as
    #: ``--config``.  The Worker resolves the continuation's immutable pin
    #: through managed authority from this file, so it must point at the same
    #: managed store the browser's API serves.
    config_path: Path | None = None


def seed_web_accounts(repository) -> None:
    """Create the browser accounts for this isolated harness run.

    The browser uses the shipped account login and session cookie; the legacy
    harness Bearer identities remain only for direct fixture assertions so a
    background permission check sees the same account identity.
    """

    if repository.count_accounts() > 0:
        return
    now = datetime.now(UTC)
    for username, role in (
        ("viewer", ApiRole.OPERATOR),
        ("admin", ApiRole.ADMIN),
        ("readonly", ApiRole.VIEWER),
        ("limited", ApiRole.VIEWER),
        ("expired", ApiRole.VIEWER),
    ):
        account_id = (
            "harness-admin"
            if username == "admin"
            else "harness"
            if username == "viewer"
            else f"harness-account-{username}"
        )
        repository.create_account(
            Account(
                account_id,
                username,
                (role,),
                True,
                now,
                now,
                now,
            ),
            hash_password(E2E_ACCOUNT_PASSWORD),
        )


class _QueryScopedMetadataProvider(SyntheticMetadataProvider):
    """Keep unrelated browser fixtures outside each search's candidate budget."""

    def search_movie(self, query, policy=None, **kwargs):
        candidates = super().search_movie(query, policy, **kwargs)
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        return tuple(
            value
            for value in candidates
            if normalized
            in "".join(character.casefold() for character in value.title if character.isalnum())
        )


#: The dedicated Metadata-search correction probe titles.  Only searches for
#: these titles reach the year-conditional responses below; every other
#: fixture's candidates and data stay exactly as they were.
_YEAR_PROBE_TITLES = ("dialogyear", "yearrecovery")
#: Provider identities the probe answers per queried year: the operator-edited
#: year 2024 resolves to one identity, an explicitly cleared year to another,
#: and the parsed original year 2025 to no candidate at all.  Each probe title
#: owns its own identities so a saved selection re-identifies that exact title.
_YEAR_PROBE_IDENTITIES = {
    ("dialogyear", 2024): "731",
    ("dialogyear", None): "732",
    ("yearrecovery", 2024): "733",
    ("yearrecovery", None): "734",
}
_YEAR_PROBE_TITLES_BY_ID = {
    provider_id: title
    for title, year in _YEAR_PROBE_IDENTITIES
    for provider_id in (_YEAR_PROBE_IDENTITIES[(title, year)],)
}


class _YearSensitiveMetadataProvider(_QueryScopedMetadataProvider):
    """Serve year-conditional candidates for the dedicated correction probe only.

    Every probe search input is recorded so the browser journey can observe
    the exact ``(media type, title, year)`` the real recovery service
    forwarded.  Non-probe titles delegate to the unchanged query-scoped
    behavior, so no other fixture's candidates or data change.
    """

    def __init__(self, candidates, *, episodes: tuple[int, ...] = ()) -> None:
        super().__init__(candidates, episodes)
        self.search_calls: list[dict[str, object]] = []

    def _probe_search(self, media_type: str, query) -> tuple | None:
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        if normalized not in _YEAR_PROBE_TITLES:
            return None
        year = getattr(query, "year", None)
        self.search_calls.append({"mediaType": media_type, "title": str(title), "year": year})
        provider_id = _YEAR_PROBE_IDENTITIES.get((normalized, year))
        if provider_id is None:
            return ()
        return (
            MediaCandidate(
                "tmdb",
                provider_id,
                MediaType.MOVIE if media_type == "movie" else MediaType.TV,
                str(title),
                year=year,
                genres=("Animation",),
                countries=("JP",),
            ),
        )

    def search_movie(self, query, policy=None, **kwargs):
        probe = self._probe_search("movie", query)
        return probe if probe is not None else super().search_movie(query, policy, **kwargs)

    def search_tv(self, query, policy=None, **kwargs):
        probe = self._probe_search("tv", query)
        return probe if probe is not None else super().search_tv(query, policy, **kwargs)

    def get_movie(self, provider_id, policy=None, **kwargs):
        if provider_id not in _YEAR_PROBE_TITLES_BY_ID:
            return super().get_movie(provider_id, policy, **kwargs)
        self.calls += 1
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.MOVIE,
            _YEAR_PROBE_TITLES_BY_ID[provider_id],
            year=2024 if provider_id in {"731", "733"} else None,
            genres=("Animation",),
            countries=("JP",),
        )

    def get_tv(self, provider_id, policy=None, **kwargs):
        if provider_id not in _YEAR_PROBE_TITLES_BY_ID:
            return super().get_tv(provider_id, policy, **kwargs)
        self.calls += 1
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.TV,
            _YEAR_PROBE_TITLES_BY_ID[provider_id],
            year=2024 if provider_id in {"731", "733"} else None,
            genres=("Animation",),
            countries=("JP",),
        )


#: The dedicated Season-probe correction journey.  Two same-title TV works
#: differ only in first-air year and in Season 4 ownership: the 2024 identity
#: has no Season 4 at all, the 2019 identity owns E01-E08.  The probe source's
#: pinned two-request Metadata policy can therefore verify neither candidate
#: automatically, which is exactly the bounded same-name judgment the
#: PATCH-20261120-1 Task requires the real browser journey to exercise.
SEASON_PROBE_TITLE = "黑袍纠察队"
_SEASON_PROBE_WRONG_ID = "831"
_SEASON_PROBE_RIGHT_ID = "832"
_SEASON_PROBE_CANDIDATES = (
    MediaCandidate(
        "tmdb",
        _SEASON_PROBE_WRONG_ID,
        MediaType.TV,
        SEASON_PROBE_TITLE,
        year=2024,
        genres=("Action",),
        countries=("US",),
    ),
    MediaCandidate(
        "tmdb",
        _SEASON_PROBE_RIGHT_ID,
        MediaType.TV,
        SEASON_PROBE_TITLE,
        year=2019,
        genres=("Action",),
        countries=("US",),
    ),
)
_EPISODE_PROBE_CANDIDATES = {
    title: MediaCandidate("tmdb", provider_id, MediaType.TV, title, year=2020)
    for title, provider_id in (("剧名", "833"), ("误写剧名", "834"))
}
_BILINGUAL_FIRST = MediaCandidate(
    "tmdb", "835", MediaType.TV, "锦衣之下", year=2019, translated_titles=("Under the Power",)
)
_BILINGUAL_SECOND = MediaCandidate(
    "tmdb", "836", MediaType.TV, "绝代双骄", year=2020, translated_titles=("Handsome Siblings",)
)
_BILINGUAL_OLDER = MediaCandidate("tmdb", "837", MediaType.TV, "绝代双骄", year=1999)
YEARLESS_BILINGUAL_WORKS = {
    "远岸灯塔 Lanterns on the Far Shore": MediaCandidate(
        "tmdb",
        "838",
        MediaType.TV,
        "远岸灯塔",
        year=2019,
        original_title="Lanterns on the Far Shore",
    ),
    "山间来信，海上回声 Echoes Across the Water": MediaCandidate(
        "tmdb",
        "839",
        MediaType.TV,
        "山間來信，海上回聲",
        year=2020,
        alternative_titles=("Echoes Across the Water",),
    ),
}
_BILINGUAL_QUERIES = {
    "锦衣之下": (_BILINGUAL_OLDER, _BILINGUAL_FIRST, _BILINGUAL_SECOND),
    "锦衣之下 Under the Power": (_BILINGUAL_FIRST,),
    "[锦衣之下] Under the Power": (_BILINGUAL_FIRST,),
    "绝代双骄 Handsome Siblings": (),
    "绝代双骄": (_BILINGUAL_OLDER, _BILINGUAL_SECOND),
    "Handsome Siblings": (_BILINGUAL_SECOND,),
    **{query: (work,) for query, work in YEARLESS_BILINGUAL_WORKS.items()},
}
_BILINGUAL_WORKS = (
    _BILINGUAL_FIRST,
    _BILINGUAL_SECOND,
    _BILINGUAL_OLDER,
    *YEARLESS_BILINGUAL_WORKS.values(),
)
_BILINGUAL_IDS = {work.provider_id for work in _BILINGUAL_WORKS}


_NUMERIC_EPISODE_WORK = MediaCandidate("tmdb", "112217", MediaType.TV, "棋魂", year=2020)
_TAGGED_EPISODE_WORK = MediaCandidate("tmdb", "286160", MediaType.TV, "美顺与长生", year=2025)
_DIRECTORY_WORKS = (
    MediaCandidate("tmdb", "851", MediaType.TV, "红色", year=2014),
    MediaCandidate("tmdb", "852", MediaType.TV, "归途", year=2017),
    MediaCandidate("tmdb", "852", MediaType.MOVIE, "归途", year=2017),
    MediaCandidate("tmdb", "853", MediaType.MOVIE, "1917", year=2019),
    MediaCandidate("tmdb", "854", MediaType.MOVIE, "2001 太空漫游", year=1968),
    MediaCandidate("tmdb", "855", MediaType.TV, "雾港", year=2022),
    MediaCandidate("tmdb", "856", MediaType.TV, "灯塔笔记", year=2023),
    MediaCandidate("tmdb", "857", MediaType.TV, "迟到的信", year=2024),
    MediaCandidate("tmdb", "858", MediaType.TV, "父母爱情", year=2014),
    MediaCandidate("tmdb", "66616", MediaType.TV, "匆匆那年", year=2014),
)
DIRECTORY_WORK_FILES = {
    **{
        f"EpisodeProbe/TitleTail/父母爱情.H265.1080P.未删减版.{episode:02}.mkv": "父母爱情"
        for episode in (1, 44, 45)
    },
    **{
        f"EpisodeProbe/匆匆那年 (2014)/115___{episode:02}.mp4": "匆匆那年"
        for episode in (1, 16, 17)
    },
    "DirectoryWorks/剧集/02红色2014.[4Kx264]【242.62GB】豆瓣9.2[hongse]/22.mp4": "红色",
    "DirectoryWorks/剧集/02红色2014.[4Kx264]【242.62GB】豆瓣9.2[hongse]/35高码.mp4": "红色",
    "DirectoryWorks/剧集/归途 (2017)/22.mp4": "归途",
    "DirectoryWorks/归途 (2017)/Extras/35高码.mp4": "归途",
    "DirectoryWorks/1917 (2019)/独立作品.2019.mp4": "1917",
    "DirectoryWorks/无关作品 (2024)/1917 (2019).mp4": "1917",
    "DirectoryWorks/无关作品 (2024)/2001 太空漫游 (1968).mp4": "2001",
}


SEASON_CANDIDATE_FILES = {
    "SeasonCandidates/雾港 (2022)/Season 02/22.mp4": "雾港",
    "SeasonCandidates/雾港 (2022) 第二季/35.mp4": "雾港",
    "SeasonCandidates/雾港 (2022) 第二季/35高码.mp4": "雾港",
    "SeasonCandidates/雾港 (2022)/22.mp4": "雾港",
    "SeasonCandidates/雾港 (2022) 第二季/雾港.2022.S01E22.mp4": "雾港",
    "SeasonCandidates/雾港 (2022)/Season 02/99.mp4": "雾港",
    "SeasonCandidates/灯塔笔记 (2023)/22.mp4": "灯塔笔记",
    "SeasonCandidates/迟到的信 (2024) 第二季/22.mp4": "迟到的信",
    "SeasonCandidateConflict/雾港 (2022) 第二季/35高码.mp4": "雾港",
    "SeasonCandidateConflict/雾港 (2022) 第一季/22.mp4": "雾港",
    "SeasonCandidateConflict/雾港 (2022) 第一季/22高码.mp4": "雾港",
}
_CANDIDATE_SEASONS = {
    "855": {1: (22,), 2: (22, 35)},
    "856": {0: (22,), 4: (22,)},
    "857": {2: (22,)},
    "858": {1: (1, 45)},
    "66616": {1: tuple(range(1, 17))},
}


class _SeasonProbeMetadataProvider(_YearSensitiveMetadataProvider):
    """Serve the Season-probe TV identities without touching any other fixture.

    A probe-titled TV search returns exactly the two same-title candidates and
    records the exact ``(media type, title, year)`` it received, so the browser
    journey can observe that an automatic S02+ analysis and a cleared-year
    correction both reach the Provider unbounded by the filename year.  Season
    reads stay year-conditional: the 2024 identity has no Season 4 while the
    2019 identity owns E01-E08.  Every other identity delegates to the
    unchanged year-sensitive behavior.
    """

    def __init__(self, candidates, *, episodes: tuple[int, ...] = ()) -> None:
        super().__init__(
            (
                *candidates,
                *_SEASON_PROBE_CANDIDATES,
                *_EPISODE_PROBE_CANDIDATES.values(),
                _NUMERIC_EPISODE_WORK,
                _TAGGED_EPISODE_WORK,
                *_DIRECTORY_WORKS,
                MediaCandidate("tmdb", "842", MediaType.MOVIE, "数字电影", year=2020),
            ),
            episodes=episodes,
        )
        self._bilingual = SyntheticMetadataProvider(_BILINGUAL_WORKS, (1,))

    @staticmethod
    def _probe_title(query) -> str | None:
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        return str(title) if normalized == SEASON_PROBE_TITLE else None

    def _episode_probe_search(self, media_type, query):
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        candidate = _EPISODE_PROBE_CANDIDATES.get(title)
        if candidate is None:
            return None
        self.search_calls.append(
            {"mediaType": media_type, "title": title, "year": getattr(query, "year", None)}
        )
        return (candidate,) if media_type == "tv" else ()

    def _bilingual_probe_search(self, media_type, query):
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        if title not in _BILINGUAL_QUERIES:
            return None
        self.search_calls.append(
            {"mediaType": media_type, "title": title, "year": getattr(query, "year", None)}
        )
        return _BILINGUAL_QUERIES[title] if media_type == "tv" else ()

    def _directory_work_search(self, media_type, query):
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        if title not in {candidate.title for candidate in _DIRECTORY_WORKS} | {"独立作品"}:
            return None
        year = getattr(query, "year", None)
        self.search_calls.append({"mediaType": media_type, "title": title, "year": year})
        if title == "独立作品" and media_type == "movie":
            return (_DIRECTORY_WORKS[3],)
        return tuple(
            candidate
            for candidate in _DIRECTORY_WORKS
            if candidate.title == title
            and candidate.media_type.value == media_type
            and (year is None or candidate.year == year)
        )

    def search_movie(self, query, policy=None, **kwargs):
        probe = self._directory_work_search("movie", query)
        if probe is not None:
            return probe
        probe = self._bilingual_probe_search("movie", query)
        if probe is not None:
            return probe
        probe = self._episode_probe_search("movie", query)
        return probe if probe is not None else super().search_movie(query, policy, **kwargs)

    def search_tv(self, query, policy=None, **kwargs):
        probe = self._directory_work_search("tv", query)
        if probe is not None:
            return probe
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        if title in ("Source", ""):
            self.search_calls.append(
                {"mediaType": "tv", "title": title, "year": getattr(query, "year", None)}
            )
        if title == "棋魂":
            return (_NUMERIC_EPISODE_WORK,)
        probe = self._bilingual_probe_search("tv", query)
        if probe is not None:
            return probe
        probe = self._episode_probe_search("tv", query)
        if probe is not None:
            return probe
        title = self._probe_title(query)
        if title is None:
            return super().search_tv(query, policy, **kwargs)
        self.search_calls.append(
            {"mediaType": "tv", "title": title, "year": getattr(query, "year", None)}
        )
        return _SEASON_PROBE_CANDIDATES

    def get_tv(self, provider_id, policy=None, **kwargs):
        if provider_id in _BILINGUAL_IDS:
            return self._bilingual.get_tv(provider_id, policy, **kwargs)
        identity = super().get_tv(provider_id, policy, **kwargs)
        if provider_id in _CANDIDATE_SEASONS:
            return dataclasses.replace(
                identity, season_numbers=tuple(_CANDIDATE_SEASONS[provider_id])
            )
        if provider_id == _TAGGED_EPISODE_WORK.provider_id:
            self.search_calls.append({"providerId": provider_id})
            return dataclasses.replace(identity, season_numbers=(1, 2))
        return identity

    def get_season(self, provider_id, season, policy=None, **kwargs):
        if provider_id in _CANDIDATE_SEASONS:
            self.search_calls.append({"providerId": provider_id, "season": season})
            if provider_id == "857":
                raise MetadataError(MetadataErrorCode.TIMEOUT, "fixture season request timed out")
            return MediaIdentity(
                "tmdb",
                provider_id,
                MediaType.TV,
                f"Season {season}",
                season=season,
                episode_metadata=tuple(
                    EpisodeIdentity(number, f"Episode {number}")
                    for number in _CANDIDATE_SEASONS[provider_id][season]
                ),
            )
        if provider_id in {"112217", _TAGGED_EPISODE_WORK.provider_id}:
            self.search_calls.append({"providerId": provider_id, "season": season})
            if season not in {1, 2}:
                raise MetadataError(MetadataErrorCode.NOT_FOUND, "season not found")
            if provider_id == _TAGGED_EPISODE_WORK.provider_id:
                episodes = (1, 5, 9) if season == 1 else (9, 12)
            else:
                episodes = range(1, 37) if season == 1 else (3, 4)
            return MediaIdentity(
                "tmdb",
                provider_id,
                MediaType.TV,
                f"Season {season}",
                season=season,
                episode_metadata=tuple(
                    EpisodeIdentity(number, f"Episode {number}") for number in episodes
                ),
            )
        if provider_id in _BILINGUAL_IDS:
            self.search_calls.append({"providerId": provider_id, "season": season})
            return self._bilingual.get_season(provider_id, season, policy, **kwargs)
        if provider_id in ("833", "834"):
            self.search_calls.append({"providerId": provider_id, "season": season})
            if season != 1:
                raise MetadataError(MetadataErrorCode.NOT_FOUND, "season not found")
            episodes = (55, 56) if provider_id == "833" else (55,)
            return MediaIdentity(
                "tmdb",
                provider_id,
                MediaType.TV,
                "Season 1",
                season=season,
                episode_metadata=tuple(
                    EpisodeIdentity(number, f"Episode {number}") for number in episodes
                ),
            )
        if provider_id not in (_SEASON_PROBE_WRONG_ID, _SEASON_PROBE_RIGHT_ID):
            return super().get_season(provider_id, season, policy, **kwargs)
        self.calls += 1
        if provider_id == _SEASON_PROBE_WRONG_ID:
            raise MetadataError(MetadataErrorCode.NOT_FOUND, "season not found")
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.TV,
            SEASON_PROBE_TITLE,
            season=season,
            episode_metadata=tuple(
                EpisodeIdentity(number, f"Episode {number}") for number in range(1, 9)
            ),
        )


#: One source whose metadata search is answered by the local test Provider with
#: a connection failure.  The backend then publishes its real metadata-stage
#: technical failure and no candidate decision.
_PROVIDER_FAILURE_TITLE = "providerfail"


class _ProviderFailureMetadataProvider(_SeasonProbeMetadataProvider):
    """Inject one metadata connection failure without touching other fixtures.

    The failed source parses to ``ProviderFail``; every other search continues
    through the unchanged probe/scoped behavior.  The error travels the real
    metadata identification path, so the durable plan records a provider error
    instead of an invented candidate problem.
    """

    def search_movie(self, query, policy=None, **kwargs):
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        if normalized == _PROVIDER_FAILURE_TITLE:
            self.calls += 1
            raise MetadataError(
                MetadataErrorCode.CONNECTION_FAILED,
                "connection refused by the local test provider",
            )
        return super().search_movie(query, policy, **kwargs)


def add_recognition_match(document: dict, recognition_id: str, match: dict) -> None:
    configuration = next(
        item for item in document["recognitionConfigurations"] if item["id"] == recognition_id
    )
    configuration["matches"].append(match)


def build_managed_state(
    database: Path,
    root: Path,
    *,
    include_cross_storage_destinations: bool = False,
    document_mutator: Callable[[dict[str, object]], None] | None = None,
) -> tuple[
    SQLiteTaskRepository,
    ManagedHarnessContext,
]:
    """Create the real checked Active/Storage path in temp roots."""

    root.mkdir(parents=True, exist_ok=True)
    source_root = root / "source"
    destination_root = root / "destination"
    incoming_root = root / "incoming-source"
    (destination_root / "Movies").mkdir(parents=True, exist_ok=True)
    # PATCH-20261130-1 directory-picker fixtures: one ordinary empty directory
    # and one whose name carries legal boundary whitespace. Both sit under one
    # extra root entry so unrelated root listings keep their existing shape.
    rules_picker_root = destination_root / "Movies" / "Rules Picker"
    (rules_picker_root / "空目录确认").mkdir(parents=True, exist_ok=True)
    (rules_picker_root / "边界空格目录 ").mkdir(parents=True, exist_ok=True)
    source_root.mkdir(parents=True, exist_ok=True)
    (incoming_root / "Incoming").mkdir(parents=True, exist_ok=True)
    work_source = incoming_root / "Source"
    work_source.mkdir()
    for name in ("[锦衣之下] Under the Power.2019.S01E01.mkv", "S01E02.mkv"):
        (work_source / name).write_bytes(b"work title fixture")
    source_file = source_root / "One.2001.mkv"
    source_file.write_bytes(b"synthetic browser media")
    (source_root / "Two.2002.mkv").write_bytes(b"second synthetic browser media")
    (source_root / "Three.2003.mkv").write_bytes(b"new-task synthetic browser media")
    (source_root / "Four.2004.mkv").write_bytes(b"default-origin synthetic browser media")
    # Dedicated sibling sources for the RO-2 independence proof, so a real
    # MOVE of one can never consume the other journey's fixtures.
    (source_root / "Ninth.2009.mkv").write_bytes(b"sibling independence synthetic media")
    (source_root / "Tenth.2010.mkv").write_bytes(b"sibling independence synthetic media")
    # Dedicated pair for the opened-summary/subset-admission reconciliation
    # proof, so no other journey's files or expected population changes.
    (source_root / "Fifteenth.2015.mkv").write_bytes(b"subset reconciliation synthetic media")
    (source_root / "Sixteenth.2016.mkv").write_bytes(b"subset reconciliation synthetic media")
    # The RO-2 new-source ambiguity proof's own source.  It has no prior
    # Result/choice/review and exactly two tied provider candidates, so the
    # preparation must withhold automatic selection and ground both candidates
    # for a same-page choice.
    (source_root / "Eleventh.2011.mkv").write_bytes(b"ambiguous identity synthetic media")
    # Slice53 browser fixture: ten brand-new sources whose two tied provider
    # candidates force one explicit metadata decision per file, plus one
    # unambiguous source for the unknown-admission reconciliation journey.
    # They live in their own directory so no other journey's root listing
    # changes.
    dialog_root = source_root / "Dialog"
    dialog_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 11):
        dialog_file = dialog_root / f"Dialog{index:02d}.2011.mkv"
        dialog_file.write_bytes(b"slice53 dialog synthetic media")
        old_time = time.time() - 86400
        os.utime(dialog_file, (old_time, old_time))
    (dialog_root / "DialogUnknown.2021.mkv").write_bytes(
        b"slice53 unknown admission synthetic media"
    )
    # Slice53 conflict regression: an isolated source whose first explicit COPY
    # leaves a target, so the next ordinary MOVE produces a real destination
    # conflict without borrowing another journey's file.
    (dialog_root / "DialogConflict.2022.mkv").write_bytes(b"slice53 conflict synthetic media")
    (dialog_root / "DialogSibling.2023.mkv").write_bytes(
        b"slice53 conflict sibling synthetic media"
    )
    # The metadata-correction journey starts with an unmatched source and
    # uses a separate candidate to isolate its final target.
    (dialog_root / "DialogNoMatch.2024.mkv").write_bytes(
        b"slice53 metadata correction synthetic media"
    )
    for name in ("DialogCancelQueuedFirst.2054.mkv", "DialogCancelQueuedSecond.2055.mkv"):
        source_file = dialog_root / name
        source_file.write_bytes(b"queued preparation cancellation synthetic media")
        old_time = time.time() - 86400
        os.utime(source_file, (old_time, old_time))
    # Slice53 preparation-handoff regression: its own unambiguous source, so
    # the real Worker can publish the frozen walk before the linked plan while
    # the browser observes both durable stages.
    (dialog_root / "DialogFreeze.2020.mkv").write_bytes(
        b"slice53 preparation handoff synthetic media"
    )
    # PATCH-20261111-1 browser fixture: a dedicated directory whose only source
    # parses to the probe title/year.  Its Provider responses are year-
    # conditional (see _YearSensitiveMetadataProvider), so the correction card's
    # search inputs are observable in the browser-visible candidate set.  No
    # other journey's candidates or data change.
    probe_root = source_root / "YearProbe"
    probe_root.mkdir(parents=True, exist_ok=True)
    probe_file = probe_root / "DialogYear.2025.mkv"
    probe_file.write_bytes(b"metadata search year probe synthetic media")
    os.utime(probe_file, (time.time() - 86400, time.time() - 86400))
    # PATCH-20261120-1 browser fixture: a dedicated SeasonProbe source whose
    # filename carries a year that differs from the work that really owns its
    # season.  Its Provider responses are season-conditional (see
    # _SeasonProbeMetadataProvider), so the Files journey reaches the real
    # same-title candidate choice, a deliberate wrong-candidate Season mismatch
    # and the Task Center's prefilled correction form.  No other journey's
    # candidates or data change.
    season_root = source_root / "SeasonProbe"
    season_root.mkdir(parents=True, exist_ok=True)
    season_file = season_root / f"{SEASON_PROBE_TITLE}.2024.S04E01.mkv"
    season_file.write_bytes(b"season probe synthetic media")
    os.utime(season_file, (time.time() - 86400, time.time() - 86400))
    episode_root = source_root / "EpisodeProbe"
    episode_root.mkdir(parents=True, exist_ok=True)
    for filename in ("剧名 EP55.mkv", "误写剧名 EP56.mkv"):
        episode_file = episode_root / filename
        episode_file.write_bytes(b"episode-only synthetic media")
        os.utime(episode_file, (time.time() - 86400, time.time() - 86400))
    tv_root = source_root / "电视剧"
    tv_root.mkdir(parents=True, exist_ok=True)
    for filename in (
        "锦衣之下.S01E01.mkv",
        "锦衣之下 Under the Power.2019.S01E01.mkv",
        "绝代双骄 Handsome Siblings.2020.S01E01.mkv",
        *(f"{query}.S01E01.mkv" for query in YEARLESS_BILINGUAL_WORKS),
    ):
        tv_file = tv_root / filename
        tv_file.write_bytes(b"TV title synthetic media")
        os.utime(tv_file, (time.time() - 86400, time.time() - 86400))
    numeric_root = source_root / "NumericEpisodes"
    numeric_root.mkdir()
    for name in (
        "棋魂.2020.EP01.mp4",
        "2.mp4",
        "他剧.EP02.mp4",
        "他剧.EP36.mp4",
        "他剧.EP37.mp4",
        "他剧.S02E03.mp4",
        "8.mp4",
        "99.mkv",
    ):
        source_file = numeric_root / name
        source_file.write_bytes(b"numeric episode fixture")
        old_time = time.time() - 86400
        os.utime(source_file, (old_time, old_time))
    (numeric_root / "8.nfo").write_text(
        "<episodedetails><season>2</season><episode>4</episode></episodedetails>",
        encoding="utf-8",
    )
    tagged_root = numeric_root / "美顺与长生 [tmdbid-286160] [cinedock-任务ID]"
    (tagged_root / "第一季").mkdir(parents=True)
    for name in ("05.mp4", "09.mp4", "12.mp4", "77.mp4", "第一季/09.mp4"):
        source_file = tagged_root / name
        source_file.write_bytes(b"tagged episode fixture")
        old_time = time.time() - 86400
        os.utime(source_file, (old_time, old_time))
    total_root = numeric_root / "美顺与长生 (2025) [tmdbid-286160]"
    total_root.mkdir()
    for name in ("美顺与长生 1080P 1_3 - 国语中字.mp4", "美顺与长生 1080P 1_4.mp4"):
        source_file = total_root / name
        source_file.write_bytes(b"tagged episode total fixture")
        os.utime(source_file, (old_time, old_time))
    for relative_path in (*DIRECTORY_WORK_FILES, *SEASON_CANDIDATE_FILES):
        fixture_file = source_root / relative_path
        fixture_file.parent.mkdir(parents=True, exist_ok=True)
        fixture_file.write_bytes(b"directory work synthetic media")
        os.utime(fixture_file, (old_time, old_time))
    (dialog_root / "DialogPrepAction.2026.mkv").write_bytes(
        b"slice53 preparation analysis action synthetic media"
    )
    # Task59.4 cancellation regression: its own unambiguous source so the
    # first linked-summary read can be held while another tab cancels the same
    # Task without borrowing a preparation another journey left open.
    (dialog_root / "DialogPrepCancel.2048.mkv").write_bytes(
        b"slice59 preparation cancellation synthetic media"
    )
    # Task59.4 summary-response-first regression: its own source so the summary
    # can reach the browser before the already-durable cancellation read.
    (dialog_root / "DialogPrepCancelFirst.2050.mkv").write_bytes(
        b"slice59 summary-first cancellation synthetic media"
    )
    # Slice53 browser state regression: its own source with two tied provider
    # candidates, so an unsaved per-file choice is a real draft while the
    # browser proves the admitted preparation address across a cancelled Back
    # and a reload + reconnect.  It never executes, so no target is created.
    (dialog_root / "DialogBack.2025.mkv").write_bytes(b"slice53 cancelled back synthetic media")
    # Slice53 A53-01 original-request reconciliation regression: its own pair
    # of sources — the one the operator confirms (and the real Worker moves),
    # and the sibling the operator corrects afterwards.  Each has exactly one
    # unambiguous Provider identity, and neither borrows a file another journey
    # may have already moved.
    (dialog_root / "DialogReconcile.2027.mkv").write_bytes(
        b"slice53 original submission reconciliation synthetic media"
    )
    (dialog_root / "DialogUnselected.2028.mkv").write_bytes(
        b"slice53 untouched sibling synthetic media"
    )
    # Slice56.1 B56-01 reopened-submission regression: its own unambiguous
    # source, accepted by a lost Execute response and then reopened in the
    # Task Center after the real Worker completed it.
    (dialog_root / "DialogReopen.2029.mkv").write_bytes(
        b"slice56 reopened original submission synthetic media"
    )
    # Slice56.1 B56-01 second-confirmation regression: two unambiguous sources
    # let the operator confirm one ready subset, then re-analyze and confirm
    # the remaining sibling on the same Task.  The later lost response is
    # reconciled from that Task's second durable acceptance record.
    (dialog_root / "DialogSubsetFirst.2030.mkv").write_bytes(
        b"slice56 second confirmation first synthetic media"
    )
    (dialog_root / "DialogSubsetSecond.2031.mkv").write_bytes(
        b"slice56 second confirmation second synthetic media"
    )
    # PATCH-20261122-1 B-01 regression: reselect one file whose first
    # preparation is still awaiting confirmation beside one new sibling.  The
    # owned file stays an independently refused selected item, and the new
    # sibling is the only admitted/planned source.
    (dialog_root / "DialogPendingOwned.2033.mkv").write_bytes(
        b"patch pending owned source synthetic media"
    )
    (dialog_root / "DialogPendingSibling.2034.mkv").write_bytes(
        b"patch pending sibling source synthetic media"
    )
    # PATCH-20261122-3 recovery fixture: its own unambiguous source so the
    # browser can reach the frozen human-waiting preparation and prove the
    # advertised same-Task analysis action still runs.
    (dialog_root / "DialogRecovery.2036.mkv").write_bytes(
        b"patch preparation recovery synthetic media"
    )
    # PATCH-20261122-3 summary-read failure fixture: its own unambiguous source
    # so the same preparation can survive one failed linked-summary read and
    # retry that exact summary without a new admission.
    (dialog_root / "DialogReadRetry.2037.mkv").write_bytes(
        b"patch preparation summary retry synthetic media"
    )
    # Task59.1 regression: its own unambiguous source so the Files journey's
    # lost direct analysis can run beside the destination-conflict journey
    # without borrowing (or being refused by) that journey's fixtures.
    (dialog_root / "DialogSearch.2039.mkv").write_bytes(
        b"slice59 live metadata correction synthetic media"
    )
    (dialog_root / "DialogSkip.2041.mkv").write_bytes(b"slice59 live conflict skip synthetic media")
    (dialog_root / "DialogMixed.2042.mkv").write_bytes(b"slice59 mixed decisions synthetic media")
    (dialog_root / "DialogRecognize.2043.mkv").write_bytes(
        b"slice59 recognition decision synthetic media"
    )
    next_problem = dialog_root / "DialogNextBlocker.2053.mkv"
    next_problem.write_bytes(b"slice59 recognition then classification synthetic media")
    (dialog_root / "DialogCandidate.2044.mkv").write_bytes(
        b"slice59 metadata candidate synthetic media"
    )
    (dialog_root / "DialogSkipSibling.2045.mkv").write_bytes(
        b"slice59 skip sibling synthetic media"
    )
    (dialog_root / "DialogLostResponse.2046.mkv").write_bytes(
        b"slice59 lost skip response synthetic media"
    )
    (dialog_root / "DialogLostSibling.2047.mkv").write_bytes(
        b"slice59 lost skip sibling synthetic media"
    )
    (dialog_root / "DialogClassify.2040.mkv").write_bytes(
        b"slice59 live classification decision synthetic media"
    )
    (dialog_root / "DialogDirectLoss.2038.mkv").write_bytes(
        b"slice59 lost direct analysis synthetic media"
    )
    conflict_time = time.time() - 86400
    os.utime(dialog_root / "DialogConflict.2022.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSibling.2023.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogNoMatch.2024.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogFreeze.2020.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPrepAction.2026.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPrepCancel.2048.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPrepCancelFirst.2050.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogBack.2025.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogReconcile.2027.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogUnselected.2028.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogReopen.2029.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSubsetFirst.2030.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSubsetSecond.2031.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPendingOwned.2033.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPendingSibling.2034.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogRecovery.2036.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogReadRetry.2037.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogDirectLoss.2038.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSearch.2039.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSkip.2041.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogMixed.2042.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogRecognize.2043.mkv", (conflict_time, conflict_time))
    os.utime(next_problem, (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogCandidate.2044.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSkipSibling.2045.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogLostResponse.2046.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogLostSibling.2047.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogClassify.2040.mkv", (conflict_time, conflict_time))
    # A paged parent that fills one manual batch, with lots of untouched scope.
    primary_limit_root = source_root / "PrimaryLimit"
    series = primary_limit_root / "Series"
    series.mkdir(parents=True)
    old_time = time.time() - 86400
    for index in range(97):
        bulk = series / f"Bulk{index:03d}.2011.mkv"
        bulk.write_bytes(b"primary batch fixture")
        os.utime(bulk, (old_time, old_time))
    for name in (
        "Series/AOwned.2033.mkv",
        "Series/AReady.2034.mkv",
        "Series/DialogLimit.2032.mkv",
        "Series/DialogLimit.2032.zh.srt",
        "Explicit.unknown",
        "Under/UnderLimit.2011.mkv",
        "Broken/Unreadable.2011.mkv",
    ):
        path = primary_limit_root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"primary batch fixture")
        os.utime(path, (old_time, old_time))
    fresh = series / "Fresh.2034.mkv"
    fresh.write_bytes(b"unstable primary batch fixture")
    future_time = time.time() + 86400
    os.utime(fresh, (future_time, future_time))
    for index in range(207):
        season = series / "ZZDeferred" / f"Season{index:03d}"
        season.mkdir(parents=True)
        (season / "Deferred.2011.mkv").write_bytes(b"unvisited media")
    # PATCH-20261122-1 browser fixture: one directory with exactly 100 primary
    # files.  Ninety resolve to one unambiguous identity; ten deliberately have
    # no candidate, so one real batch summary carries both a large selected
    # subset and independently explained unselected items.  Two ready names are
    # long/deep on purpose to prove wrapping at 390px without horizontal scroll.
    readability_one_root = source_root / "ReadabilityOne"
    readability_one_root.mkdir(parents=True, exist_ok=True)
    readability_one = readability_one_root / "ReadableOne.2011.mkv"
    readability_one.write_bytes(b"single readability synthetic media")
    os.utime(readability_one, (conflict_time, conflict_time))
    # Task59.1: a separate single-source readiness fixture for the overview and
    # focus journey, so its unconfirmed preparation never owns the file used by
    # the source/target readability assertion.
    readability_dialog_root = source_root / "ReadabilityDialog"
    readability_dialog_root.mkdir(parents=True, exist_ok=True)
    readability_dialog = readability_dialog_root / "ReadableDialog.2011.mkv"
    readability_dialog.write_bytes(b"overview dialog readability synthetic media")
    os.utime(readability_dialog, (conflict_time, conflict_time))
    # Task59.1: one source whose metadata search is refused by the local test
    # Provider and one ready sibling, so the Files overview can prove a real
    # metadata-stage technical failure without inventing a candidate decision.
    provider_failure_root = source_root / "ProviderFailure"
    provider_failure_root.mkdir(parents=True, exist_ok=True)
    (provider_failure_root / "ProviderFail.2011.mkv").write_bytes(
        b"metadata provider failure synthetic media"
    )
    (provider_failure_root / "ProviderReady.2011.mkv").write_bytes(
        b"metadata provider ready sibling synthetic media"
    )
    # One independent failure-only source for the ended read-only summary
    # journey; it shares the ProviderFailure directory but no source ownership
    # with the mixed batch above.
    (provider_failure_root / "ProviderFail.2035.mkv").write_bytes(
        b"metadata provider failure ended summary synthetic media"
    )
    for provider_file in (
        provider_failure_root / "ProviderFail.2011.mkv",
        provider_failure_root / "ProviderReady.2011.mkv",
        provider_failure_root / "ProviderFail.2035.mkv",
    ):
        os.utime(provider_file, (conflict_time, conflict_time))
    readability_ten_root = source_root / "ReadabilityTen"
    readability_ten_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 11):
        readable_ten = readability_ten_root / f"ReadableTen{index:02d}.2011.mkv"
        readable_ten.write_bytes(b"ten readability synthetic media")
        os.utime(readable_ten, (conflict_time, conflict_time))
    readability_root = source_root / "Readability"
    readability_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 89):
        readable = readability_root / f"Readable{index:03d}.2011.mkv"
        readable.write_bytes(b"manual organize readability synthetic media")
        os.utime(readable, (conflict_time, conflict_time))
    detail_paging_root = source_root / "ReadabilityDetailPaging"
    detail_paging_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 22):
        detail_source = detail_paging_root / f"Readable{index:03d}.2011.mkv"
        detail_source.write_bytes(b"task detail continuation synthetic media")
        os.utime(detail_source, (conflict_time, conflict_time))
    deep_readability_root = readability_root / "这是一个非常深的目录名称 用于验证长路径换行与可读性"
    deep_readability_root.mkdir(parents=True, exist_ok=True)
    for long_name in (
        "这是一个非常长的中文电影文件名 用于验证窄屏排版是否正确显示完整标题.2011.mkv",
        "An Extremely Long English Movie Filename For Readability Verification.2011.mkv",
    ):
        long_file = deep_readability_root / long_name
        long_file.write_bytes(b"long readability synthetic media")
        os.utime(long_file, (conflict_time, conflict_time))
    unmatched_root = readability_root / "Unmatched"
    unmatched_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 11):
        unmatched = unmatched_root / f"Unmatched{index:03d}.2011.mkv"
        unmatched.write_bytes(b"unmatched readability synthetic media")
        os.utime(unmatched, (conflict_time, conflict_time))
    # The managed definition's own reviewed scope.  It stays empty: the
    # Scheduler only *admits* the occurrence, so the fixture needs a real
    # ResourceLibrary-relative directory and no media of its own.  Adding a file
    # here would silently enter the manifest of any definition scoped at the
    # library root.
    (source_root / SCHEDULED_SCOPE).mkdir(parents=True, exist_ok=True)

    document = json.loads(
        (REPO_ROOT / "config" / "strategy.example.json").read_text(encoding="utf-8")
    )
    # The resident Worker opens the runtime Task database from the resolved
    # configuration's own ``databasePath``, so the managed bootstrap store and
    # the runtime rows must be the same SQLite file — exactly the production
    # shape.  Keeping them apart would make the Worker read a different database
    # than the browser and silently invalidate every Worker-driven journey.
    document["persistence"]["databasePath"] = str(database)
    document["storages"][0]["rootPath"] = str(source_root)
    document["storages"][1]["rootPath"] = str(destination_root)
    document["storages"].append(
        {
            "id": "incoming-storage",
            "name": "Incoming storage",
            "type": "local",
            "rootPath": str(incoming_root),
            "enabled": True,
        }
    )
    document["resourceLibraries"][0]["storagePath"] = ""
    document["resourceLibraries"][0]["displayRootPath"] = str(source_root)
    document["resourceLibraries"].append(
        {
            "id": "work-title-probe",
            "name": "剧集标题测试",
            "storageId": "incoming-storage",
            "storagePath": "Source",
            "enabled": True,
            "extensions": ["mkv"],
            "stability": {
                "minimumAgeSeconds": 0,
                "modifiedThresholdSeconds": 0,
                "stableSizeDurationSeconds": 0,
            },
        }
    )
    add_recognition_match(
        document,
        "B",
        {
            "id": "work-title-probe-library",
            "priority": 151,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "field": "resource_library_id",
                "operator": "equals",
                "value": "work-title-probe",
            },
        },
    )
    document["mediaLibraries"][0]["rootPath"] = "Movies"
    if include_cross_storage_destinations:
        document["resourceLibraries"].append(
            {
                "id": "destination",
                "name": "Destination",
                "storageId": "media-target",
                "storagePath": "",
                "enabled": True,
                "extensions": ["mkv", "txt"],
            }
        )
        document["mediaLibraries"].append(
            {
                "id": "archive",
                "name": "Archive",
                "storageId": "source-storage",
                "rootPath": "Archive",
            }
        )
        (source_root / "Archive").mkdir(parents=True, exist_ok=True)

    document["resourceLibraries"].append(
        {
            "id": "retirement",
            "name": "Retirement stability",
            "storageId": "source-storage",
            "storagePath": "Retirement",
            "enabled": True,
            "extensions": ["mkv"],
            "stability": {
                "minimumAgeSeconds": 0,
                "modifiedThresholdSeconds": 0,
                "stableSizeDurationSeconds": 3,
            },
        }
    )
    # Task49.1 browser fixture: a real whole-library source whose storagePath is
    # non-empty.  The run-once producer must persist ``Incoming`` (not
    # ``Incoming/``) and the Worker must execute the actual file.
    document["resourceLibraries"].append(
        {
            "id": "incoming",
            "name": "Incoming library",
            "storageId": "incoming-storage",
            "storagePath": "Incoming",
            "enabled": True,
            "extensions": ["mkv"],
            "stability": {
                "minimumAgeSeconds": 0,
                "modifiedThresholdSeconds": 0,
                "stableSizeDurationSeconds": 0,
            },
        }
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "incoming-library",
            "priority": 151,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "incoming"},
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    # PATCH-20261111-1: the dedicated YearProbe source resolves through its own
    # pinned rule, so the Files dialog journey reaches the real Metadata
    # correction card without touching any other fixture's recognition.
    add_recognition_match(
        document,
        "A",
        {
            "id": "year-probe-video",
            "priority": 122,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/YearProbe/"},
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    # Exercise real metadata review and recovery on both problem-file pages.
    add_recognition_match(
        document,
        "C",
        {
            "id": "paged-metadata-video",
            "priority": 122,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {
                        "field": "path",
                        "operator": "contains",
                        "value": "/TaskCenter/PagedMetadata/",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    # PATCH-20261120-1: the dedicated SeasonProbe source resolves through its
    # own RecognitionType and a two-request TV Metadata policy, so the first
    # automatic analysis can verify neither same-title candidate within the
    # request budget and the real browser journey reaches the bounded candidate
    # choice, the deliberate wrong-candidate Season mismatch and the prefilled
    # correction form without touching any other fixture's rules.
    document["metadataPolicies"].append(
        {
            "id": "S",
            "name": "Season probe TV",
            "providerId": "tmdb",
            "mediaQueryType": "tv",
            "language": "zh-CN",
            "region": "CN",
            "maxProviderRequests": 2,
            "maxCandidateEnrichments": 2,
        }
    )
    document["recognitionConfigurations"].append(
        {
            "id": "season-probe",
            "name": "Season probe",
            "metadataPolicy": "S",
            "namingPolicy": "B",
            "classificationPolicy": "B",
            "organizePolicy": "A",
            "mediaLibraryId": "tv",
            "matches": [],
        }
    )
    add_recognition_match(
        document,
        "season-probe",
        {
            "id": "season-probe-video",
            "priority": 122,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/SeasonProbe/"},
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    document["metadataPolicies"].append(
        {
            "id": "episode-probe",
            "providerId": "tmdb",
            "mediaQueryType": "auto",
            "automaticThreshold": 80,
        }
    )
    for recognition_id, extension in (("B", "mp4"), ("C", "mkv")):
        add_recognition_match(
            document,
            recognition_id,
            {
                "id": f"numeric-episode-probe-{extension}",
                "priority": 122,
                "score": 100,
                "stopOnMatch": True,
                "condition": {
                    "operator": "and",
                    "children": [
                        {"field": "path", "operator": "contains", "value": "/NumericEpisodes/"},
                        {"field": "extension", "operator": "equals", "value": extension},
                    ],
                },
            },
        )
    document["recognitionConfigurations"].append(
        {
            "id": "episode-probe",
            "name": "Episode probe",
            "metadataPolicy": "episode-probe",
            "namingPolicy": "B",
            "classificationPolicy": "B",
            "organizePolicy": "A",
            "mediaLibraryId": "tv",
            "matches": [
                {
                    "id": "episode-probe-video",
                    "priority": 122,
                    "score": 100,
                    "stopOnMatch": True,
                    "condition": {
                        "operator": "or",
                        "children": [
                            {"field": "path", "operator": "contains", "value": "/EpisodeProbe/"},
                            {"field": "path", "operator": "contains", "value": "/DirectoryWorks/"},
                            {
                                "field": "path",
                                "operator": "contains",
                                "value": "/SeasonCandidates/",
                            },
                            {
                                "field": "path",
                                "operator": "contains",
                                "value": "/SeasonCandidateConflict/",
                            },
                        ],
                    },
                }
            ],
        }
    )
    # RO-2/AC-16: a Files 整理 selection resolves each source's RecognitionType
    # through the *pinned* RecognitionRule.  A library whose sources are meant to
    # be organized therefore publishes its own rule here, exactly like a real
    # configured library; a source with no matching rule is now its own native
    # Recognition problem instead of being forced into the first configured type.
    add_recognition_match(
        document,
        "A",
        {
            "id": "retirement-library",
            "priority": 150,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "retirement"},
                    {
                        "field": "extension",
                        "operator": "in",
                        "value": ["mkv", "mp4"],
                    },
                ],
            },
        },
    )
    # RO-2/AC-16: a Files 整理 selection resolves each source's RecognitionType
    # through the *pinned* RecognitionRule, so the ordinary Files journey fixtures
    # publish their own video rule here exactly like a real configured library.  It
    # is deliberately narrow: the native recovery fixtures are reached through the
    # analysis-only `/files/organize` preparation, whose DryRun continuation applies
    # an operator-recognised type and therefore requires an *unrecognized* rule
    # outcome.  A broad rule would make that legal manual selection impossible.
    add_recognition_match(
        document,
        "A",
        {
            "id": "files-journey-video",
            "priority": 120,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "regex",
                        "value": (
                            "^(?:One|Two|Three|Four|Ninth|Tenth|Eleventh|"
                            "Thirteenth|Fourteenth)\\.[0-9]{4}\\.(?:mkv|mp4)$"
                        ),
                    },
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "dialog-journey-video",
            "priority": 121,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "regex",
                        "value": (
                            r"^Dialog(?:[0-9]{2}\.2011|Unknown\.2021|Conflict\.2022|Sibling\.2023|Back\.2025|Reconcile\.2027|Unselected\.2028|Reopen\.2029|SubsetFirst\.2030|SubsetSecond\.2031|PendingOwned\.2033|PendingSibling\.2034|DirectLoss\.2038)\.mkv$"
                        ),
                    },
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "dialog-slice59-video",
            "priority": 121,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "regex",
                        "value": (
                            r"^Dialog(?:Search\.2039|Skip\.2041|Mixed\.2042"
                            r"|Candidate\.2044|SkipSibling\.2045"
                            r"|LostResponse\.2046|LostSibling\.2047)\.mkv$"
                        ),
                    },
                ],
            },
        },
    )
    document["resourceLibraries"].append(
        {
            "id": "z-files-batch",
            "name": "批次验证资源库",
            "storageId": "source-storage",
            "storagePath": "PrimaryLimit",
            "enabled": True,
            "extensions": ["mkv"],
            "stability": {
                "minimumAgeSeconds": 1,
                "modifiedThresholdSeconds": 0,
                "stableSizeDurationSeconds": 0,
            },
        }
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "primary-limit-video",
            "priority": 123,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "z-files-batch",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "provider-failure-video",
            "priority": 124,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "path",
                        "operator": "contains",
                        "value": "/ProviderFailure/",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "readability-video",
            "priority": 124,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "path",
                        "operator": "contains",
                        "value": "/Readability",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    document["organizePolicies"][0]["attachments"] = {"enabled": True}
    # A real COPY+Rename policy.  COPY is the exact shape in which a verified
    # success leaves the source file in place, so a repeated execution of the
    # same source is visible as a *second* destination file instead of hiding
    # behind a vanished source.
    copy_policy = dict(document["organizePolicies"][0])
    copy_policy.update({"id": "copy-fixture", "operation": "COPY", "conflictStrategy": "rename"})
    document["organizePolicies"].append(copy_policy)
    document["recognitionConfigurations"].append(
        {
            "id": "copy-fixture",
            "name": "Copy fixture",
            "metadataPolicy": "C",
            "namingPolicy": "A",
            "classificationPolicy": "A",
            "organizePolicy": "copy-fixture",
            "mediaLibraryId": "movies",
            "matches": [],
        }
    )
    # The comparison scope of the full-budget recovery proof resolves to the COPY
    # fixture type, so a confirmed recovery really copies: a repeated execution
    # of the same source is then observable as a second destination file.
    add_recognition_match(
        document,
        "copy-fixture",
        {
            "id": "copy-fixture-library",
            "priority": 150,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/FullBudget/"},
                    {
                        "field": "extension",
                        "operator": "in",
                        "value": ["mkv", "mp4"],
                    },
                ],
            },
        },
    )
    # The mixed-scope recovery proof also resolves to the COPY fixture type, so
    # a completed `Left` is visible as a destination copy while `Right` keeps
    # its own legal remaining work.
    add_recognition_match(
        document,
        "copy-fixture",
        {
            "id": "copy-fixture-mixed-library",
            "priority": 150,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/MixedScope/"},
                    {
                        "field": "extension",
                        "operator": "in",
                        "value": ["mkv", "mp4"],
                    },
                ],
            },
        },
    )
    overwrite_policy = dict(document["organizePolicies"][0])
    overwrite_policy.update({"id": "overwrite-fixture", "conflictStrategy": "overwrite"})
    document["organizePolicies"].append(overwrite_policy)
    document["recognitionConfigurations"].append(
        {
            "id": "overwrite-fixture",
            "name": "Overwrite fixture",
            "metadataPolicy": "C",
            "namingPolicy": "A",
            "classificationPolicy": "A",
            "organizePolicy": "overwrite-fixture",
            "mediaLibraryId": "movies",
            "matches": [],
        }
    )
    # Slice59 mixed Files decisions: an enabled classification rule that
    # cannot match the probe's own metadata keeps the real engine outcome
    # unclassified while publishing that rule as the operator's grounded
    # choice.  The probe source resolves through its own pinned type, so no
    # other fixture's classification changes.
    document["classificationPolicies"].append(
        {
            "id": "classify-probe",
            "name": "Classification probe",
            "rules": [
                {
                    "id": "classify-probe-choice",
                    "name": "Probe documentary library",
                    "priority": 100,
                    "conditions": {
                        "mediaType": ["movie"],
                        "genres": ["Documentary"],
                    },
                    "result": {
                        "path": ["Movies", "Probe"],
                    },
                }
            ],
        }
    )
    document["recognitionConfigurations"].append(
        {
            "id": "classify-probe",
            "name": "Classification probe",
            "metadataPolicy": "A",
            "namingPolicy": "A",
            "classificationPolicy": "classify-probe",
            "organizePolicy": "A",
            "mediaLibraryId": "movies",
            "matches": [],
        }
    )
    add_recognition_match(
        document,
        "classify-probe",
        {
            "id": "classify-probe-video",
            "priority": 124,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "equals",
                        "value": "DialogClassify.2040.mkv",
                    },
                ],
            },
        },
    )
    # The single supported remote-organize admission is only reachable with the
    # explicit execute intent, the enabled checked switch and a one-shot
    # execution authorization.  The harness enables the checked switch here so
    # the same supported entry the acceptance evidence uses can seed the
    # pending pre-Task Job, while admission still requires its own issued
    # token (see ``seed``).
    # The delivery journey needs the outbox row a settled Task really writes.
    # The fixture publishes its Webhook as enabled through the ordinary checked
    # draft/activate path, exactly like any other configured definition, so the
    # Task kernel's post-commit publication is the only producer.  The harness
    # sends no external HTTP, so that row stays honestly pending until the
    # dead-letter journey runs the production Notification Worker over a local
    # transport.  The example already carries the current root-level
    # Webhook section and subscribes to its current Task lifecycle events.
    document["webhooks"][0]["enabled"] = True
    # One managed definition whose scope is exactly the fixture's scheduled
    # review scope.  The harness Scheduler tick emits its one real due
    # occurrence at seed time, which is where the definition-pinned pending Job
    # and its scheduled-trigger evidence come from.  No second scheduling
    # mechanism and no hand-written definition pin are introduced.
    document["automationTaskDefinitions"] = [
        {
            "id": SCHEDULED_DEFINITION_ID,
            "name": "Harness scheduled review",
            "enabled": True,
            "resourceLibraryId": "source",
            "sourceScope": SCHEDULED_SCOPE,
            "mode": "automatic-organization",
            "intervalSeconds": 3600.0,
            "itemLimit": 5,
        },
        {
            # The remaining-scope continuation fixture's own reviewed scope.  A
            # mutation-authorized continuation re-checks the published Enabled
            # definition and the current configured permission, so the fixture
            # uses the real production shape.
            "id": CONTINUATION_DEFINITION_ID,
            "name": "Harness continuation review",
            "enabled": True,
            "resourceLibraryId": "source",
            "sourceScope": CONTINUATION_SCOPE,
            "mode": "automatic-organization",
            "intervalSeconds": 3600,
            "itemLimit": 2,
        },
    ]

    if document_mutator is not None:
        document_mutator(document)
    configuration_repository = SQLiteConfigurationRepository(database)
    configuration_service = ManagedConfigurationService(
        configuration_repository,
        bootstrap_database_path=str(database),
        bootstrap_document=document,
    )
    objects = ConfigurationObjectService(
        configuration_service,
    )
    draft = configuration_service.import_draft(document, actor="harness")
    validated = configuration_service.validate(draft.revision_id, actor="harness")
    for storage_id in ("source-storage", "media-target", "incoming-storage"):
        checked = objects.storage_check(
            validated.revision_id,
            storage_id=storage_id,
            expected_version=validated.version,
            expected_digest=validated.digest,
            actor="harness",
        )
        if checked.status is not ConfigurationStorageCheckStatus.PASSED:
            raise RuntimeError(f"temporary Storage check failed for {storage_id}")
    strategy = objects.recognition_strategy_test(
        validated.revision_id,
        expected_version=validated.version,
        expected_digest=validated.digest,
        actor="harness",
        resource_library_id="source",
        synthetic_path="Example.Movie.2024.1080p.mkv",
    )
    if strategy.status is not ConfigurationStrategyTestStatus.COMPLETED:
        raise RuntimeError("temporary recognition strategy test did not complete")
    destination = objects.destination_precheck(
        validated.revision_id,
        expected_version=validated.version,
        expected_digest=validated.digest,
        actor="harness",
        recognition_type="C",
        sample={
            "title": "One",
            "mediaType": "movie",
            "year": 2001,
            "genres": ["Animation"],
            "countries": ["JP"],
            "extension": "mkv",
        },
    )
    if destination.status is not ConfigurationDestinationPrecheckStatus.COMPLETED:
        raise RuntimeError("temporary destination precheck did not complete")
    active = objects.activate_checked(
        validated.revision_id,
        expected_version=validated.version,
        actor="harness",
    )
    runtime = with_managed_snapshot(
        load_managed_runtime_configuration(
            active.document,
            bootstrap_database_path=str(database),
        ),
        snapshot_id=active.revision_id,
        digest=active.digest,
        version=active.version,
    )
    repository = SQLiteTaskRepository(database)
    seed_web_accounts(repository)
    # The fixture records one real observation of the configured scope so a
    # stability policy with a non-zero interval can be proven on a later read.
    scan = StorageScanner(
        runtime.create_storages(),
        clock=lambda: datetime.now(UTC) + timedelta(hours=2),
    ).scan(runtime.resource_libraries[0])
    if scan.status != "completed":
        raise RuntimeError("temporary ResourceLibrary scan did not complete")
    # Fresh sources are created after compatibility fixture indexing.
    retirement_root = source_root / "Retirement"
    retirement_root.mkdir(exist_ok=True)
    for name in ("Thirteenth.2013.mkv", "Fourteenth.2014.mkv"):
        fresh = retirement_root / name
        fresh.write_bytes(b"fresh retirement source")
        old = time.time() - 86400
        os.utime(fresh, (old, old))
    (retirement_root / "Downloading.mkv.part").write_bytes(b"temporary")
    registry = MetadataProviderRegistry(
        (
            _ProviderFailureMetadataProvider(
                (
                    MediaCandidate(
                        "tmdb",
                        "101",
                        MediaType.MOVIE,
                        "One",
                        year=2001,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "102",
                        MediaType.MOVIE,
                        "Two",
                        year=2002,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "103",
                        MediaType.MOVIE,
                        "Three",
                        year=2003,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "104",
                        MediaType.MOVIE,
                        "Four",
                        year=2004,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "113",
                        MediaType.MOVIE,
                        "Thirteenth",
                        year=2013,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "114",
                        MediaType.MOVIE,
                        "Fourteenth",
                        year=2014,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "120",
                        MediaType.MOVIE,
                        "Incoming",
                        year=2020,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "105",
                        MediaType.MOVIE,
                        "Five",
                        year=2005,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    *(
                        MediaCandidate(
                            "tmdb",
                            provider_id,
                            MediaType.MOVIE,
                            title,
                            year=2015,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for provider_id, title in (
                            ("351694", "西游记之大圣归来"),
                            ("351695", "西游记之大圣归来"),
                            ("351696", "银河续作测试"),
                            ("351697", "风暴续作测试"),
                        )
                    ),
                    # The authority-refusal fixture's own remaining sources, so
                    # its exact Preview really produces an actionable plan.
                    MediaCandidate(
                        "tmdb",
                        "107",
                        MediaType.MOVIE,
                        "Seven",
                        year=2007,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "108",
                        MediaType.MOVIE,
                        "Eight",
                        year=2008,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The full-budget recovery fixture's own sources: its one
                    # recorded-but-undecided item must resolve to an actionable
                    # plan, and the newcomer written after admission must never
                    # borrow that item's unit.
                    MediaCandidate(
                        "tmdb",
                        "230",
                        MediaType.MOVIE,
                        "FullBudgetLeft",
                        year=2005,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The mixed-scope recovery fixture's own sources, so both
                    # frozen sources resolve to actionable plans and a completed
                    # `Left` is observable as a destination copy.
                    MediaCandidate(
                        "tmdb",
                        "231",
                        MediaType.MOVIE,
                        "MixedLeft",
                        year=2005,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "232",
                        MediaType.MOVIE,
                        "MixedRight",
                        year=2006,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The RO-2 sibling-independence proof's own sources, so a
                    # real MOVE of one never consumes another journey's media.
                    MediaCandidate(
                        "tmdb",
                        "109",
                        MediaType.MOVIE,
                        "Ninth",
                        year=2009,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "110",
                        MediaType.MOVIE,
                        "Tenth",
                        year=2010,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The RO-2 new-source ambiguity proof's own tied candidates:
                    # two equally-ranked identities for one brand-new source, so
                    # the preparation must ground both and require an explicit
                    # same-page choice before anything can execute.
                    MediaCandidate(
                        "tmdb",
                        "111",
                        MediaType.MOVIE,
                        "Eleventh",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "911",
                        MediaType.MOVIE,
                        "Eleventh",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The opened-summary/subset-admission proof's own pair, so
                    # its real MOVE never consumes another journey's media.
                    MediaCandidate(
                        "tmdb",
                        "115",
                        MediaType.MOVIE,
                        "Fifteenth",
                        year=2015,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "116",
                        MediaType.MOVIE,
                        "Sixteenth",
                        year=2016,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice53's ten per-file decisions: two equally-ranked
                    # identities for each brand-new source, so the Files card
                    # must ground both and wait for the operator's own save.
                    *(
                        MediaCandidate(
                            "tmdb",
                            provider_id,
                            MediaType.MOVIE,
                            f"Dialog{index:02d}",
                            year=2011,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for index in range(1, 11)
                        for provider_id in (f"5{index:02d}", f"6{index:02d}")
                    ),
                    # The unknown-admission source resolves to one identity
                    # and is ready without an extra operator decision.
                    MediaCandidate(
                        "tmdb",
                        "701",
                        MediaType.MOVIE,
                        "DialogUnknown",
                        year=2021,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "702",
                        MediaType.MOVIE,
                        "DialogConflict",
                        year=2022,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "703",
                        MediaType.MOVIE,
                        "DialogSibling",
                        year=2023,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "704",
                        MediaType.MOVIE,
                        "DialogRename",
                        year=2024,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "705",
                        MediaType.MOVIE,
                        "DialogFreeze",
                        year=2020,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "706",
                        MediaType.MOVIE,
                        "DialogPrepAction",
                        year=2026,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "719",
                        MediaType.MOVIE,
                        "DialogPrepCancel",
                        year=2048,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "735",
                        MediaType.MOVIE,
                        "DialogPrepCancelFirst",
                        year=2050,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "710",
                        MediaType.MOVIE,
                        "DialogRecovery",
                        year=2036,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "711",
                        MediaType.MOVIE,
                        "DialogReadRetry",
                        year=2037,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Task59.1: one unambiguous identity, so the Files direct
                    # analysis correction is the only decision this source
                    # needs and no other journey's media is borrowed.
                    MediaCandidate(
                        "tmdb",
                        "718",
                        MediaType.MOVIE,
                        "DialogDirectLoss",
                        year=2038,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice59 mixed Files decisions: the search fixture has
                    # no automatic candidate under its parsed title, and the
                    # classification fixture resolves to one identity while
                    # its pinned ClassificationPolicy has no automatically
                    # matching rule.
                    MediaCandidate(
                        "tmdb",
                        "720",
                        MediaType.MOVIE,
                        "CorrectedSearch",
                        year=2039,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "721",
                        MediaType.MOVIE,
                        "DialogClassify",
                        year=2040,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "722",
                        MediaType.MOVIE,
                        "DialogSkip",
                        year=2041,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "723",
                        MediaType.MOVIE,
                        "DialogMixed",
                        year=2042,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "724",
                        MediaType.MOVIE,
                        "DialogRecognize",
                        year=2043,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "753",
                        MediaType.MOVIE,
                        "DialogNextBlocker",
                        year=2053,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "725",
                        MediaType.MOVIE,
                        "DialogCandidate",
                        year=2044,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "726",
                        MediaType.MOVIE,
                        "DialogCandidate",
                        year=2044,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "727",
                        MediaType.MOVIE,
                        "DialogSkipSibling",
                        year=2045,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "728",
                        MediaType.MOVIE,
                        "DialogLostResponse",
                        year=2046,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "729",
                        MediaType.MOVIE,
                        "DialogLostSibling",
                        year=2047,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice53 cancelled-Back state regression: two equally
                    # ranked identities, so the current file keeps a real
                    # unsaved choice until the operator saves it.
                    *(
                        MediaCandidate(
                            "tmdb",
                            provider_id,
                            MediaType.MOVIE,
                            "DialogBack",
                            year=2025,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for provider_id in ("707", "708")
                    ),
                    # Slice53 A53-01 reconciliation pair: one unambiguous
                    # identity each, so both sources are ready without an
                    # extra operator decision.
                    MediaCandidate(
                        "tmdb",
                        "709",
                        MediaType.MOVIE,
                        "DialogReconcile",
                        year=2027,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "710",
                        MediaType.MOVIE,
                        "DialogUnselected",
                        year=2028,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice56.1 B56-01: one identity, ready without an extra
                    # operator decision, for the reopened Task Center proof.
                    MediaCandidate(
                        "tmdb",
                        "711",
                        MediaType.MOVIE,
                        "DialogReopen",
                        year=2029,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "712",
                        MediaType.MOVIE,
                        "DialogSubsetFirst",
                        year=2030,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "713",
                        MediaType.MOVIE,
                        "DialogSubsetSecond",
                        year=2031,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # PATCH-20261122-1 B-01: two unambiguous identities for the
                    # still-owned source and its new sibling.
                    MediaCandidate(
                        "tmdb",
                        "715",
                        MediaType.MOVIE,
                        "DialogPendingOwned",
                        year=2033,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "716",
                        MediaType.MOVIE,
                        "DialogPendingSibling",
                        year=2034,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # PATCH-20261120-2: the retained source re-selected in the
                    # new small batch resolves to one unambiguous identity.
                    MediaCandidate(
                        "tmdb",
                        "714",
                        MediaType.MOVIE,
                        "DialogLimit",
                        year=2032,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "718",
                        MediaType.MOVIE,
                        "AReady",
                        year=2034,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # PATCH-20261122-1: ninety readable primaries plus two long
                    # names resolve to one identity each.  The ten Unmatched
                    # files intentionally have no candidate, so the same real
                    # plan exposes a 90/10 selected-vs-unselected batch summary.
                    *(
                        MediaCandidate(
                            "tmdb",
                            f"82{index:03d}",
                            MediaType.MOVIE,
                            f"Readable{index:03d}",
                            year=2011,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for index in range(1, 89)
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82101",
                        MediaType.MOVIE,
                        "这是一个非常长的中文电影文件名 用于验证窄屏排版是否正确显示完整标题",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82102",
                        MediaType.MOVIE,
                        "An Extremely Long English Movie Filename For Readability Verification",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82103",
                        MediaType.MOVIE,
                        "ReadableOne",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82104",
                        MediaType.MOVIE,
                        "ReadableDialog",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82105",
                        MediaType.MOVIE,
                        "ProviderReady",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    *(
                        MediaCandidate(
                            "tmdb",
                            f"8211{index}",
                            MediaType.MOVIE,
                            f"ReadableTen{index:02d}",
                            year=2011,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for index in range(1, 11)
                    ),
                )
            ),
        )
    )
    config_path = root / "harness-config.json"
    config_path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    managed = ManagedHarnessContext(
        root=root,
        configuration_repository=configuration_repository,
        configuration_service=configuration_service,
        bootstrap_document=document,
        active=active,
        runtime=runtime,
        config_path=config_path,
        metadata_registry=registry,
    )
    return repository, managed
