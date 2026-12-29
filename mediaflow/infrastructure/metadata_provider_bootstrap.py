from __future__ import annotations

import os
from collections.abc import Callable, Iterable, Mapping
from threading import Lock

from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.domain.metadata import MetadataError, MetadataErrorCode, MetadataProvider
from mediaflow.infrastructure.javinfo import (
    JAVINFO_CATALOGS,
    JavinfoConfig,
    JavinfoProvider,
    JavinfoSession,
)
from mediaflow.infrastructure.tmdb import TMDBClient, TMDBConfig, TMDBProvider


class MetadataProviderBootstrapError(RuntimeError):
    """A secret-free, operator-actionable Provider bootstrap failure."""

    def __init__(self, category: str, message: str, next_action: str) -> None:
        super().__init__(message)
        self.category = category
        self.message = message
        self.next_action = next_action


class LazyMetadataProviderRegistryFactory:
    """Reuse each successfully bootstrapped Provider for this service lifetime."""

    def __init__(
        self,
        builder: Callable[[Iterable[str]], MetadataProviderRegistry] | None = None,
    ) -> None:
        self._builder = builder or metadata_provider_registry_from_environment
        self._use_shared_javinfo = self._builder is metadata_provider_registry_from_environment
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
                # The catalog views share one key, connection limit and credit cooldown.
                if self._use_shared_javinfo and any(key in JAVINFO_CATALOGS for key in missing):
                    missing = _requested_provider_ids((*missing, *JAVINFO_CATALOGS))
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
) -> MetadataProviderRegistry:
    """Build only requested production Providers; credentials remain environment-only."""

    requested = _requested_provider_ids(provider_ids)
    _validate_supported_provider_ids(requested)
    source = os.environ if environ is None else environ
    providers = []
    javinfo_session = None
    for provider_id in requested:
        names = metadata_provider_secret_env_fields(provider_id)
        token = next((source.get(name) for name in names if source.get(name)), None)
        name = "TMDB" if provider_id == "tmdb" else "javinfo"
        if not token:
            raise MetadataProviderBootstrapError(
                "missing_credential",
                f"The {name} credential required by the effective MetadataPolicy is unavailable.",
                f"set {names[0]} in the service environment, restart the service, and explicitly "
                "rerun the live Metadata test",
            )
        try:
            if provider_id == "tmdb":
                provider = TMDBProvider(TMDBClient(TMDBConfig(token)))
            else:
                if javinfo_session is None:
                    javinfo_session = JavinfoSession(JavinfoConfig(token))
                provider = JavinfoProvider(javinfo_session, provider_id)
        except (RuntimeError, ValueError) as error:
            raise MetadataProviderBootstrapError(
                "provider_not_configured",
                f"The {name} Provider could not be constructed by this service.",
                f"install/configure the {name} Provider dependency, restart the service, and "
                "explicitly rerun the live Metadata test",
            ) from error
        providers.append(provider)
    return MetadataProviderRegistry(tuple(providers))
