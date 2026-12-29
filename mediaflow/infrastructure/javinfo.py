from __future__ import annotations

import math
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any

from mediaflow.application.metadata import MetadataCache, MetadataCacheKey
from mediaflow.domain.catalog_number import normalize_catalog_number
from mediaflow.domain.metadata import (
    MediaCandidate,
    MediaIdentity,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    MetadataPolicy,
    ProviderCapabilities,
)
from mediaflow.domain.parser import ParseResult
from mediaflow.infrastructure.tmdb import HTTPTransport, HttpxTransport

JAVINFO_PROVIDER_ID = "javinfo"
_NORMAL_CATALOGS = ("fanza", "javbus", "javdb")
_FC2_CATALOGS = ("javdb", "javarch")
JAVINFO_CATALOGS = {
    JAVINFO_PROVIDER_ID: ("fanza",),
    "javinfo-javbus": ("javbus",),
    "javinfo-javdb": ("javdb",),
    "javinfo-javarch": ("javarch",),
    "javinfo-multi": (*_NORMAL_CATALOGS, "javarch"),
}
_API_URL = "https://api.javinfo.dev"
_NOT_FOUND = object()
_HTTP_ERRORS = {
    400: (MetadataErrorCode.INVALID_REQUEST, "javinfo rejected the request"),
    401: (MetadataErrorCode.AUTHENTICATION_FAILED, "javinfo rejected its API key"),
    402: (MetadataErrorCode.BILLING_REQUIRED, "javinfo account credit is insufficient"),
    403: (MetadataErrorCode.PERMISSION_DENIED, "javinfo did not allow the request"),
    404: (MetadataErrorCode.NOT_FOUND, "javinfo did not find the catalog number"),
    429: (MetadataErrorCode.RATE_LIMITED, "javinfo rate limit reached"),
}
_UNAVAILABLE = (MetadataErrorCode.PROVIDER_UNAVAILABLE, "javinfo is unavailable")


@dataclass(frozen=True)
class JavinfoConfig:
    api_key: str = field(repr=False)
    proxy: str | None = field(default=None, repr=False)


