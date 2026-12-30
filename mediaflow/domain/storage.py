from __future__ import annotations

import re
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import BinaryIO, Protocol, TypeAlias

#: A path that begins like a Windows drive (``C:``) or a URI scheme followed by
#: a separator (``smb://``, ``file:/``) is never a Storage-relative path.
#: Ordinary names may contain ``:`` (``Movie: Title``).
_ABSOLUTE_OR_URI_PREFIX = re.compile(r"(?i)^[a-z][a-z0-9+.-]*:[/\\]")


def has_absolute_or_uri_prefix(value: object) -> bool:
    """Whether a relative path starts with a drive or URI prefix.

    A bare punctuation colon inside an ordinary filename or directory name is
    allowed and preserved exactly; only a prefix that a host could interpret as
    a different root is refused.
    """

    if not isinstance(value, str) or not value:
        return False
    if len(value) > 1 and value[1] == ":":
        return True
    return bool(_ABSOLUTE_OR_URI_PREFIX.match(value))


class StorageEntryType(StrEnum):
    FILE = "file"
    DIRECTORY = "directory"
    SYMLINK = "symlink"
    OTHER = "other"


class StorageErrorCode(StrEnum):
    NOT_FOUND = "not_found"
    PERMISSION_DENIED = "permission_denied"
    ALREADY_EXISTS = "already_exists"
    INVALID_PATH = "invalid_path"
    PATH_TRAVERSAL = "path_traversal"
    READ_ONLY = "read_only"
    UNSUPPORTED_OPERATION = "unsupported_operation"
    CONNECTION_FAILED = "connection_failed"
    CONNECTION_LOST = "connection_lost"
    AUTHENTICATION_FAILED = "authentication_failed"
    TIMEOUT = "timeout"
    RATE_LIMITED = "rate_limited"
    IO_ERROR = "io_error"
    UNKNOWN = "unknown"


class StorageError(Exception):
    def __init__(
        self,
        code: StorageErrorCode,
        operation: str,
        path: str,
        message: str,
        *,
        cause: BaseException | None = None,
        unverified_effect: bool = False,
        known_steps: tuple[str, ...] = (),
        mutation_stage: str | None = None,
        intermediate_path: str | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.operation = operation
        self.path = path
        self.cause = cause
        # The provider call ended without a definitive answer, so the mutation
        # may have taken effect and cannot be proved.  A caller must record the
        # unknown effect instead of probing or compensating for it with another
        # provider request.
        self.unverified_effect = unverified_effect
        # Durable evidence a multi-request provider mutation already
        # acknowledged before a later request failed: the completed steps and
        # the intermediate Storage-relative location its object may occupy.
        self.known_steps = known_steps
        self.mutation_stage = mutation_stage
        self.intermediate_path = intermediate_path


class StorageMutationNotApplied(StorageError):
    """The adapter confirmed that the requested mutation made no changes."""


class StorageMutationRefused(Exception):
    """A guard refused one native mutation before its request was sent.

    A multi-request provider mutation may have already acknowledged an earlier
    request of the same file.  ``known_steps`` and ``intermediate_path`` keep
    that evidence so the caller records it instead of probing or compensating
    with another native request.
    """

    def __init__(
        self,
        stage: str,
        cause: BaseException | None = None,
        *,
        known_steps: tuple[str, ...] = (),
        intermediate_path: str | None = None,
    ) -> None:
        super().__init__(f"Storage mutation refused before {stage}")
        self.stage = stage
        self.cause = cause
        self.known_steps = known_steps
        self.intermediate_path = intermediate_path


@dataclass(frozen=True)
class StorageCapabilities:
    can_move: bool = False
    can_copy: bool = False
    can_delete: bool = False
    can_hard_link: bool = False
    can_soft_link: bool = False


StorageMutationGuard = Callable[[str], None]
_MUTATION_GUARDS: ContextVar[tuple[StorageMutationGuard, ...]] = ContextVar(
    "storage_mutation_guards", default=()
)


@contextmanager
def storage_mutation_guard(guard: StorageMutationGuard) -> Iterator[None]:
    """Install one live check for every native request inside this scope."""

    token = _MUTATION_GUARDS.set((*_MUTATION_GUARDS.get(), guard))
    try:
        yield
    finally:
        _MUTATION_GUARDS.reset(token)


def check_storage_mutation_guard(stage: str) -> None:
    """Run every installed guard immediately before one native request."""

    for guard in _MUTATION_GUARDS.get():
        guard(stage)


@dataclass(frozen=True)
class StorageEntry:
    name: str
    path: str
    entry_type: StorageEntryType
    size: int
    modified_at: datetime
    # Optional provider validator.  It is metadata-only and lets a provider distinguish
    # same-size/same-mtime replacement without requiring the Scanner to read file contents.
    fingerprint: str | None = None

    @property
    def exists(self) -> bool:
        return True

    @property
    def is_directory(self) -> bool:
        return self.entry_type is StorageEntryType.DIRECTORY


@dataclass(frozen=True)
class StoragePage:
    """One bounded, provider-neutral page of Storage entries."""

    entries: Sequence[StorageEntry]
    next_cursor: str | None = None
    total: int | None = None  # Exact provider total, when available.


WriteSource: TypeAlias = bytes | bytearray | memoryview | BinaryIO


class Storage(Protocol):
    @property
    def storage_id(self) -> str: ...

    @property
    def name(self) -> str: ...

    @property
    def read_only(self) -> bool: ...

    @property
    def capabilities(self) -> StorageCapabilities: ...

    def list(self, path: str) -> Sequence[StorageEntry]: ...
    def list_page(self, path: str, *, limit: int, cursor: str | None = None) -> StoragePage: ...
    def stat(self, path: str) -> StorageEntry: ...
    def exists(self, path: str) -> bool: ...
    def read(self, path: str) -> BinaryIO: ...
    def write(self, path: str, data: WriteSource, *, overwrite: bool = False) -> None: ...
    def create_directory(self, path: str) -> None: ...
    def move(self, source: str, target: str, *, overwrite: bool = False) -> None: ...
    def copy(self, source: str, target: str, *, overwrite: bool = False) -> None: ...
    def delete(self, path: str) -> None: ...
    def hard_link(self, source: str, target: str) -> None: ...
    def soft_link(self, source: str, target: str) -> None: ...
