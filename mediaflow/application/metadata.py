from __future__ import annotations

import re
import threading
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, replace
from difflib import SequenceMatcher
from typing import Any

from mediaflow.application.media_parser import TaggedEpisodeInference, is_release_note
from mediaflow.domain.catalog_number import filename_catalog_numbers, normalize_catalog_number
from mediaflow.domain.metadata import (
    CandidateMatchResult,
    CandidateMatchStatus,
    CandidateScore,
    CatalogChoiceRequired,
    MediaCandidate,
    MediaIdentity,
    MediaQueryType,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    MetadataIdentificationResult,
    MetadataIdentificationStatus,
    MetadataPolicy,
    MetadataProvider,
    ScoreComponent,
)
from mediaflow.domain.parser import EvidenceSource, NfoMediaType, ParseResult, ParseWarningCode
from mediaflow.domain.recognition import RecognitionResult


class MetadataProviderRegistry:
    def __init__(self, providers: tuple[MetadataProvider, ...]) -> None:
        self._providers = {provider.provider_id: provider for provider in providers}
        if len(self._providers) != len(providers):
            raise ValueError("metadata provider ids must be unique")

    def resolve(self, provider_id: str) -> MetadataProvider:
        try:
            return self._providers[provider_id]
        except KeyError as error:
            raise LookupError(f"metadata provider {provider_id!r} is not registered") from error


class MetadataPolicyRegistry:
    """Application catalog for configured metadata policies."""

    def __init__(self, policies: tuple[MetadataPolicy, ...]) -> None:
        self._policies: dict[str, MetadataPolicy] = {}
        for policy in policies:
            if policy.policy_id in self._policies:
                raise ValueError(f"metadata policy id {policy.policy_id!r} is not unique")
            self._policies[policy.policy_id] = policy

    def resolve(self, policy_id: str) -> MetadataPolicy:
        try:
            policy = self._policies[policy_id]
        except KeyError as error:
            raise LookupError(f"metadata policy {policy_id!r} is not configured") from error
        if not policy.enabled:
            raise LookupError(f"metadata policy {policy_id!r} is disabled")
        return policy

    def references(self) -> dict[str, MetadataPolicy]:
        return dict(self._policies)


@dataclass(frozen=True)
class MetadataCacheKey:
    provider: str
    operation: str
    arguments: tuple[tuple[str, str], ...]


@dataclass
class _CacheEntry:
    value: Any
    expires_at: float


class MetadataCache:
    """In-memory TTL cache with an optional capacity bound.

    Without ``max_entries`` the historical unbounded behavior is unchanged.
    With it, inserting past the bound evicts the oldest live entry (FIFO), so
    one bounded consumer (the Explore cache) can reuse this cache without a
    second cache platform or any change to existing callers.
    """

    def __init__(
        self, clock: Callable[[], float] = time.monotonic, *, max_entries: int | None = None
    ) -> None:
        if max_entries is not None and max_entries < 1:
            raise ValueError("metadata cache capacity must be a positive integer")
        self._clock = clock
        self._max_entries = max_entries
        self._entries: dict[MetadataCacheKey, _CacheEntry] = {}
        self._lock = threading.Lock()

    def get(self, key: MetadataCacheKey) -> Any | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            if entry.expires_at <= self._clock():
                del self._entries[key]
                return None
            return entry.value

    def put(self, key: MetadataCacheKey, value: Any, ttl: float) -> None:
        if ttl <= 0:
            return
        with self._lock:
            self._entries[key] = _CacheEntry(value, self._clock() + ttl)
            if self._max_entries is None:
                return
            while len(self._entries) > self._max_entries:
                for candidate, entry in self._entries.items():
                    if entry.expires_at <= self._clock():
                        del self._entries[candidate]
                        break
                else:
                    del self._entries[next(iter(self._entries))]
                    break

    def invalidate(self, key: MetadataCacheKey) -> None:
        with self._lock:
            self._entries.pop(key, None)


#: Distinguishes an automatic analysis (which keeps the parsed year as evidence)
#: from an operator-edited search whose explicit year (including a cleared year)
#: is a real Provider search condition.
SEARCH_YEAR_NOT_PROVIDED = object()

#: Bounded positive evidence for a candidate whose required season and
#: every requested episode were verified through the Provider season boundary.
#: It is added to the title-based score so the exact published policy thresholds
#: decide between automatic adoption and an operator candidate selection.
SEASON_VERIFICATION_SCORE = 15.0

_HAN = r"\u3400-\u4dbf\u4e00-\u9fff"
_HAN_WORD = rf"[0-9]*[{_HAN}][{_HAN}0-9]*"
# Keep punctuation between Han words inside the title. Only _TITLE_SEPARATOR
# between complete script runs can separate the two titles.
_HAN_TITLE = (
    rf"{_HAN_WORD}(?:[\s,，、.。!！?？;；:：…·—–“”‘’「」『』《》〈〉（）]+{_HAN_WORD})*"
    r"(?: +[0-9]+)?"
)
_ENGLISH_TITLE = r"[A-Za-z0-9]+(?:[ ,'’&-]+[A-Za-z0-9]+)*"
_TITLE_SEPARATOR = r"(?:\s+[-–—]\s+|\s*[:：|]\s*|\s+)"
_BILINGUAL_TITLES = (
    re.compile(rf"\[\s*({_HAN_TITLE})\s*\]\s+(?P<english>{_ENGLISH_TITLE})"),
    re.compile(rf"({_HAN_TITLE}){_TITLE_SEPARATOR}(?P<english>{_ENGLISH_TITLE})"),
    re.compile(rf"(?P<english>{_ENGLISH_TITLE}){_TITLE_SEPARATOR}({_HAN_TITLE})"),
)
_DOUBLE_FEATURE_TITLE = re.compile(r"(.+?)\s*[+＋]\s*(.+?)\s+2[ -]*in[ -]*1", re.IGNORECASE)


def _bilingual_title_parts(title: str) -> tuple[str, ...]:
    # Require two separately written titles, not a script change inside A计划 or X战警.
    title = title.strip()
    for pattern in _BILINGUAL_TITLES:
        match = pattern.fullmatch(title)
        if match and re.search(r"[A-Za-z].*[A-Za-z]", match["english"]):
            if title.startswith("[") and is_release_note(match[1]):
                return ()
            return match.groups()
    return ()


def _title_variants(title: str) -> tuple[str, ...]:
    return (title, *_bilingual_title_parts(title))


def _is_english_title(title: str) -> bool:
    letters = tuple(char for char in title if char.isalpha())
    return bool(letters) and all(char.isascii() for char in letters)


def _merge_search_candidates(
    candidates: tuple[MediaCandidate, ...],
    fallback: tuple[MediaCandidate, ...],
    media_type: MediaType,
    *,
    translated: bool,
) -> tuple[MediaCandidate, ...]:
    # Keep the original result order and localized display data.
    merged = {}
    for candidate in candidates:
        if candidate.media_type is media_type:
            merged.setdefault((candidate.media_type, candidate.provider_id), candidate)
    for candidate in fallback:
        if candidate.media_type is not media_type:
            continue
        key = (candidate.media_type, candidate.provider_id)
        current = merged.setdefault(key, candidate)
        if translated and current is not candidate:
            titles = (
                *current.translated_titles,
                candidate.title,
                *candidate.translated_titles,
            )
            merged[key] = replace(current, translated_titles=tuple(dict.fromkeys(titles)))
    return tuple(merged.values())


