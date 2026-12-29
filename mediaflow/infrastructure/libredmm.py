"""LibreDMM v1 catalog lookup and its explicitly selected javinfo fallback."""

from __future__ import annotations

import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

from mediaflow.application.metadata import MetadataCache, MetadataCacheKey
from mediaflow.domain.catalog_number import normalize_catalog_number
from mediaflow.domain.metadata import (
    CatalogChoiceRequired,
    MediaCandidate,
    MediaIdentity,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    MetadataPolicy,
    ProviderCapabilities,
)
from mediaflow.domain.parser import ParseResult
from mediaflow.infrastructure.javinfo import JavinfoProvider
from mediaflow.infrastructure.tmdb import HTTPResponse, HTTPTransport, HttpxTransport

LIBREDMM_PROVIDER_ID = "libredmm"
LIBREDMM_FALLBACK_ID = "libredmm-javinfo"
LIBREDMM_BASE_URL_ENV = "LIBREDMM_BASE_URL"
_DEFAULT_ORIGIN = "https://www.libredmm.com"
_NOT_FOUND = object()


@dataclass(frozen=True)
class LibreDmmConfig:
    base_url: str = field(default=_DEFAULT_ORIGIN, repr=False)
    proxy: str | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        url = self.base_url.rstrip("/")
        parsed = urlsplit(url)
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username is not None
            or parsed.path
            or parsed.port == 0
            or not re.fullmatch(r"https://[a-zA-Z0-9.\-:\[\]]+", url, re.ASCII)
        ):
            raise ValueError("LibreDMM requires an HTTPS origin")
        object.__setattr__(self, "base_url", url)


