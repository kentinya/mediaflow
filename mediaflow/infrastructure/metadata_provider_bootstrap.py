from __future__ import annotations

import os
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from threading import Lock

from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.domain.metadata import MetadataError, MetadataErrorCode, MetadataProvider
from mediaflow.infrastructure.javinfo import (
    JAVINFO_CATALOGS,
    JavinfoConfig,
    JavinfoProvider,
    JavinfoSession,
)
from mediaflow.infrastructure.libredmm import (
    LIBREDMM_BASE_URL_ENV,
    LIBREDMM_FALLBACK_ID,
    LIBREDMM_PROVIDER_ID,
    LibreDmmConfig,
    LibreDmmProvider,
    LibreDmmSession,
)
from mediaflow.infrastructure.tmdb import TMDBClient, TMDBConfig, TMDBProvider


class MetadataProviderBootstrapError(RuntimeError):
    """A secret-free, operator-actionable Provider bootstrap failure."""

    def __init__(self, category: str, message: str, next_action: str) -> None:
        super().__init__(message)
        self.category = category
        self.message = message
        self.next_action = next_action


@dataclass
class _ProviderSessions:
    javinfo: JavinfoSession | None = None
    libredmm: LibreDmmSession | None = None


class LazyMetadataProviderRegistryFactory:
    """Reuse each successfully bootstrapped Provider for this service lifetime."""

    def __init__(
        self,
        builder: Callable[[Iterable[str]], MetadataProviderRegistry] | None = None,
    ) -> None:
        self._builder = builder or metadata_provider_registry_from_environment
        self._sessions = _ProviderSessions()
        self._providers: dict[str, MetadataProvider] = {}
        self._registries: dict[tuple[str, ...], MetadataProviderRegistry] = {}
        self._lock = Lock()

    def __call__(self, provider_ids: Iterable[str]) -> MetadataProviderRegistry:
        requested = _requested_provider_ids(provider_ids)
        _validate_supported_provider_ids(requested)
        if not requested:
            return MetadataProviderRegistry(())
        with self._lock:
            existing = self._registries.get(requested)
            if existing is not None:
                return existing
            missing = tuple(
                provider_id for provider_id in requested if provider_id not in self._providers
            )
            if missing:
                if self._builder is metadata_provider_registry_from_environment:
                    registry = self._builder(missing, _sessions=self._sessions)
                else:
                    registry = self._builder(missing)
                try:
                    constructed = {
                        provider_id: registry.resolve(provider_id) for provider_id in missing
                    }
                except LookupError as error:
                    raise MetadataProviderBootstrapError(
                        "provider_not_configured",
                        "The referenced Metadata Provider is not configured by this service.",
                        "configure the referenced Provider, then explicitly rerun the "
                        "live Metadata test",
                    ) from error
                self._providers.update(constructed)
            result = MetadataProviderRegistry(tuple(self._providers[key] for key in requested))
            self._registries[requested] = result
            return result

    def deferred(self, provider_ids: Iterable[str]) -> MetadataProviderRegistry:
        return _DeferredMetadataProviderRegistry(frozenset(provider_ids), self)


class _DeferredMetadataProviderRegistry(MetadataProviderRegistry):
    """A run's pinned Provider references; resolve credentials only for an actual item."""

    def __init__(
        self, allowed: frozenset[str], factory: LazyMetadataProviderRegistryFactory
    ) -> None:
        self._allowed = allowed
        self._factory = factory

    def resolve(self, provider_id: str) -> MetadataProvider:
        if provider_id not in self._allowed:
            raise LookupError("Metadata Provider is not referenced by the pinned configuration")
        try:
            return self._factory((provider_id,)).resolve(provider_id)
        except MetadataProviderBootstrapError as error:
            raise MetadataError(MetadataErrorCode.PROVIDER_UNAVAILABLE, error.message) from None


def _requested_provider_ids(provider_ids: Iterable[str]) -> tuple[str, ...]:
    return tuple(dict.fromkeys(provider_ids))