class CandidateMatcher:
    def match(
        self,
        parsed: ParseResult,
        candidates: tuple[MediaCandidate, ...],
        policy: MetadataPolicy,
        *,
        year_evidence_only: bool = False,
    ) -> CandidateMatchResult:
        expected_type = _expected_media_type(policy)
        filtered = tuple(
            candidate
            for candidate in candidates[: policy.max_candidates]
            if expected_type is None or candidate.media_type is expected_type
        )
        if not filtered or not parsed.title_candidate.strip():
            return CandidateMatchResult(
                CandidateMatchStatus.NOT_FOUND,
                reasons=("No compatible candidates or usable title",),
            )
        ordered = self._rank(parsed, filtered, year_evidence_only=year_evidence_only)
        best = ordered[0]
        second = ordered[1] if len(ordered) > 1 else None
        gap = best.total_score - second.total_score if second else 100
        if second and gap < policy.minimum_score_gap:
            status = CandidateMatchStatus.AMBIGUOUS
            reason = f"Top candidate score gap {gap:.1f} is below {policy.minimum_score_gap:.1f}"
        elif best.total_score >= policy.automatic_threshold:
            status = CandidateMatchStatus.MATCHED
            reason = "Candidate reached automatic threshold"
        elif best.total_score >= policy.confirmation_threshold:
            status = CandidateMatchStatus.NEED_CONFIRM
            reason = "Candidate requires confirmation"
        else:
            status = CandidateMatchStatus.NOT_FOUND
            reason = "Candidate score is below confirmation threshold"
        return CandidateMatchResult(
            status,
            best.candidate,
            best.total_score,
            ordered,
            (reason,),
            () if status is CandidateMatchStatus.MATCHED else ("automatic selection withheld",),
        )

    def _rank(
        self,
        parsed: ParseResult,
        candidates: tuple[MediaCandidate, ...],
        *,
        year_evidence_only: bool,
    ) -> tuple[CandidateScore, ...]:
        return tuple(
            sorted(
                (
                    self._score(parsed, candidate, year_evidence_only=year_evidence_only)
                    for candidate in candidates
                ),
                key=lambda item: (
                    -item.total_score,
                    -int(item.exact_title),
                    -int(item.exact_year),
                    _provider_id_key(item.candidate.provider_id),
                ),
            )
        )

    @staticmethod
    def _score(
        parsed: ParseResult,
        candidate: MediaCandidate,
        *,
        year_evidence_only: bool = False,
    ) -> CandidateScore:
        query_titles = tuple(
            dict.fromkeys(
                variant
                for title in (parsed.title_candidate, *parsed.alternative_title_candidates)
                for variant in _title_variants(title)
            )
        )
        candidate_titles = tuple(
            (value, source)
            for value, source in (
                (candidate.title, "title"),
                (candidate.original_title, "original_title"),
                *((value, "translation") for value in candidate.translated_titles),
                *((value, "alternative_title") for value in candidate.alternative_titles),
            )
            if value
        )
        similarities = [
            (_similarity(query, title), query, title, source)
            for query in query_titles
            for title, source in candidate_titles
            if query
        ]
        similarity, query_title, matched_title, title_source = max(
            similarities, key=lambda item: item[0], default=(0.0, "", "", None)
        )
        normalized_query = _normalize_title(query_title)
        exact_title = bool(normalized_query) and normalized_query == _normalize_title(matched_title)
        title_score = 65.0 * similarity
        title_reason = (
            f"exact {title_source} match: {query_title!r} == {matched_title!r}"
            if exact_title
            else (
                f"{query_title!r} vs {matched_title!r} ({title_source}) similarity {similarity:.3f}"
            )
        )
        components = [ScoreComponent("title", title_score, title_reason)]
        year_score = 0.0
        exact_year = False
        if year_evidence_only:
            if parsed.year is not None:
                components.append(
                    ScoreComponent(
                        "year",
                        0,
                        f"parsed year {parsed.year} is used only to prioritize verification; "
                        "required season/episodes verify the TV work",
                    )
                )
            else:
                components.append(ScoreComponent("year", 0, "parsed year evidence is unavailable"))
        elif parsed.year is not None and candidate.year is not None:
            difference = abs(parsed.year - candidate.year)
            if difference == 0:
                year_score, exact_year = 20.0, True
            elif difference == 1:
                year_score = 10.0
            elif difference <= 3:
                year_score = 3.0
            else:
                year_score = -15.0
            components.append(
                ScoreComponent("year", year_score, f"canonical year difference is {difference}")
            )
        else:
            components.append(ScoreComponent("year", 0, "canonical year evidence unavailable"))
        if candidate.regional_year is not None:
            components.append(
                ScoreComponent(
                    "regional_year",
                    0,
                    f"regional release year {candidate.regional_year} is informational only",
                )
            )
        components.append(ScoreComponent("media_type", 5, "candidate media type is compatible"))
        normalized_titles = {_normalize_title(title) for title, _ in candidate_titles} - {""}
        evidence_score = (
            10.0
            if any(
                _normalize_title(variant) in normalized_titles
                for evidence in parsed.evidence
                if evidence.field == "title_candidate"
                for variant in _title_variants(evidence.value)
            )
            else 0.0
        )
        components.append(
            ScoreComponent("parse_evidence", evidence_score, "matching parser title evidence")
        )
        total = max(0.0, min(100.0, title_score + year_score + 5 + evidence_score))
        return CandidateScore(
            candidate,
            round(total, 3),
            tuple(components),
            exact_title,
            exact_year,
            query_title or None,
            matched_title or None,
            title_source,
        )