class JavinfoSession:
    """Account-wide request limits and a cache shared by the pinned catalog adapters."""

    def __init__(
        self,
        config: JavinfoConfig,
        transport: HTTPTransport | None = None,
        *,
        cache: MetadataCache | None = None,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        self._transport = transport or HttpxTransport(config, provider_name="javinfo")
        self._headers = {"x-javinfo-key": config.api_key, "Accept": "application/json"}
        self._cache = cache or MetadataCache(max_entries=1024)
        self._semaphore = threading.BoundedSemaphore(4)
        self._sleep = sleeper
        self._credit_check_after = 0.0

    def get(self, path: str, params: dict[str, str], policy: MetadataPolicy) -> dict[str, Any]:
        retry = policy.retry_policy
        for attempt in range(retry.retry_count + 1):
            try:
                with self._semaphore:
                    if path == "/movie" and time.monotonic() < self._credit_check_after:
                        raise _request_error(402)
                    response = self._transport.request(
                        "GET",
                        _API_URL + path,
                        params=params,
                        headers=self._headers,
                        timeout=(min(5, policy.timeout), policy.timeout),
                        max_response_bytes=512 * 1024,
                    )
                    if response.status_code == 402:
                        # Stop a single batch from repeatedly hitting an empty account.
                        self._credit_check_after = time.monotonic() + 60
            except TimeoutError:
                # A response lost after a billable lookup is not replayed automatically.
                raise MetadataError(
                    MetadataErrorCode.TIMEOUT, "javinfo request timed out", workflow_retryable=False
                ) from None
            except OSError:
                raise MetadataError(
                    MetadataErrorCode.CONNECTION_FAILED,
                    "javinfo connection failed",
                    workflow_retryable=False,
                ) from None
            status = response.status_code
            if status == 200:
                try:
                    document = response.json()
                except (ValueError, UnicodeError, RecursionError):
                    raise _malformed() from None
                if not isinstance(document, dict):
                    raise _malformed()
                return document
            if attempt == retry.retry_count or status not in {429, 500, 502, 503, 504}:
                raise _request_error(status)
            delay = min(retry.max_delay, retry.base_delay * 2**attempt)
            retry_after = response.headers.get("Retry-After", None)
            if retry_after is not None:
                try:
                    seconds = float(retry_after)
                except ValueError:
                    seconds = retry.max_delay + 1
                if not math.isfinite(seconds) or seconds > retry.max_delay:
                    raise _request_error(status)
                delay = max(delay, seconds)
            self._sleep(delay)
        raise AssertionError("retry policy permits at least one request")

    @property
    def cache(self) -> MetadataCache:
        return self._cache


class JavinfoProvider:
    capabilities = ProviderCapabilities(can_search_movie=True, exact_movie_catalog=True)

    def __init__(
        self,
        session: JavinfoSession,
        provider_id: str = JAVINFO_PROVIDER_ID,
    ) -> None:
        self.provider_id = provider_id
        self._catalogs = JAVINFO_CATALOGS[provider_id]
        self._session = session

    def accepts_catalog_number(self, number: str) -> bool:
        return bool(self._catalogs_for(number))

    def _catalogs_for(self, number: str) -> tuple[str, ...]:
        supported = _FC2_CATALOGS if number.startswith("FC2-PPV-") else _NORMAL_CATALOGS
        return tuple(catalog for catalog in self._catalogs if catalog in supported)

    def probe_connection(self, policy: MetadataPolicy) -> None:
        profile = self._session.get("/profile", {}, policy)
        if (
            type(profile.get("balance")) not in {int, float}
            or type(profile.get("rpm")) not in {int, float}
            or type(profile.get("hasPaid")) is not bool
        ):
            raise _malformed()

    def get_movie(
        self, provider_id: str, policy: MetadataPolicy | None = None, *, force_refresh: bool = False
    ) -> MediaIdentity:
        code = normalize_catalog_number(provider_id)
        if code is None:
            raise MetadataError(MetadataErrorCode.INVALID_REQUEST, "enter one catalog number")
        catalogs = self._catalogs_for(code)
        if not catalogs:
            raise MetadataError(MetadataErrorCode.NOT_FOUND, "catalog does not support this number")
        policy = policy or MetadataPolicy("javinfo-default", self.provider_id)
        language = "ja" if (policy.language or "").lower().split("-", 1)[0] == "ja" else "en"
        key = MetadataCacheKey(
            self.provider_id, "movie", (("catalog_number", code), ("language", language))
        )
        if not force_refresh:
            cached = self._session.cache.get(key)
            if cached is _NOT_FOUND:
                raise MetadataError(*_HTTP_ERRORS[404])
            if cached is not None:
                return cached
        else:
            self._session.cache.invalidate(key)
        try:
            document = self._session.get(
                "/movie", {"q": code, "providers": ",".join(catalogs)}, policy
            )
            result = document.get("result")
            source = document.get("source")
            if source not in catalogs or not isinstance(result, dict):
                raise _malformed()
            returned = result.get("dvdId")
            if not isinstance(returned, str) or normalize_catalog_number(returned) is None:
                raise _malformed()
            if normalize_catalog_number(returned) != code:
                raise MetadataError(*_HTTP_ERRORS[404])
        except MetadataError as error:
            if error.code is MetadataErrorCode.NOT_FOUND:
                self._session.cache.put(key, _NOT_FOUND, policy.cache_policy.negative_ttl)
            raise
        japanese, english = _text(result.get("titleJa")), _text(result.get("titleEn"))
        preferred = japanese if language == "ja" else english
        release_date = _release_date(result.get("releaseDate"))
        categories = result.get("categories")
        identity = MediaIdentity(
            self.provider_id,
            code,
            MediaType.MOVIE,
            preferred or japanese or english or code,
            original_title=japanese,
            translated_titles=(english,) if english and english != japanese else (),
            genres=tuple(
                dict.fromkeys(label for value in categories[:32] if (label := _text(value, 100)))
            )
            if isinstance(categories, list)
            else (),
            year=int(release_date[:4]) if release_date else None,
            release_date=release_date,
            canonical_release_date=release_date,
            source_catalog=source,
        )
        self._session.cache.put(key, identity, policy.cache_policy.details_ttl)
        return identity

    def search_movie(
        self,
        query: ParseResult,
        policy: MetadataPolicy | None = None,
        *,
        force_refresh: bool = False,
    ) -> tuple[MediaCandidate, ...]:
        code = normalize_catalog_number(query.title_candidate)
        if code is None:
            return ()
        try:
            identity = self.get_movie(code, policy, force_refresh=force_refresh)
        except MetadataError as error:
            if error.code is MetadataErrorCode.NOT_FOUND:
                return ()
            raise
        if query.year is not None and query.year != identity.year:
            return ()
        return (
            MediaCandidate(
                identity.provider,
                identity.provider_id,
                identity.media_type,
                identity.title,
                original_title=identity.original_title,
                year=identity.year,
                genres=identity.genres,
                canonical_release_date=identity.canonical_release_date,
            ),
        )

    def search_tv(self, *args: Any, **kwargs: Any) -> tuple[MediaCandidate, ...]:
        raise MetadataError(MetadataErrorCode.UNSUPPORTED_OPERATION, "javinfo does not look up TV")

    def get_tv(self, *args: Any, **kwargs: Any) -> MediaIdentity:
        raise MetadataError(MetadataErrorCode.UNSUPPORTED_OPERATION, "javinfo does not look up TV")

    get_season = get_episode = get_tv

    def find_by_external_id(self, *args: Any, **kwargs: Any) -> tuple[MediaCandidate, ...]:
        return ()


def _text(value: object, length: int = 300) -> str | None:
    return (" ".join(value.split())[:length] or None) if isinstance(value, str) else None


def _release_date(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = (
            date.fromisoformat(value) if len(value) == 10 else datetime.fromisoformat(value).date()
        )
    except ValueError:
        return None
    return parsed.isoformat()


def _request_error(status: int) -> MetadataError:
    return MetadataError(*_HTTP_ERRORS.get(status, _UNAVAILABLE), workflow_retryable=False)


def _malformed() -> MetadataError:
    return MetadataError(
        MetadataErrorCode.MALFORMED_RESPONSE, "javinfo returned malformed metadata"
    )