class LibreDmmSession:
    def __init__(
        self,
        config: LibreDmmConfig,
        transport: HTTPTransport | None = None,
        *,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        self._origin = config.base_url
        self._transport = transport or HttpxTransport(config, provider_name="LibreDMM")
        self._cache = MetadataCache(max_entries=1024)
        self._sleep = sleeper
        # The same session serves both presets. Serializing lookups also avoids
        # sending duplicate concurrent work to a station that may enqueue it.
        self._lock = threading.Lock()
        self._rate_limit_until = 0.0

    def lookup(
        self, identifier: str, policy: MetadataPolicy, *, force_refresh: bool, request_limit: int
    ) -> MediaIdentity | tuple[MediaCandidate, ...] | None:
        key = MetadataCacheKey(LIBREDMM_PROVIDER_ID, "movie", (("id", identifier),))
        with self._lock:
            if force_refresh:
                self._cache.invalidate(key)
            cached = self._cache.get(key)
            if cached is _NOT_FOUND:
                return None
            if cached is not None:
                return cached
            document = self._get(identifier, policy, request_limit)
            if document is None:
                self._cache.put(key, _NOT_FOUND, policy.cache_policy.negative_ttl)
                return None
            match = _parse_match(identifier, document)
            self._cache.put(key, match, policy.cache_policy.details_ttl)
            return match

    def _get(self, identifier: str, policy: MetadataPolicy, request_limit: int) -> dict | None:
        attempts = min(3, request_limit, policy.retry_policy.retry_count + 1)
        for attempt in range(attempts):
            if time.monotonic() < self._rate_limit_until:
                raise _error(MetadataErrorCode.RATE_LIMITED, "LibreDMM rate limit reached")
            try:
                response = self._transport.request(
                    "GET",
                    f"{self._origin}/api/v1/movies/{identifier}",
                    params={},
                    headers={"Accept": "application/json"},
                    timeout=(min(5, policy.timeout), policy.timeout),
                    max_response_bytes=512 * 1024,
                )
            except TimeoutError:
                raise _error(MetadataErrorCode.TIMEOUT, "LibreDMM request timed out") from None
            except OSError:
                raise _error(
                    MetadataErrorCode.CONNECTION_FAILED, "LibreDMM connection failed"
                ) from None
            except MetadataError as error:
                raise _error(error.code, str(error)) from None

            status = response.status_code
            if status == 202:
                delay = _retry_after(response)
                if delay is None:
                    delay = 1.5
                if attempt + 1 == attempts or delay > policy.retry_policy.max_delay:
                    raise _error(
                        MetadataErrorCode.CATALOG_PENDING,
                        "LibreDMM is still processing the number; try again later",
                    )
                self._sleep(delay)
            elif status == 200:
                document = _json_object(response)
                if document.get("err"):
                    raise _malformed()
                return document
            elif status == 404:
                document = _json_object(response)
                if (
                    "movie" not in document
                    and "works" not in document
                    and document.get("status") == 404
                    and isinstance(detail := document.get("detail"), str)
                    and detail.strip().rstrip(".").casefold() == "movie not found"
                ):
                    return None
                # A missing route on a custom host is not a miss for this number.
                raise _malformed()
            elif status == 429:
                delay = _retry_after(response)
                self._rate_limit_until = time.monotonic() + (delay if delay is not None else 5)
                raise _error(MetadataErrorCode.RATE_LIMITED, "LibreDMM rate limit reached")
            elif status in (401, 403):
                raise _error(MetadataErrorCode.PERMISSION_DENIED, "LibreDMM refused the request")
            else:
                raise _error(MetadataErrorCode.PROVIDER_UNAVAILABLE, "LibreDMM is unavailable")
        raise AssertionError("LibreDMM requires at least one allowed request")


class LibreDmmProvider:
    capabilities = ProviderCapabilities(can_search_movie=True, exact_movie_catalog=True)

    def __init__(self, session: LibreDmmSession, fallback: JavinfoProvider | None = None) -> None:
        self.provider_id = LIBREDMM_FALLBACK_ID if fallback else LIBREDMM_PROVIDER_ID
        self._session = session
        self._fallback = fallback
        # LibreDMM has no verified, non-work connectivity endpoint. A test on
        # the combined preset can only verify the javinfo backup credential.
        self.probe_connection = fallback.probe_connection if fallback else None

    def accepts_catalog_number(self, number: str) -> bool:
        return normalize_catalog_number(number) is not None

    def get_movie(
        self, provider_id: str, policy: MetadataPolicy | None = None, *, force_refresh: bool = False
    ) -> MediaIdentity:
        identifier = _lookup_id(provider_id)
        if identifier is None:
            raise _error(MetadataErrorCode.INVALID_REQUEST, "enter one exact catalog number")
        policy = policy or MetadataPolicy(self.provider_id, self.provider_id)
        use_fallback = (
            self._fallback is not None
            and "~" not in identifier
            and policy.max_provider_requests >= 2
        )
        result = self._session.lookup(
            identifier,
            policy,
            force_refresh=force_refresh,
            request_limit=policy.max_provider_requests - int(use_fallback),
        )
        if result is None:
            if use_fallback and self._fallback is not None:
                # One reserved request preserves the whole-policy request budget.
                single = replace(policy, retry_policy=replace(policy.retry_policy, retry_count=0))
                result = self._fallback.get_movie(identifier, single, force_refresh=force_refresh)
            else:
                raise _error(MetadataErrorCode.NOT_FOUND, "LibreDMM did not find the number")
        if isinstance(result, tuple):
            raise CatalogChoiceRequired(
                tuple(
                    replace(item, provider=self.provider_id)
                    for item in result[: policy.max_candidates]
                )
            )
        return replace(result, provider=self.provider_id)

    def search_movie(
        self,
        query: ParseResult,
        policy: MetadataPolicy | None = None,
        *,
        force_refresh: bool = False,
    ) -> tuple[MediaCandidate, ...]:
        if normalize_catalog_number(query.title_candidate) is None:
            return ()
        try:
            identity = self.get_movie(query.title_candidate, policy, force_refresh=force_refresh)
        except CatalogChoiceRequired as choice:
            candidates = choice.candidates
        except MetadataError as error:
            if error.code is not MetadataErrorCode.NOT_FOUND:
                raise
            return ()
        else:
            candidates = (
                MediaCandidate(
                    identity.provider,
                    identity.provider_id,
                    identity.media_type,
                    identity.title,
                    year=identity.year,
                    genres=identity.genres,
                    canonical_release_date=identity.canonical_release_date,
                ),
            )
        return tuple(item for item in candidates if query.year is None or query.year == item.year)

    def search_tv(self, *args, **kwargs) -> tuple[MediaCandidate, ...]:
        raise _error(MetadataErrorCode.UNSUPPORTED_OPERATION, "LibreDMM does not look up TV")

    get_tv = get_season = get_episode = search_tv

    def find_by_external_id(self, *args, **kwargs) -> tuple[MediaCandidate, ...]:
        return ()


def _lookup_id(value: str) -> str | None:
    base, mark, anchor = value.strip().partition("~")
    number = normalize_catalog_number(base)
    if number is None:
        return None
    if not mark:
        return number
    return f"{number}~{anchor}" if re.fullmatch(r"[0-9]{1,12}", anchor) else None


def _parse_match(identifier: str, document: dict) -> MediaIdentity | tuple[MediaCandidate, ...]:
    number, _, anchor = identifier.partition("~")
    if works := document.get("works"):
        if anchor or not isinstance(works, list):
            raise _malformed()
        candidates = {}
        for work in works[:100]:
            if not isinstance(work, dict):
                raise _malformed()
            code = _returned_id(work.get("code"))
            if code is None or not code.startswith(number + "~"):
                continue
            base = work.get("base_code")
            if base is not None and _returned_id(base) != number:
                continue
            release = _release_date(work.get("release_date"))
            candidates.setdefault(
                code,
                MediaCandidate(
                    LIBREDMM_PROVIDER_ID,
                    code,
                    MediaType.MOVIE,
                    _text(work.get("title")) or code,
                    year=int(release[:4]) if release else None,
                    canonical_release_date=release,
                ),
            )
        if not candidates:
            raise _malformed()
        return tuple(candidates.values())

    movie = document.get("movie")
    if not isinstance(movie, dict):
        raise _malformed()
    code = _returned_id(movie.get("code"))
    base = movie.get("base_code")
    if (
        code is None
        or code.partition("~")[0] != number
        or (base is not None and _returned_id(base) != number)
        or (anchor and identifier not in (code, _returned_id(movie.get("pseudo_code"))))
    ):
        raise _malformed()
    release = _release_date(movie.get("release_date"))
    genres = movie.get("genres")
    return MediaIdentity(
        LIBREDMM_PROVIDER_ID,
        identifier,
        MediaType.MOVIE,
        _text(movie.get("title")) or identifier,
        genres=tuple(
            dict.fromkeys(
                label
                for item in genres[:32]
                if isinstance(item, dict) and (label := _text(item.get("name"), 100))
            )
        )
        if isinstance(genres, list)
        else (),
        year=int(release[:4]) if release else None,
        release_date=release,
        canonical_release_date=release,
        source_catalog=LIBREDMM_PROVIDER_ID,
    )


def _returned_id(value: object) -> str | None:
    return _lookup_id(value) if isinstance(value, str) else None


def _text(value: object, length: int = 300) -> str | None:
    return (" ".join(value.split())[:length] or None) if isinstance(value, str) else None


def _release_date(value: object) -> str | None:
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value).date().isoformat()
        except ValueError:
            pass
    return None


def _retry_after(response: HTTPResponse) -> float | None:
    value = response.headers.get("Retry-After")
    if not value:
        return None
    if re.fullmatch(r"[0-9]{1,9}", value):
        return float(value)
    try:
        when = parsedate_to_datetime(value)
        if when.tzinfo is None:
            when = when.replace(tzinfo=UTC)
        return max(0, (when - datetime.now(UTC)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return None


def _json_object(response: HTTPResponse) -> dict:
    try:
        document = response.json()
    except (ValueError, UnicodeError, RecursionError):
        raise _malformed() from None
    if not isinstance(document, dict):
        raise _malformed()
    return document


def _error(code: MetadataErrorCode, message: str) -> MetadataError:
    return MetadataError(code, message, workflow_retryable=False)


def _malformed() -> MetadataError:
    return _error(
        MetadataErrorCode.MALFORMED_RESPONSE,
        "the configured LibreDMM station did not return verifiable v1 catalog metadata",
    )