class MetadataIdentificationService:
    def __init__(
        self, providers: MetadataProviderRegistry, matcher: CandidateMatcher | None = None
    ) -> None:
        self._providers = providers
        self._matcher = matcher or CandidateMatcher()

    def identify(
        self,
        recognition: RecognitionResult,
        parsed: ParseResult,
        policy: MetadataPolicy,
        *,
        force_refresh: bool = False,
        media_type_override: MediaType | None = None,
        search_year: object = SEARCH_YEAR_NOT_PROVIDED,
    ) -> MetadataIdentificationResult:
        if recognition.recognition_type is None:
            raise ValueError("metadata identification requires a resolved recognition type")
        if not policy.enabled or policy.query_type is MediaQueryType.NONE:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NOT_FOUND,
                recognition.recognition_type,
                query=parsed.title_candidate,
            )
        remaining_requests = policy.max_provider_requests

        def consume_request() -> None:
            nonlocal remaining_requests
            if remaining_requests <= 0:
                raise MetadataError(
                    MetadataErrorCode.INVALID_REQUEST,
                    "metadata identification request budget exhausted",
                )
            remaining_requests -= 1

        try:
            if media_type_override is not None and not policy.allows_media_type(
                media_type_override
            ):
                raise ValueError("MetadataPolicy query type does not permit the selected identity")
            media_type = media_type_override or inferred_lookup_media_type(policy, parsed)
            manual_search = search_year is not SEARCH_YEAR_NOT_PROVIDED
            if (
                manual_search
                and search_year is not None
                and (isinstance(search_year, bool) or not isinstance(search_year, int))
            ):
                raise ValueError("explicit search year must be an integer or None")
            provider = self._resolve_provider(policy.provider_id)
            if getattr(getattr(provider, "capabilities", None), "exact_movie_catalog", False):
                media_type = media_type_override or (
                    MediaType.MOVIE if policy.allows_media_type(MediaType.MOVIE) else MediaType.TV
                )
                if media_type is not MediaType.MOVIE:
                    raise MetadataError(
                        MetadataErrorCode.UNSUPPORTED_OPERATION,
                        "The selected Provider looks up movie catalog numbers only",
                    )
                return self._identify_catalog_movie(
                    provider,
                    recognition.recognition_type,
                    parsed,
                    policy,
                    force_refresh,
                    search_year=search_year,
                )
            if (
                media_type is MediaType.MOVIE
                and not manual_search
                and _DOUBLE_FEATURE_TITLE.fullmatch(parsed.title_candidate)
            ):
                return MetadataIdentificationResult(
                    MetadataIdentificationStatus.NOT_FOUND,
                    recognition.recognition_type,
                    match=CandidateMatchResult(
                        CandidateMatchStatus.NOT_FOUND,
                        reasons=("文件名标明包含两部作品，请输入其中一部的完整片名。",),
                    ),
                    query=parsed.title_candidate,
                    lookup_media_type=media_type,
                )
            effective_policy = (
                replace(
                    policy,
                    media_query_type=(
                        MediaQueryType.TV if media_type is MediaType.TV else MediaQueryType.MOVIE
                    ),
                )
                if media_type_override is not None
                else policy
            )
            required_season = (
                media_type is MediaType.TV
                and parsed.season is not None
                and parsed.season >= 2
                and bool(parsed.episodes)
            )
            # An automatic S02+ analysis uses the filename year only for verification order and
            # searches by title only, so an earlier first-air year cannot hide the
            # work whose actual season/episodes are the deciding evidence.  An
            # operator-edited search keeps the submitted year, including a cleared
            # year, as a real Provider condition.
            provider_year = (
                search_year if manual_search else None if required_season else parsed.year
            )
            scoring_parsed = replace(parsed, year=search_year) if manual_search else parsed
            if (
                not manual_search
                and parsed.nfo_media_type is None
                and any(
                    warning.code is ParseWarningCode.CONFLICTING_TITLE
                    for warning in parsed.warnings
                )
            ):
                # Keep conflicting directory titles in diagnostics, not as aliases
                # that can make the wrong work win a search for a reliable filename.
                directory_titles = {
                    item.value
                    for item in parsed.evidence
                    if item.field == "title_candidate"
                    and item.source is EvidenceSource.PARENT_DIRECTORY
                }
                scoring_parsed = replace(
                    scoring_parsed,
                    alternative_title_candidates=tuple(
                        title
                        for title in parsed.alternative_title_candidates
                        if title not in directory_titles
                    ),
                    evidence=tuple(
                        item
                        for item in parsed.evidence
                        if item.field != "title_candidate"
                        or item.source is not EvidenceSource.PARENT_DIRECTORY
                    ),
                )
            filename_number = (
                parsed.episode_candidate is not None and not parsed.title_from_directory
            )
            if (
                policy.provider_id == "tmdb"
                and policy.query_type is MediaQueryType.AUTO
                and media_type_override is None
                and not manual_search
                and parsed.nfo_media_type is None
                and not parsed.episodes
                and (filename_number or (parsed.title_from_directory and parsed.season is None))
            ):
                # A bare number cannot choose the catalog or break a tie between works.
                media_type = None
                return self._identify_work_in_both_catalogs(
                    recognition,
                    scoring_parsed,
                    policy,
                    provider,
                    force_refresh,
                    consume_request,
                    can_fetch_details=policy.max_provider_requests >= 3,
                    filename_number=filename_number,
                )
            search = provider.search_tv if media_type is MediaType.TV else provider.search_movie

            def search_title(title: str) -> tuple[MediaCandidate, ...]:
                consume_request()
                return tuple(
                    search(
                        replace(scoring_parsed, title_candidate=title, year=provider_year),
                        effective_policy,
                        force_refresh=force_refresh,
                    )
                )

            candidates = search_title(parsed.title_candidate)
            title_parts = _bilingual_title_parts(parsed.title_candidate)
            year_evidence_only = required_season and not manual_search
            # Keep enough calls to adopt a match, including its required season check.
            needs_season_lookup = bool(parsed.episodes or parsed.episode_candidate is not None)
            reserve_requests = 2 if media_type is MediaType.TV and needs_season_lookup else 1
            search_english = (
                getattr(provider, "search_english", None)
                if not manual_search and _is_english_title(parsed.title_candidate)
                else None
            )
            if (title_parts or search_english) and remaining_requests > reserve_requests:
                primary = self._matcher.match(
                    scoring_parsed,
                    candidates,
                    effective_policy,
                    year_evidence_only=year_evidence_only,
                )
                usable = any(
                    (_season_verified_ceiling(score) if required_season else score.total_score)
                    >= policy.confirmation_threshold
                    for score in primary.candidate_scores
                )
                if not usable:
                    fallback = ()
                    for title in title_parts:
                        if remaining_requests <= reserve_requests:
                            break
                        fallback += search_title(title)
                    if search_english is not None:
                        english = search_english(
                            replace(scoring_parsed, year=provider_year),
                            media_type,
                            effective_policy,
                            force_refresh=force_refresh,
                        )
                        if english is not None:
                            consume_request()
                            fallback = english
                    if fallback or title_parts:
                        candidates = _merge_search_candidates(
                            candidates, fallback, media_type, translated=search_english is not None
                        )
                    # Do not let a full page of weak initial results crowd out better fallback hits.
                    if len(candidates) > effective_policy.max_candidates:
                        candidates = tuple(
                            score.candidate
                            for score in self._matcher._rank(
                                scoring_parsed,
                                candidates,
                                year_evidence_only=year_evidence_only,
                            )[: effective_policy.max_candidates]
                        )
            if required_season:
                return replace(
                    self._identify_tv_with_season_validation(
                        recognition,
                        scoring_parsed,
                        candidates,
                        effective_policy,
                        provider,
                        force_refresh,
                        consume_request,
                        lambda: remaining_requests,
                        year_evidence_only=year_evidence_only,
                    ),
                    lookup_media_type=media_type,
                )
            match = self._matcher.match(scoring_parsed, candidates, effective_policy)
            enriched_identities = {}
            if (
                match.status is not CandidateMatchStatus.MATCHED
                and provider.capabilities.can_get_alternative_titles
                and policy.max_candidate_enrichments
            ):
                candidates, enriched_identities = self._enrich_candidates(
                    provider,
                    candidates,
                    scoring_parsed,
                    media_type,
                    effective_policy,
                    force_refresh,
                    consume_request,
                    lambda: remaining_requests,
                    # A movie match reuses the enriched detail identity, so the
                    # enrichment itself is the exact request the match needs.
                    # A TV match still needs its season verification/identity
                    # lookup after enrichment; S02+ validation reserves its own
                    # explicit season-plus-identity budget in its own branch.
                    reserve_requests=1 if media_type is MediaType.TV and needs_season_lookup else 0,
                )
                match = self._matcher.match(scoring_parsed, candidates, effective_policy)
            if (
                media_type is MediaType.TV
                and not manual_search
                and media_type_override is None
                and parsed.year is None
                and parsed.episodes
                and (parsed.work_season_candidate is None or parsed.season is not None)
                and match.candidate_scores
            ):
                best = match.candidate_scores[0]
                if best.exact_title and match.status is not CandidateMatchStatus.AMBIGUOUS:
                    if any(
                        score.exact_title
                        and score.candidate.provider_id != best.candidate.provider_id
                        for score in match.candidate_scores[1:]
                    ):
                        match = replace(
                            match,
                            status=CandidateMatchStatus.AMBIGUOUS,
                            reasons=(
                                "Multiple works match the title exactly without a parsed year",
                            ),
                            warnings=("automatic selection withheld",),
                        )
                    elif (
                        match.status is not CandidateMatchStatus.MATCHED
                        and _season_verified_ceiling(best) >= policy.confirmation_threshold
                    ):
                        # The ordinary score gap already cleared the other candidates.
                        # Verify only the exact-title leader, never use episodes to break a tie.
                        return replace(
                            self._verify_tv_candidates(
                                recognition,
                                parsed,
                                (best,),
                                effective_policy,
                                provider,
                                enriched_identities,
                                force_refresh,
                                consume_request,
                                lambda: remaining_requests,
                                identity_request_reserve=int(
                                    best.candidate.provider_id not in enriched_identities
                                ),
                            ),
                            lookup_media_type=media_type,
                        )
            if match.status is not CandidateMatchStatus.MATCHED or match.best_candidate is None:
                status = {
                    CandidateMatchStatus.NEED_CONFIRM: MetadataIdentificationStatus.NEED_CONFIRM,
                    CandidateMatchStatus.AMBIGUOUS: MetadataIdentificationStatus.AMBIGUOUS,
                }.get(match.status, MetadataIdentificationStatus.NOT_FOUND)
                return MetadataIdentificationResult(
                    status,
                    recognition.recognition_type,
                    match=match,
                    query=parsed.title_candidate,
                    lookup_media_type=media_type,
                )
            identity = enriched_identities.get(match.best_candidate.provider_id)
            if identity is None and media_type is MediaType.MOVIE:
                consume_request()
                identity = provider.get_movie(
                    match.best_candidate.provider_id, effective_policy, force_refresh=force_refresh
                )
            elif identity is None:
                consume_request()
                identity = provider.get_tv(
                    match.best_candidate.provider_id, effective_policy, force_refresh=force_refresh
                )
            identity = replace(
                identity,
                regional_release_date=match.best_candidate.regional_release_date,
                confidence=match.score,
                matched_by="candidate_matcher",
                recognition_type_id=recognition.recognition_type.type_id,
            )
            result = MetadataIdentificationResult(
                MetadataIdentificationStatus.MATCHED,
                recognition.recognition_type,
                identity,
                match,
                parsed.title_candidate,
                lookup_media_type=media_type,
            )
            if media_type is MediaType.TV:
                return self._verify_confirmed_tv(
                    result,
                    provider,
                    parsed,
                    effective_policy,
                    force_refresh,
                    consume_request,
                    expected_id=match.best_candidate.provider_id,
                )
            return result
        except MetadataError as error:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.PROVIDER_ERROR,
                recognition.recognition_type,
                query=parsed.title_candidate,
                error=error,
                lookup_media_type=media_type,
            )

    def _identify_work_in_both_catalogs(
        self,
        recognition: RecognitionResult,
        parsed: ParseResult,
        policy: MetadataPolicy,
        provider: MetadataProvider,
        force_refresh: bool,
        consume_request: Callable[[], None],
        *,
        can_fetch_details: bool,
        filename_number: bool,
    ) -> MetadataIdentificationResult:
        # Score the chosen title, not alternative local work guesses.
        query = replace(parsed, alternative_title_candidates=())
        title_source = "文件名" if filename_number else "目录"
        yearless_filename = filename_number and query.year is None
        candidates = ()
        for media_type, search in (
            (MediaType.MOVIE, provider.search_movie),
            (MediaType.TV, provider.search_tv),
        ):
            consume_request()
            found = tuple(search(query, policy, force_refresh=force_refresh))
            candidates += _merge_search_candidates(found, (), media_type, translated=False)[
                : policy.max_candidates
            ]
        ranked = self._matcher._rank(query, candidates, year_evidence_only=False)
        review = tuple(
            score
            for score in ranked
            if score.exact_title or score.total_score >= policy.confirmation_threshold
        )
        if not review:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NOT_FOUND,
                recognition.recognition_type,
                match=CandidateMatchResult(
                    CandidateMatchStatus.NOT_FOUND,
                    reasons=(f"{title_source}标题在电影和剧集目录中均未找到可信作品。",),
                ),
                query=query.title_candidate,
            )
        best = review[0]
        competing = tuple(
            score
            for score in review[1:]
            if score.exact_year
            or (score.exact_title and (yearless_filename or score.candidate.year is None))
            or best.total_score - score.total_score < policy.minimum_score_gap
        )
        other_type = next(
            (
                score
                for score in competing
                if score.candidate.media_type is not best.candidate.media_type
            ),
            None,
        )
        if other_type is not None:
            # Keep both types visible even if one catalog fills the review's bounded list.
            review = (best, other_type, *(score for score in review[1:] if score is not other_type))
        selected = best.candidate
        # A unique exact TV work without a filename year can earn the existing
        # season points, but only after its work and requested episode are verified.
        verify_for_score = yearless_filename and selected.media_type is MediaType.TV
        possible_score = _season_verified_ceiling(best) if verify_for_score else best.total_score
        if (
            competing
            or not (best.exact_title and (best.exact_year or yearless_filename))
            or possible_score < policy.automatic_threshold
            or not can_fetch_details
        ):
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.AMBIGUOUS
                if competing
                else MetadataIdentificationStatus.NEED_CONFIRM,
                recognition.recognition_type,
                match=CandidateMatchResult(
                    CandidateMatchStatus.AMBIGUOUS
                    if competing
                    else CandidateMatchStatus.NEED_CONFIRM,
                    best.candidate,
                    best.total_score,
                    review,
                    (
                        "电影与剧集目录中有多个可信作品，请选择正确的作品和媒体类型。"
                        if filename_number and competing
                        else f"请核对{title_source}标题对应的作品和媒体类型。",
                    ),
                ),
                query=query.title_candidate,
            )
        consume_request()
        get = provider.get_tv if selected.media_type is MediaType.TV else provider.get_movie
        identity = get(selected.provider_id, policy, force_refresh=force_refresh)
        if (
            identity.provider != selected.provider
            or identity.provider_id != selected.provider_id
            or identity.media_type is not selected.media_type
            or (query.year is not None and identity.year != query.year)
            or not _matches_work_titles(identity, (query.title_candidate,))
        ):
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NEED_CONFIRM,
                recognition.recognition_type,
                match=CandidateMatchResult(
                    CandidateMatchStatus.NEED_CONFIRM,
                    selected,
                    best.total_score,
                    review,
                    (f"作品详情未核实{title_source}中的标题、年份或类型，请核对候选。",),
                ),
                query=query.title_candidate,
            )
        result = MetadataIdentificationResult(
            MetadataIdentificationStatus.MATCHED,
            recognition.recognition_type,
            replace(
                identity,
                regional_release_date=selected.regional_release_date,
                confidence=best.total_score,
                matched_by="candidate_matcher",
                recognition_type_id=recognition.recognition_type_id,
            ),
            CandidateMatchResult(
                CandidateMatchStatus.MATCHED,
                selected,
                best.total_score,
                review,
                (
                    "电影与剧集查询已核对；标题唯一匹配。"
                    if yearless_filename
                    else "电影与剧集查询已核对；作品标题和年份一致。",
                ),
            ),
            query.title_candidate,
            lookup_media_type=selected.media_type,
        )
        if selected.media_type is MediaType.TV:
            result = self._verify_confirmed_tv(
                result,
                provider,
                parsed,
                policy,
                force_refresh,
                consume_request,
                expected_id=selected.provider_id,
            )
            if verify_for_score and result.identity.episodes:
                identity = result.identity
                reason = (
                    f"TMDB 第 {identity.season} 季包含第 {_format_episodes(identity.episodes)} 集。"
                )
                verified = _season_verified_score(best, reason)
                result = replace(
                    result,
                    identity=replace(identity, confidence=verified.total_score),
                    match=replace(
                        result.match,
                        score=verified.total_score,
                        candidate_scores=(verified, *review[1:]),
                        reasons=(*result.match.reasons, reason),
                    ),
                )
        return result

    def _resolve_provider(self, provider_id: str) -> MetadataProvider:
        try:
            return self._providers.resolve(provider_id)
        except LookupError:
            raise MetadataError(
                MetadataErrorCode.PROVIDER_UNAVAILABLE,
                "The configured Metadata Provider is not available",
            ) from None

    @staticmethod
    def _identify_catalog_movie(
        provider, recognition_type, parsed, policy, force_refresh, *, search_year
    ) -> MetadataIdentificationResult:
        edited = search_year is not SEARCH_YEAR_NOT_PROVIDED
        if edited or not parsed.original_filename:
            number = normalize_catalog_number(parsed.title_candidate)
            numbers = (number,) if number else ()
        else:
            numbers = filename_catalog_numbers(parsed.original_filename, parsed.extension)

        def not_found(reason: str, query: str = "") -> MetadataIdentificationResult:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NOT_FOUND,
                recognition_type,
                match=CandidateMatchResult(CandidateMatchStatus.NOT_FOUND, reasons=(reason,)),
                query=query,
                lookup_media_type=MediaType.MOVIE,
            )

        if len(numbers) > 1:
            return not_found("文件名有多个番号，请输入其中一个完整番号。")
        if not numbers:
            return not_found("未找到支持的番号，请输入一个完整番号。")
        number = numbers[0]
        if not provider.accepts_catalog_number(number):
            return not_found("当前片库不支持这个番号，请核对番号和规则所选片库。", number)
        try:
            identity = provider.get_movie(number, policy, force_refresh=force_refresh)
        except CatalogChoiceRequired as choice:
            candidates = tuple(
                CandidateScore(
                    candidate,
                    100,
                    (),
                    exact_year=edited and search_year is not None and search_year == candidate.year,
                )
                for candidate in choice.candidates
                if not edited or search_year is None or candidate.year == search_year
            )
            if not candidates:
                return not_found("该番号的候选作品没有匹配的发行年份。", number)
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NEED_CONFIRM,
                recognition_type,
                match=CandidateMatchResult(
                    CandidateMatchStatus.NEED_CONFIRM,
                    candidate_scores=candidates,
                    reasons=("请核对该番号对应的作品版本后再选择。",),
                ),
                query=number,
                lookup_media_type=MediaType.MOVIE,
            )
        except MetadataError as error:
            if error.code is MetadataErrorCode.NOT_FOUND:
                return not_found("片库没有返回该番号的作品。", number)
            raise
        if edited and search_year is not None and search_year != identity.year:
            return not_found("番号匹配，但发行年份不同。", number)
        return MetadataIdentificationResult(
            MetadataIdentificationStatus.MATCHED,
            recognition_type,
            identity=replace(
                identity,
                confidence=100,
                matched_by="exact_catalog_number",
                recognition_type_id=recognition_type.type_id,
            ),
            match=CandidateMatchResult(
                CandidateMatchStatus.MATCHED,
                score=100,
                reasons=("Provider verified the exact catalog number",),
            ),
            query=number,
            lookup_media_type=MediaType.MOVIE,
        )

    def _identify_tv_with_season_validation(
        self,
        recognition,
        parsed,
        candidates,
        policy,
        provider,
        force_refresh,
        consume_request,
        remaining_requests,
        *,
        year_evidence_only,
    ) -> MetadataIdentificationResult:
        """Identify an explicit S02+ TV file by its required season and episodes.

        In automatic analysis, the parsed year can break ties in verification
        order without changing scores or ruling out other candidates.
        A candidate is comparable when its title evidence plus the bounded
        season/episode evidence can reach the confirmation threshold; comparable
        candidates are verified through the Provider's season boundary.  The
        actual final score of a single fully verified work decides between
        automatic adoption and an operator candidate selection, while ambiguity
        or an exhausted request budget stays an operator candidate decision.
        """

        match = self._matcher.match(
            parsed, candidates, policy, year_evidence_only=year_evidence_only
        )
        if not match.candidate_scores:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NOT_FOUND,
                recognition.recognition_type,
                match=match,
                query=parsed.title_candidate,
            )
        enriched_identities: dict[str, object] = {}
        if provider.capabilities.can_get_alternative_titles and policy.max_candidate_enrichments:
            candidates, enriched_identities = self._enrich_candidates(
                provider,
                candidates,
                parsed,
                MediaType.TV,
                policy,
                force_refresh,
                consume_request,
                remaining_requests,
                year_evidence_only=year_evidence_only,
                reserve_requests=2,
            )
            match = self._matcher.match(
                parsed, candidates, policy, year_evidence_only=year_evidence_only
            )
        comparable = tuple(
            score
            for score in match.candidate_scores
            if _season_verified_ceiling(score) >= policy.confirmation_threshold
        )
        if not comparable:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NOT_FOUND,
                recognition.recognition_type,
                match=replace(
                    match,
                    reasons=tuple(match.reasons)
                    + (
                        "No candidate reaches the confirmation threshold "
                        f"{policy.confirmation_threshold:.1f} with the bounded "
                        "season/episode evidence",
                    ),
                ),
                query=parsed.title_candidate,
            )
        if year_evidence_only and parsed.year is not None:
            comparable = tuple(
                sorted(
                    comparable,
                    key=lambda score: (
                        -score.total_score,
                        not score.exact_title,
                        score.candidate.year != parsed.year,
                    ),
                )
            )
        return self._verify_tv_candidates(
            recognition,
            parsed,
            comparable,
            policy,
            provider,
            enriched_identities,
            force_refresh,
            consume_request,
            remaining_requests,
        )

    @staticmethod
    def _verify_tv_candidates(
        recognition,
        parsed,
        comparable,
        policy,
        provider,
        enriched_identities,
        force_refresh,
        consume_request,
        remaining_requests,
        *,
        identity_request_reserve: int = 1,
    ) -> MetadataIdentificationResult:
        season = parsed.season if parsed.season is not None else 1
        passed: list[tuple[CandidateScore, object]] = []
        failures: list[str] = []
        unvalidated: tuple[CandidateScore, ...] = ()
        for index, score in enumerate(comparable):
            if remaining_requests() <= identity_request_reserve:
                unvalidated = comparable[index:]
                break
            consume_request()
            try:
                season_identity = provider.get_season(
                    score.candidate.provider_id,
                    season,
                    policy,
                    force_refresh=force_refresh,
                )
            except MetadataError as error:
                if error.code is MetadataErrorCode.NOT_FOUND:
                    failures.append(_season_not_found_reason(score.candidate, season))
                    continue
                raise
            available = {item.episode for item in season_identity.episode_metadata}
            missing = tuple(number for number in parsed.episodes if number not in available)
            if missing:
                failures.append(_episode_missing_reason(score.candidate, season, missing))
                continue
            passed.append((score, season_identity))
        passed_scores = tuple(
            _season_verified_score(
                score,
                _season_verified_reason(score.candidate, season, parsed.episodes),
            )
            for score, _ in passed
        )
        selected_scores = passed_scores + tuple(unvalidated)
        if unvalidated or len(passed) > 1:
            reasons = tuple(
                _season_verified_reason(score.candidate, season, parsed.episodes)
                for score, _ in passed
            ) + tuple(_season_unvalidated_reason(score.candidate, season) for score in unvalidated)
            best = selected_scores[0]
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.NEED_CONFIRM,
                recognition.recognition_type,
                match=CandidateMatchResult(
                    CandidateMatchStatus.NEED_CONFIRM,
                    best.candidate,
                    best.total_score,
                    selected_scores,
                    reasons,
                    tuple(failures[:6]),
                ),
                query=parsed.title_candidate,
            )
        if len(passed) == 1:
            score, season_identity = passed[0]
            reason = _season_verified_reason(score.candidate, season, parsed.episodes)
            verified_score = _season_verified_score(score, reason)
            if verified_score.total_score < policy.automatic_threshold:
                # The verified season/episodes are real evidence, but the
                # published policy still requires an operator to select the work
                # before its identity is adopted for the file.
                return MetadataIdentificationResult(
                    MetadataIdentificationStatus.NEED_CONFIRM,
                    recognition.recognition_type,
                    match=CandidateMatchResult(
                        CandidateMatchStatus.NEED_CONFIRM,
                        verified_score.candidate,
                        verified_score.total_score,
                        (verified_score,),
                        (
                            reason,
                            _below_automatic_threshold_reason(
                                verified_score.total_score, policy.automatic_threshold
                            ),
                        ),
                        tuple(failures[:6]),
                    ),
                    query=parsed.title_candidate,
                )
            identity = enriched_identities.get(score.candidate.provider_id)
            if identity is None:
                if remaining_requests() <= 0:
                    return MetadataIdentificationResult(
                        MetadataIdentificationStatus.NEED_CONFIRM,
                        recognition.recognition_type,
                        match=CandidateMatchResult(
                            CandidateMatchStatus.NEED_CONFIRM,
                            verified_score.candidate,
                            verified_score.total_score,
                            (verified_score,),
                            (_identity_budget_reason(verified_score.candidate, season),),
                            (),
                        ),
                        query=parsed.title_candidate,
                    )
                consume_request()
                identity = provider.get_tv(
                    score.candidate.provider_id, policy, force_refresh=force_refresh
                )
            available = {item.episode: item for item in season_identity.episode_metadata}
            selected = tuple(available[number] for number in parsed.episodes)
            identity = replace(
                identity,
                season=season,
                episode=parsed.episodes[0],
                episodes=parsed.episodes,
                episode_title=selected[0].title,
                episode_metadata=selected,
                regional_release_date=score.candidate.regional_release_date,
                confidence=verified_score.total_score,
                matched_by="candidate_matcher",
                recognition_type_id=recognition.recognition_type.type_id,
            )
            result = MetadataIdentificationResult(
                MetadataIdentificationStatus.MATCHED,
                recognition.recognition_type,
                identity,
                CandidateMatchResult(
                    CandidateMatchStatus.MATCHED,
                    verified_score.candidate,
                    verified_score.total_score,
                    (verified_score,),
                    (
                        reason,
                        f"Verified candidate final score {verified_score.total_score:.1f} "
                        f"reached the automatic threshold "
                        f"{policy.automatic_threshold:.1f}",
                    ),
                    tuple(failures[:6]),
                ),
                parsed.title_candidate,
            )
            if _has_number_candidates(parsed, policy):
                conflict, _ = _candidate_season_hint(parsed, identity)
                if conflict:
                    return _with_episode_verification(result, _EpisodeVerification(None, conflict))
            return result
        return MetadataIdentificationResult(
            MetadataIdentificationStatus.METADATA_MISMATCH,
            recognition.recognition_type,
            match=CandidateMatchResult(
                CandidateMatchStatus.NOT_FOUND,
                best_candidate=None,
                score=0,
                candidate_scores=(),
                reasons=tuple(failures[:8])
                or ("No comparable work verified the required season/episodes",),
            ),
            query=parsed.title_candidate,
        )

    @staticmethod
    def _enrich_candidates(
        provider,
        candidates,
        parsed,
        media_type,
        policy,
        force_refresh,
        consume_request,
        remaining_requests,
        *,
        year_evidence_only: bool = False,
        reserve_requests: int = 0,
    ):
        """Enrich only plausible candidates; year is a fetch filter, never match evidence alone."""
        preliminary = CandidateMatcher()
        plausible = []
        for search_rank, candidate in enumerate(candidates[: policy.max_candidates]):
            if candidate.media_type is not media_type:
                continue
            if not year_evidence_only and parsed.year is not None and candidate.year is not None:
                year_distance = abs(parsed.year - candidate.year)
                if year_distance > 1:
                    continue
            else:
                year_distance = 2
            score = preliminary._score(
                parsed, candidate, year_evidence_only=year_evidence_only
            ).total_score
            sort_key = (
                (-score, search_rank)
                if year_evidence_only
                else (
                    year_distance,
                    -score,
                    search_rank,
                )
            )
            plausible.append((sort_key, candidate))
        plausible.sort(key=lambda item: item[0])
        limit = min(
            policy.max_candidate_enrichments,
            max(0, remaining_requests() - reserve_requests),
        )
        enriched = {}
        replacements = {}
        for _, candidate in plausible[:limit]:
            consume_request()
            identity = (
                provider.get_movie(candidate.provider_id, policy, force_refresh=force_refresh)
                if media_type is MediaType.MOVIE
                else provider.get_tv(candidate.provider_id, policy, force_refresh=force_refresh)
            )
            enriched[candidate.provider_id] = identity
            alternatives = tuple(
                dict.fromkeys(
                    value
                    for value in (
                        *candidate.alternative_titles,
                        identity.title,
                        identity.original_title,
                        *identity.alternative_titles,
                    )
                    if value and value not in {candidate.title, candidate.original_title}
                )
            )
            translations = tuple(
                dict.fromkeys(
                    value
                    for value in (*candidate.translated_titles, *identity.translated_titles)
                    if value and value not in {candidate.title, candidate.original_title}
                )
            )
            replacements[candidate.provider_id] = replace(
                candidate,
                year=identity.canonical_year,
                alternative_titles=alternatives,
                translated_titles=translations,
                canonical_release_date=identity.canonical_release_date,
            )
        return (
            tuple(replacements.get(item.provider_id, item) for item in candidates),
            enriched,
        )

    def identify_tagged_episodes(
        self,
        recognition: RecognitionResult,
        provider_id: str,
        parsed: ParseResult,
        policy: MetadataPolicy,
        inference: TaggedEpisodeInference,
        *,
        manual: bool = False,
    ) -> MetadataIdentificationResult:
        """Resolve tentative episode data only against the pinned Provider's catalog."""
        recognition_type = recognition.recognition_type
        if (
            recognition_type is None
            or not policy.enabled
            or not policy.allows_media_type(MediaType.TV)
        ):
            raise ValueError("tagged episode identification requires a resolved TV policy")

        def mismatch(reason: str) -> MetadataIdentificationResult:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.METADATA_MISMATCH,
                recognition_type,
                match=CandidateMatchResult(CandidateMatchStatus.NOT_FOUND, reasons=(reason,)),
                query=provider_id,
                lookup_media_type=MediaType.TV,
            )

        def matched(identity, reason: str | None = None) -> MetadataIdentificationResult:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.MATCHED,
                recognition_type,
                identity=replace(
                    identity,
                    confidence=100,
                    matched_by="manual_provider_id" if manual else "directory_tmdb_id",
                    recognition_type_id=recognition_type.type_id,
                ),
                match=(
                    CandidateMatchResult(CandidateMatchStatus.MATCHED, score=100, reasons=(reason,))
                    if reason is not None
                    else None
                ),
                query=provider_id,
                lookup_media_type=identity.media_type,
            )

        episode, total = inference.episode, inference.season_total
        if total is not None and (episode is None or not 1 <= episode <= total):
            return mismatch("文件名中的集号与全季集数无效或不唯一，请核对文件名或同名 NFO。")
        nfo_ids = {
            value for namespace, value in parsed.provider_id_candidates if namespace == "tmdb"
        }
        if not manual and nfo_ids and nfo_ids != {provider_id}:
            return mismatch("目录与 NFO 的 TMDB ID 不一致，请选择正确的作品。")
        check_movie = (
            not manual
            and total is None
            and parsed.season is None
            and parsed.nfo_media_type is None
            and policy.allows_media_type(MediaType.MOVIE)
        )
        titles = (
            inference.directory_title,
            inference.filename_title,
            *(
                item.value
                for item in parsed.evidence
                if item.field == "title_candidate" and item.source is EvidenceSource.NFO
            ),
        )

        def lookup(get_identity, media_type):
            try:
                identity = get_identity(provider_id, policy)
            except MetadataError as error:
                if error.code is MetadataErrorCode.NOT_FOUND:
                    return None
                raise
            if identity.provider_id != provider_id or identity.media_type is not media_type:
                raise MetadataError(
                    MetadataErrorCode.MALFORMED_RESPONSE, "Provider returned a different work"
                )
            return identity if manual or _matches_work_titles(identity, titles) else None

        try:
            provider = self._resolve_provider(policy.provider_id)
            tv = lookup(provider.get_tv, MediaType.TV)
            if check_movie:
                if policy.max_provider_requests < 2:
                    return mismatch("未能核对同一 TMDB ID 的电影与剧集，请选择正确的作品。")
                movie = lookup(provider.get_movie, MediaType.MOVIE)
                if movie is not None:
                    if tv is not None:
                        return mismatch("同一 TMDB ID 对应同名电影与剧集，请选择正确的作品和类型。")
                    return matched(movie)
            if tv is None:
                return mismatch(
                    "目录、文件名与 TMDB 作品标题不匹配，或找不到该作品，请核对 TMDB ID。"
                )
            conflict, hinted_season = _candidate_season_hint(parsed, tv)
            if parsed.work_season_candidate is not None and conflict:
                return _with_episode_verification(matched(tv), _EpisodeVerification(None, conflict))
            season_evidence = (
                replace(parsed, season=hinted_season) if parsed.season is None else parsed
            )
            verification = self._verify_tagged_episode_inference(
                provider,
                tv,
                season_evidence,
                policy,
                inference,
                policy.max_provider_requests - 1 - int(check_movie),
            )
            if verification.identity is None:
                return _with_episode_verification(matched(tv), verification)
            identity = verification.identity
            reason = (
                f"TMDB 仅列出第 {identity.season} 季第 {identity.episode} 集。"
                if total is None
                else f"TMDB 第 {identity.season} 季共 {total} 集，包含第 {identity.episode} 集。"
            )
            return matched(identity, reason)
        except MetadataError as error:
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.PROVIDER_ERROR,
                recognition_type,
                query=provider_id,
                error=error,
                lookup_media_type=MediaType.TV,
            )

    @staticmethod
    def _verify_tagged_episode_inference(provider, identity, parsed, policy, inference, budget):
        episode, total = inference.episode, inference.season_total
        seasons = identity.season_numbers
        if total is None and (seasons is None or len(seasons) != 1):
            return _EpisodeVerification(None, "TMDB 未能确认该作品只有一季一集，请补充季集号。")
        if parsed.season is not None:
            if seasons is not None and parsed.season not in seasons:
                return _EpisodeVerification(None, _season_not_found_reason(identity, parsed.season))
            seasons = (parsed.season,)
        if not seasons or len(seasons) > budget:
            return _EpisodeVerification(None, "无法完整核对 TMDB 季集列表，请核对季集号。")
        matches = []
        for number in seasons:
            try:
                season = provider.get_season(identity.provider_id, number, policy)
            except MetadataError as error:
                if error.code is MetadataErrorCode.NOT_FOUND:
                    return _EpisodeVerification(
                        None, f"TMDB 第 {number} 季数据不可用，请核对季集号。"
                    )
                raise
            available = {item.episode for item in season.episode_metadata}
            if any(type(value) is not int or value < 0 for value in available) or len(
                available
            ) != len(season.episode_metadata):
                raise MetadataError(
                    MetadataErrorCode.MALFORMED_RESPONSE, "Invalid season episode numbers"
                )
            if total is None:
                if len(available) == 1:
                    return _verified_season(identity, season, number, tuple(available))
            elif len(available) == total and episode in available:
                matches.append(_verified_season(identity, season, number, (episode,)))
        if total is None:
            return _EpisodeVerification(None, "TMDB 未能确认该作品只有一季一集，请补充季集号。")
        if len(matches) > 1:
            return _EpisodeVerification(
                None, f"TMDB 有多季共 {total} 集且包含第 {episode} 集，请补充季号。"
            )
        return (
            matches[0]
            if matches
            else _EpisodeVerification(
                None, f"TMDB 没有共 {total} 集且包含第 {episode} 集的季，请核对集号与全季集数。"
            )
        )

    def identify_by_provider_id(
        self,
        recognition: RecognitionResult,
        provider_id: str,
        media_type: MediaType,
        policy: MetadataPolicy,
        *,
        force_refresh: bool = False,
        parsed: ParseResult | None = None,
        missing_identity_is_mismatch: bool = False,
        from_directory: bool = False,
    ) -> MetadataIdentificationResult:
        if recognition.recognition_type is None:
            raise ValueError("metadata identification requires a resolved recognition type")
        if not policy.enabled or not policy.allows_media_type(media_type):
            raise ValueError("MetadataPolicy query type does not permit the selected identity")
        try:
            provider = self._resolve_provider(policy.provider_id)
            if media_type is MediaType.MOVIE:
                identity = provider.get_movie(provider_id, policy, force_refresh=force_refresh)
            else:
                identity = provider.get_tv(provider_id, policy, force_refresh=force_refresh)
            if from_directory and (
                identity.provider_id != provider_id or identity.media_type != media_type
            ):
                raise MetadataError(
                    MetadataErrorCode.MALFORMED_RESPONSE, "Provider returned a different work"
                )
            identity = replace(
                identity,
                confidence=100,
                matched_by="directory_tmdb_id" if from_directory else "manual_provider_id",
                recognition_type_id=recognition.recognition_type.type_id,
            )
            result = MetadataIdentificationResult(
                MetadataIdentificationStatus.MATCHED,
                recognition.recognition_type,
                identity,
                query=provider_id,
                lookup_media_type=media_type,
            )
            if parsed is not None and media_type is MediaType.TV:
                return self._verify_confirmed_tv(
                    result, provider, parsed, policy, force_refresh, None, expected_id=provider_id
                )
            return result
        except MetadataError as error:
            if error.code is MetadataErrorCode.NOT_FOUND and missing_identity_is_mismatch:
                reason = (
                    f"Provider {media_type.value} identity {provider_id!r} was not found; "
                    "enter another identity or correct the search"
                )
                return MetadataIdentificationResult(
                    MetadataIdentificationStatus.METADATA_MISMATCH,
                    recognition.recognition_type,
                    match=CandidateMatchResult(CandidateMatchStatus.NOT_FOUND, reasons=(reason,)),
                    query=provider_id,
                    lookup_media_type=media_type,
                )
            return MetadataIdentificationResult(
                MetadataIdentificationStatus.PROVIDER_ERROR,
                recognition.recognition_type,
                query=provider_id,
                error=error,
                lookup_media_type=media_type,
            )

    @staticmethod
    def _verify_confirmed_tv(
        result, provider, parsed, policy, force_refresh, consume_request, *, expected_id
    ):
        identity = result.identity
        if (
            identity.provider != policy.provider_id
            or identity.provider_id != expected_id
            or identity.media_type is not MediaType.TV
        ):
            raise MetadataError(
                MetadataErrorCode.MALFORMED_RESPONSE, "Provider returned a different work"
            )
        candidates = _has_number_candidates(parsed, policy)
        # Preserve ordinary explicit single-episode correction if the chosen work
        # doesn't validate. A tentative number or incomplete multi-episode file
        # is a numbering finding after the work has already been confirmed.
        retain_work = candidates or (policy.provider_id == "tmdb" and len(parsed.episodes) > 1)
        try:
            if candidates:
                verification = _verify_number_candidates(
                    provider, identity, parsed, policy, force_refresh, consume_request
                )
            elif not parsed.episodes:
                verification = _EpisodeVerification(_work_only(identity), None)
            else:
                season_number = parsed.season if parsed.season is not None else 1
                verification = _lookup_season(
                    provider,
                    identity,
                    policy,
                    season_number,
                    parsed.episodes,
                    force_refresh,
                    consume_request,
                    localized=retain_work,
                )
        except MetadataError as error:
            if not retain_work:
                raise
            return replace(
                result,
                status=MetadataIdentificationStatus.PROVIDER_ERROR,
                identity=_work_only(identity),
                error=error,
            )
        if verification.identity is None and not retain_work:
            match = result.match or CandidateMatchResult(CandidateMatchStatus.NOT_FOUND)
            return replace(
                result,
                status=MetadataIdentificationStatus.METADATA_MISMATCH,
                identity=None,
                match=replace(match, reasons=(*match.reasons, verification.reason)),
            )
        return _with_episode_verification(result, verification)


