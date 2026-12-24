"""Coordinate checked configuration publication with the API runtime binding."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import TypeVar

from mediaflow.domain.configuration_management import (
    ConfigurationActivationConflict,
    ConfigurationVersionConflict,
    ManagedConfigurationRevision,
)

PublishSuccessor = Callable[
    [Callable[[ManagedConfigurationRevision], None]], ManagedConfigurationRevision
]
BindingPreparationError = Callable[[ManagedConfigurationRevision], Exception]
Binding = TypeVar("Binding")


def publish_with_runtime_binding(
    publish: PublishSuccessor,
    *,
    lock: AbstractContextManager[object],
    refresh: Callable[[], object],
    prepare_binding: Callable[[ManagedConfigurationRevision], Binding],
    adopt_binding: Callable[[Binding], None],
    preparation_error: BindingPreparationError | None = None,
    refresh_on_conflict: bool = True,
) -> ManagedConfigurationRevision:
    """Prepare the successor before commit and adopt its binding under the shared lock."""

    prepared: list[Binding] = []

    def prepare(revision: ManagedConfigurationRevision) -> None:
        prepared.append(prepare_binding(revision))

    with lock:
        refresh()
        try:
            revision = publish(prepare)
        except (ConfigurationActivationConflict, ConfigurationVersionConflict):
            if refresh_on_conflict:
                refresh()
            raise
        if preparation_error is not None and len(prepared) != 1:
            raise preparation_error(revision)
        adopt_binding(prepared[0])
    return revision
