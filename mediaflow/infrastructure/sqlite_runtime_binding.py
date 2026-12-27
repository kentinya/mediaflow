"""Typed forwarding for the composed SQLite runtime ports."""

from __future__ import annotations

from collections.abc import Callable
from functools import wraps
from typing import Concatenate, ParamSpec, TypeVar

from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories

_P = ParamSpec("_P")
_C = TypeVar("_C")
_R = TypeVar("_R")


class SQLiteRuntimeBinding:
    _repositories: SQLiteRuntimeRepositories


def bind(
    method: Callable[Concatenate[_C, _P], _R],
    resolve: Callable[[SQLiteRuntimeRepositories], Callable[_P, _R]],
) -> Callable[Concatenate[SQLiteRuntimeBinding, _P], _R]:
    """Retain the public signature and dispatch through the typed component."""

    @wraps(method)
    def call(self: SQLiteRuntimeBinding, *args: _P.args, **kwargs: _P.kwargs) -> _R:
        return resolve(self._repositories)(*args, **kwargs)

    return call