def _with_episode_verification(result, verification):
    if verification.identity is not None:
        return replace(result, identity=verification.identity)
    return replace(
        result,
        identity=_work_only(result.identity),
        episode_issue=verification.reason,
        match=replace(
            result.match or CandidateMatchResult(CandidateMatchStatus.MATCHED),
            reasons=(verification.reason, *(result.match.reasons if result.match else ())),
        ),
    )


def _has_number_candidates(parsed: ParseResult, policy: MetadataPolicy) -> bool:
    return policy.provider_id == "tmdb" and (
        parsed.episode_candidate is not None or parsed.work_season_candidate is not None
    )


def _work_only(identity: MediaIdentity) -> MediaIdentity:
    return replace(
        identity, season=None, episode=None, episodes=(), episode_title=None, episode_metadata=()
    )


def _season_evidence_conflict(parsed: ParseResult, work_season: int | None) -> str | None:
    sources = {
        EvidenceSource.FILENAME: "文件名",
        EvidenceSource.NFO: "同名 NFO",
        EvidenceSource.SEASON_DIRECTORY: "独立季目录",
    }
    claims = {
        sources[item.source]: int(item.value)
        for item in parsed.evidence
        if item.field == "season" and item.source in sources
    }
    if work_season is not None:
        claims["作品目录"] = work_season
    if len(set(claims.values())) > 1:
        first, number = next(iter(claims.items()))
        other, different = next(
            (source, value) for source, value in claims.items() if value != number
        )
        return f"{first}标注第 {number} 季，{other}标注第 {different} 季；请核对季号。"
    return None