# The same reference authority drives bootstrap and the Rules credential projection.
TMDB_SECRET_ENV_FIELDS: tuple[str, ...] = ("TMDB_ACCESS_TOKEN", "TMDB_TOKEN")
_PROVIDER_SECRET_FIELDS = {
    "tmdb": TMDB_SECRET_ENV_FIELDS,
    **dict.fromkeys(JAVINFO_CATALOGS, ("JAVINFO_API_KEY",)),
    LIBREDMM_PROVIDER_ID: (),
    LIBREDMM_FALLBACK_ID: ("JAVINFO_API_KEY",),
}
SUPPORTED_METADATA_PROVIDER_IDS: frozenset[str] = frozenset(_PROVIDER_SECRET_FIELDS)


def metadata_provider_secret_env_fields(provider_id: str) -> tuple[str, ...]:
    return _PROVIDER_SECRET_FIELDS.get(provider_id, ())


def _validate_supported_provider_ids(requested: tuple[str, ...]) -> None:
    unsupported = tuple(
        provider_id
        for provider_id in requested
        if provider_id not in SUPPORTED_METADATA_PROVIDER_IDS
    )
    if unsupported:
        raise MetadataProviderBootstrapError(
            "provider_not_configured",
            "The referenced Metadata Provider is not configured by this service.",
            "configure the referenced Provider, then explicitly rerun the live Metadata test",
        )


def metadata_provider_registry_from_environment(
    provider_ids: Iterable[str],
    *,
    environ: Mapping[str, str] | None = None,
    _sessions: _ProviderSessions | None = None,
) -> MetadataProviderRegistry:
    """Build only requested production Providers; credentials remain environment-only."""

    requested = _requested_provider_ids(provider_ids)
    _validate_supported_provider_ids(requested)
    source = os.environ if environ is None else environ
    providers = []
    sessions = _sessions if _sessions is not None else _ProviderSessions()
    for provider_id in requested:
        names = metadata_provider_secret_env_fields(provider_id)
        token = next((source.get(name) for name in names if source.get(name)), None)
        name = "TMDB" if provider_id == "tmdb" else "javinfo"
        if names and not token:
            raise MetadataProviderBootstrapError(
                "missing_credential",
                f"The {name} credential required by the effective MetadataPolicy is unavailable.",
                f"set {names[0]} in the service environment, restart the service, and explicitly "
                "rerun the live Metadata test",
            )
        try:
            if provider_id == "tmdb":
                provider = TMDBProvider(TMDBClient(TMDBConfig(token)))
            elif provider_id in {LIBREDMM_PROVIDER_ID, LIBREDMM_FALLBACK_ID}:
                if sessions.libredmm is None:
                    try:
                        override = source.get(LIBREDMM_BASE_URL_ENV)
                        config = (
                            LibreDmmConfig(override) if override is not None else LibreDmmConfig()
                        )
                    except ValueError:
                        raise MetadataProviderBootstrapError(
                            "provider_not_configured",
                            "The configured LibreDMM station is not a valid HTTPS origin.",
                            f"correct {LIBREDMM_BASE_URL_ENV} in the service environment, "
                            "restart the service and test an exact number",
                        ) from None
                    sessions.libredmm = LibreDmmSession(config)
                fallback = None
                if provider_id == LIBREDMM_FALLBACK_ID:
                    if sessions.javinfo is None:
                        sessions.javinfo = JavinfoSession(JavinfoConfig(token))
                    fallback = JavinfoProvider(sessions.javinfo, "javinfo-multi")
                provider = LibreDmmProvider(sessions.libredmm, fallback)
            else:
                if sessions.javinfo is None:
                    sessions.javinfo = JavinfoSession(JavinfoConfig(token))
                provider = JavinfoProvider(sessions.javinfo, provider_id)
        except MetadataProviderBootstrapError:
            raise
        except (RuntimeError, ValueError):
            adapter = (
                "LibreDMM" if provider_id in {LIBREDMM_PROVIDER_ID, LIBREDMM_FALLBACK_ID} else name
            )
            raise MetadataProviderBootstrapError(
                "provider_not_configured",
                f"The {adapter} Provider could not be constructed by this service.",
                f"install/configure the {adapter} Provider dependency, restart the service, and "
                "explicitly rerun the live Metadata test",
            ) from None
        providers.append(provider)
    return MetadataProviderRegistry(tuple(providers))