def _candidate_season_hint(
    parsed: ParseResult, identity: MediaIdentity
) -> tuple[str | None, int | None]:
    hint = parsed.work_season_candidate
    work_season = hint.season if hint and _matches_work_titles(identity, (hint.title,)) else None
    return _season_evidence_conflict(parsed, work_season), work_season


def _verify_number_candidates(
    provider: MetadataProvider,
    identity: MediaIdentity,
    parsed: ParseResult,
    policy: MetadataPolicy,
    force_refresh: bool,
    consume_request: Callable[[], None] | None,
) -> _EpisodeVerification:
    """Use weak numbering only after the work is independently confirmed."""
    conflict, work_season = _candidate_season_hint(parsed, identity)
    if conflict:
        return _EpisodeVerification(None, conflict)
    candidate = parsed.episode_candidate
    episodes = parsed.episodes or ((candidate,) if candidate is not None else ())
    season = parsed.season if parsed.season is not None else work_season
    if not episodes:
        return _EpisodeVerification(
            None,
            f"已识别第 {season} 季，缺少集号。"
            if season is not None
            else "缺少可核对的季号和集号。",
        )
    numbers = identity.season_numbers
    if season is None:
        regular = tuple(number for number in numbers or () if number > 0)
        if len(regular) != 1:
            label = _format_episodes(episodes)
            if len(regular) > 1:
                reason = f"该剧有多季，第 {label} 集的编号不能确定属于哪一季；请补充季号。"
            else:
                reason = f"无法从 TMDB 确定唯一常规季；请补充第 {label} 集的季号。"
            return _EpisodeVerification(None, reason)
        season = regular[0]
    if numbers is not None and season not in numbers:
        return _EpisodeVerification(None, f"TMDB 未列出第 {season} 季；请核对季号。")
    return _lookup_season(
        provider,
        identity,
        policy,
        season,
        episodes,
        force_refresh,
        consume_request,
        weak_evidence=True,
    )


def _lookup_season(
    provider,
    identity,
    policy,
    number,
    episodes,
    force_refresh,
    consume_request,
    *,
    weak_evidence=False,
    localized=False,
):
    if consume_request is not None:
        consume_request()
    elif weak_evidence and policy.max_provider_requests < 2:
        raise MetadataError(MetadataErrorCode.INVALID_REQUEST, "season lookup budget exhausted")
    try:
        listed = provider.get_season(
            identity.provider_id, number, policy, force_refresh=force_refresh
        )
    except MetadataError as error:
        if error.code is MetadataErrorCode.NOT_FOUND:
            reason = (
                f"TMDB 找不到第 {number} 季；请核对季号。"
                if localized or weak_evidence
                else _season_not_found_reason(identity, number)
            )
            return _EpisodeVerification(None, reason)
        raise
    if weak_evidence:
        available = {item.episode for item in listed.episode_metadata}
        if (
            listed.provider != identity.provider
            or listed.provider_id != identity.provider_id
            or listed.media_type is not MediaType.TV
            or listed.season != number
            or len(available) != len(listed.episode_metadata)
            or any(type(value) is not int or value < 0 for value in available)
        ):
            raise MetadataError(MetadataErrorCode.MALFORMED_RESPONSE, "Invalid season details")
    return _verified_season(
        identity, listed, number, episodes, localized=localized or weak_evidence
    )


def _verified_season(identity, season, season_number, episodes, *, localized=False):
    available = {item.episode: item for item in season.episode_metadata}
    missing = tuple(number for number in episodes if number not in available)
    if missing:
        reason = (
            f"TMDB 第 {season_number} 季缺少第 {_format_episodes(missing)} 集；请核对集号。"
            if localized
            else _episode_missing_reason(identity, season_number, missing)
        )
        return _EpisodeVerification(None, reason)
    selected = tuple(available[number] for number in episodes)
    return _EpisodeVerification(
        replace(
            identity,
            season=season_number,
            episode=episodes[0],
            episodes=episodes,
            episode_title=selected[0].title,
            episode_metadata=selected,
        ),
        None,
    )


def _matches_work_titles(identity, titles: tuple[str, ...]) -> bool:
    aliases = {
        _normalize_title(variant)
        for title in (
            identity.title,
            identity.original_title,
            *identity.alternative_titles,
            *identity.translated_titles,
        )
        if title
        for variant in _title_variants(title)
    } - {""}
    return all(
        any(_normalize_title(variant) in aliases for variant in _title_variants(title))
        for title in titles
    )


@dataclass(frozen=True)
class _EpisodeVerification:
    identity: object | None
    reason: str | None


def _candidate_label(candidate) -> str:
    year = f" ({candidate.year})" if getattr(candidate, "year", None) is not None else ""
    return f"{candidate.title!r}{year}"


def _format_episodes(values) -> str:
    ordered = sorted(dict.fromkeys(values))
    if not ordered:
        return ""
    ranges: list[str] = []
    start = previous = ordered[0]
    for number in ordered[1:]:
        if number == previous + 1:
            previous = number
            continue
        ranges.append(str(start) if start == previous else f"{start}-{previous}")
        start = previous = number
    ranges.append(str(start) if start == previous else f"{start}-{previous}")
    return ", ".join(ranges)


def _season_not_found_reason(candidate, season: int) -> str:
    return f"Season {season} is not available for {_candidate_label(candidate)}"


def _episode_missing_reason(candidate, season: int, missing) -> str:
    return (
        f"Season {season} for {_candidate_label(candidate)} is missing "
        f"episode(s) {_format_episodes(missing)}"
    )


def _season_verified_reason(candidate, season: int, episodes) -> str:
    return (
        f"Season {season} episodes {_format_episodes(episodes)} verified on "
        f"{_candidate_label(candidate)}"
    )


def _season_unvalidated_reason(candidate, season: int) -> str:
    return (
        f"Season {season} for {_candidate_label(candidate)} was not verified within "
        "the Provider request budget"
    )


def _identity_budget_reason(candidate, season: int) -> str:
    return (
        f"Season {season} for {_candidate_label(candidate)} is verified, but the work "
        "details were not fetched within the Provider request budget; select the "
        "candidate to continue"
    )


def _below_automatic_threshold_reason(score: float, automatic_threshold: float) -> str:
    return (
        f"Verified candidate final score {score:.1f} is below the automatic threshold "
        f"{automatic_threshold:.1f}; operator selection is required"
    )


def _season_verified_ceiling(score: CandidateScore) -> float:
    """The best final score the bounded season/episode evidence can produce.

    A candidate whose base title score is below the confirmation threshold is
    still worth the season check when the bounded season evidence could reach
    it; the final score then decides between adoption and operator selection.
    """
    return round(min(100.0, score.total_score + SEASON_VERIFICATION_SCORE), 3)


def _season_verified_score(score: CandidateScore, reason: str) -> CandidateScore:
    """The bounded final score once the required season/episodes are verified."""
    total = _season_verified_ceiling(score)
    return replace(
        score,
        total_score=total,
        components=tuple(score.components)
        + (ScoreComponent("season_episodes", round(total - score.total_score, 3), reason),),
    )


def _expected_media_type(policy: MetadataPolicy) -> MediaType | None:
    if policy.query_type is MediaQueryType.MOVIE:
        return MediaType.MOVIE
    if policy.query_type is MediaQueryType.TV:
        return MediaType.TV
    return None


def inferred_lookup_media_type(policy: MetadataPolicy, parsed: ParseResult) -> MediaType:
    if policy.query_type is MediaQueryType.AUTO and (
        parsed.title_from_directory or parsed.episode_candidate is not None
    ):
        if parsed.nfo_media_type is NfoMediaType.MOVIE:
            return MediaType.MOVIE
        if parsed.nfo_media_type in {NfoMediaType.TVSHOW, NfoMediaType.EPISODE}:
            return MediaType.TV
    return _expected_media_type(policy) or (
        MediaType.TV if parsed.season is not None or parsed.episodes else MediaType.MOVIE
    )


def _normalize_title(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold()
    return " ".join(re.findall(r"\w+", value, flags=re.UNICODE))


def _similarity(left: str, right: str) -> float:
    left_normalized, right_normalized = _normalize_title(left), _normalize_title(right)
    if not left_normalized or not right_normalized:
        return 0.0
    if left_normalized == right_normalized:
        return 1.0
    sequence = SequenceMatcher(None, left_normalized, right_normalized).ratio()
    left_tokens, right_tokens = set(left_normalized.split()), set(right_normalized.split())
    token = len(left_tokens & right_tokens) / len(left_tokens | right_tokens)
    return max(sequence, token)


def _provider_id_key(value: str) -> tuple[int, int | str]:
    return (0, int(value)) if value.isdigit() else (1, value)
