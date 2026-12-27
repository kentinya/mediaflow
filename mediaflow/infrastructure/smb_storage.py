from __future__ import annotations

import errno
import shutil
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import PurePosixPath
from typing import BinaryIO, Protocol, TypeVar, cast

from mediaflow.domain.storage import (
    StorageCapabilities,
    StorageEntry,
    StorageEntryType,
    StorageError,
    StorageErrorCode,
    StorageMutationNotApplied,
    StoragePage,
    WriteSource,
)
from mediaflow.infrastructure.smb_io import SMB_WORKERS, SMBDeadlineExceeded, SMBIOLease

Result = TypeVar("Result")


@dataclass(frozen=True, repr=False)
class SMBStorageConfig:
    storage_id: str
    name: str
    host: str
    share_name: str
    username: str
    password: str
    domain: str | None = None
    root_path: str = ""
    port: int = 445
    read_only: bool = False
    connect_timeout: float = 30.0
    operation_timeout: float = 60.0
    max_concurrency: int = 4

    def __post_init__(self) -> None:
        required = (self.storage_id, self.name, self.host, self.share_name)
        if not all(required):
            raise ValueError("storage ID, name, host, and share name are required")
        if not 1 <= self.port <= 65535:
            raise ValueError("port must be between 1 and 65535")
        if self.connect_timeout <= 0 or self.operation_timeout <= 0:
            raise ValueError("timeouts must be positive")
        if self.max_concurrency < 1:
            raise ValueError("max_concurrency must be at least one")

    def __repr__(self) -> str:
        return (
            "SMBStorageConfig("
            f"storage_id={self.storage_id!r}, name={self.name!r}, host={self.host!r}, "
            f"share_name={self.share_name!r}, username={self.username!r}, "
            "password='********', "
            f"domain={self.domain!r}, root_path={self.root_path!r}, port={self.port!r}, "
            f"read_only={self.read_only!r}, connect_timeout={self.connect_timeout!r}, "
            f"operation_timeout={self.operation_timeout!r}, "
            f"max_concurrency={self.max_concurrency!r})"
        )


class SMBClientErrorKind(StrEnum):
    NOT_FOUND = "not_found"
    PERMISSION_DENIED = "permission_denied"
    ALREADY_EXISTS = "already_exists"
    CONNECTION_FAILED = "connection_failed"
    CONNECTION_LOST = "connection_lost"
    AUTHENTICATION_FAILED = "authentication_failed"
    TIMEOUT = "timeout"
    IO_ERROR = "io_error"
    UNKNOWN = "unknown"


class SMBClientError(Exception):
    def __init__(
        self, kind: SMBClientErrorKind, message: str, *, cause: BaseException | None = None
    ) -> None:
        super().__init__(message)
        self.kind = kind
        self.cause = cause


@dataclass(frozen=True)
class SMBClientEntry:
    name: str
    path: str
    entry_type: StorageEntryType
    size: int
    modified_at: datetime


class SMBClient(Protocol):
    def connect(self, config: SMBStorageConfig) -> None: ...
    def close(self) -> None: ...
    def list(self, path: str) -> Sequence[SMBClientEntry]: ...
    def list_page(
        self, path: str, *, limit: int, cursor: str | None = None
    ) -> Sequence[SMBClientEntry]: ...
    def stat(self, path: str) -> SMBClientEntry: ...
    def open_read(self, path: str) -> BinaryIO: ...
    def open_write(self, path: str, *, overwrite: bool) -> BinaryIO: ...
    def create_directory(self, path: str) -> None: ...
    def move(self, source: str, target: str, *, overwrite: bool) -> None: ...
    def delete(self, path: str, *, directory: bool) -> None: ...


class _LeasedStream:
    def __init__(
        self,
        stream: BinaryIO,
        lease: SMBIOLease,
        path: str,
        timeout: float,
    ) -> None:
        self._stream = stream
        self._lease = lease
        self._path = path
        self._timeout = timeout
        self._closed = False
        self._lock = threading.Lock()

    def __getattr__(self, name: str) -> object:
        attribute = getattr(self._stream, name)
        if not callable(attribute):
            return attribute
        return lambda *args, **kwargs: self._invoke(lambda: attribute(*args, **kwargs))

    def __enter__(self) -> _LeasedStream:
        return self

    def __exit__(self, exception_type: type[BaseException] | None, *_: object) -> None:
        try:
            self.close()
        except Exception:
            # In a cross-Storage write, source cleanup must not hide an
            # already reported uncertain mutation at the destination.
            if exception_type is None:
                raise

    @property
    def closed(self) -> bool:
        return self._closed

    def read(self, size: int = -1) -> bytes:
        return self._invoke(lambda: self._stream.read(size))

    def _invoke(self, operation: Callable[[], Result]) -> Result:
        with self._lock:
            if self._closed:
                raise ValueError("SMB stream is closed")
            try:
                return self._lease.call(
                    operation, self._timeout, discard=lambda _: self._stream.close()
                )
            except SMBDeadlineExceeded as error:
                self._closed = True
                self._lease.close()
                raise _timeout_error("read", self._path) from error

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            try:
                self._lease.call(self._stream.close, self._timeout, always_run=True)
            except SMBDeadlineExceeded as error:
                raise _timeout_error("close", self._path) from error
            finally:
                self._lease.close()


class SMBStorage:
    def __init__(self, config: SMBStorageConfig, client: SMBClient | None = None) -> None:
        self._config = config
        self._root_path = self._normalize_root(config.root_path)
        self._client = client or SmbProtocolClient()
        self._state = threading.Condition()
        self._active = 0
        self._resetting = False
        self._close_requested = False
        self._connection_lock = threading.Lock()
        self._connected = False

    @property
    def storage_id(self) -> str:
        return self._config.storage_id

    @property
    def name(self) -> str:
        return self._config.name

    @property
    def read_only(self) -> bool:
        return self._config.read_only

    @property
    def capabilities(self) -> StorageCapabilities:
        writable = not self.read_only
        return StorageCapabilities(writable, writable, writable, False, False)

    def connect(self) -> None:
        try:
            with self._reserve(self._config.connect_timeout) as lease:
                lease.call(self._ensure_connected, self._config.connect_timeout)
        except SMBDeadlineExceeded as error:
            raise _timeout_error("connect", "") from error
        except SMBClientError as error:
            raise self._storage_error("connect", "", error) from error

    def _ensure_connected(self) -> None:
        with self._connection_lock:
            if self._connected:
                return
            self._client.connect(self._config)
            self._connected = True

    def close(self) -> None:
        with self._state:
            if self._active:
                self._close_requested = True
                return
            if self._resetting:
                return
            self._resetting = True
        try:
            self._disconnect()
        except SMBClientError as error:
            raise self._storage_error("close", "", error) from error
        finally:
            self._reset_complete()

    def _disconnect(self) -> None:
        with self._connection_lock:
            if self._connected:
                try:
                    self._client.close()
                finally:
                    self._connected = False

    def _reset_complete(self) -> None:
        with self._state:
            self._resetting = False
            self._close_requested = False
            self._state.notify_all()

    def _reserve(self, timeout: float) -> SMBIOLease:
        deadline = time.monotonic() + timeout
        with self._state:
            if not self._state.wait_for(
                lambda: (
                    not self._resetting
                    and not self._close_requested
                    and self._active < self._config.max_concurrency
                ),
                timeout,
            ):
                raise SMBDeadlineExceeded
            self._active += 1
        try:
            return SMB_WORKERS.acquire(max(0.0, deadline - time.monotonic()), self._release)
        except BaseException:
            self._release()
            raise

    def _release(self) -> None:
        with self._state:
            self._active -= 1
            if self._active or not self._close_requested:
                self._state.notify()
                return
            self._resetting = True
        try:
            self._disconnect()
        except SMBClientError:
            # A deferred close has no waiting caller.
            pass
        finally:
            self._reset_complete()

    def __enter__(self) -> SMBStorage:
        self.connect()
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def list(self, path: str) -> Sequence[StorageEntry]:
        logical, remote = self._paths(path, "list")

        def operation() -> Sequence[StorageEntry]:
            return tuple(self._domain_entry(logical, item) for item in self._client.list(remote))

        return self._execute("list", path, operation, reconnect=True)

    def list_page(self, path: str, *, limit: int, cursor: str | None = None) -> StoragePage:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise StorageError(
                StorageErrorCode.INVALID_PATH,
                "list_page",
                path,
                "Storage page limit is invalid",
            )
        logical, remote = self._paths(path, "list_page")

        def operation() -> StoragePage:
            method = getattr(self._client, "list_page", None)
            if callable(method):
                values = tuple(method(remote, limit=limit, cursor=cursor))
            else:
                values = tuple(self._client.list(remote))
                if cursor is not None:
                    values = tuple(item for item in values if item.name > cursor)
                values = values[: limit + 1]
            values = tuple(sorted(values, key=lambda item: item.name))
            has_next = len(values) > limit
            selected = values[:limit]
            entries = tuple(self._domain_entry(logical, item) for item in selected)
            return StoragePage(entries, entries[-1].name if has_next and entries else None)

        return self._execute("list_page", path, operation, reconnect=True)

    def stat(self, path: str) -> StorageEntry:
        logical, remote = self._paths(path, "stat")
        return self._execute(
            "stat",
            path,
            lambda: self._domain_entry("", self._client.stat(remote), logical),
            reconnect=True,
        )

    def exists(self, path: str) -> bool:
        _, remote = self._paths(path, "exists")

        def operation() -> bool:
            try:
                self._client.stat(remote)
            except SMBClientError as error:
                if error.kind is SMBClientErrorKind.NOT_FOUND:
                    return False
                raise
            return True

        return self._execute("exists", path, operation, reconnect=True)

    def read(self, path: str) -> BinaryIO:
        _, remote = self._paths(path, "read")
        try:
            lease = self._reserve(self._config.operation_timeout)
        except SMBDeadlineExceeded as error:
            raise _timeout_error("read", path) from error

        def discard(stream: BinaryIO | None) -> None:
            if stream is not None:
                stream.close()

        try:
            stream = self._run(
                lease,
                "read",
                path,
                lambda: self._client.open_read(remote),
                reconnect=True,
                discard=discard,
            )
            return cast(
                BinaryIO, _LeasedStream(stream, lease, path, self._config.operation_timeout)
            )
        except BaseException:
            lease.close()
            raise

    def write(self, path: str, data: WriteSource, *, overwrite: bool = False) -> None:
        self._ensure_writable("write", path)
        _, remote = self._paths(path, "write")

        def operation() -> None:
            with self._client.open_write(remote, overwrite=overwrite) as destination:
                if isinstance(data, bytes | bytearray | memoryview):
                    destination.write(data)
                else:
                    shutil.copyfileobj(data, destination, length=1024 * 1024)

        self._execute("write", path, operation)

    def create_directory(self, path: str) -> None:
        self._ensure_writable("create_directory", path)
        _, remote = self._paths(path, "create_directory")
        self._execute("create_directory", path, lambda: self._client.create_directory(remote))

    def copy(self, source: str, target: str, *, overwrite: bool = False) -> None:
        self._ensure_writable("copy", target)
        _, remote_source = self._paths(source, "copy")
        _, remote_target = self._paths(target, "copy")

        def operation() -> None:
            with self._client.open_read(remote_source) as source_stream:
                with self._client.open_write(remote_target, overwrite=overwrite) as target_stream:
                    shutil.copyfileobj(source_stream, target_stream, length=1024 * 1024)

        self._execute("copy", source, operation)

    def move(self, source: str, target: str, *, overwrite: bool = False) -> None:
        self._ensure_writable("move", source)
        _, remote_source = self._paths(source, "move")
        _, remote_target = self._paths(target, "move")
        self._execute(
            "move",
            source,
            lambda: self._client.move(remote_source, remote_target, overwrite=overwrite),
        )

    def delete(self, path: str) -> None:
        self._ensure_writable("delete", path)
        _, remote = self._paths(path, "delete")

        def operation() -> None:
            entry = self._client.stat(remote)
            self._client.delete(remote, directory=entry.entry_type is StorageEntryType.DIRECTORY)

        self._execute("delete", path, operation)

    def hard_link(self, source: str, target: str) -> None:
        self._ensure_writable("hard_link", target)
        self._unsupported("hard_link", target)

    def soft_link(self, source: str, target: str) -> None:
        self._ensure_writable("soft_link", target)
        self._unsupported("soft_link", target)

    def _execute(
        self,
        operation_name: str,
        path: str,
        operation: Callable[[], Result],
        *,
        reconnect: bool = False,
    ) -> Result:
        try:
            with self._reserve(self._config.operation_timeout) as lease:
                return self._run(lease, operation_name, path, operation, reconnect=reconnect)
        except SMBDeadlineExceeded as error:
            raise _timeout_error(operation_name, path, not_applied=not reconnect) from error

    def _run(
        self,
        lease: SMBIOLease,
        operation_name: str,
        path: str,
        operation: Callable[[], Result],
        *,
        reconnect: bool,
        discard: Callable[[Result | None], None] | None = None,
    ) -> Result:
        try:
            lease.call(self._ensure_connected, self._config.connect_timeout)
        except SMBDeadlineExceeded as error:
            raise _timeout_error("connect", "", not_applied=not reconnect) from error
        except SMBClientError as error:
            if not reconnect and error.kind is SMBClientErrorKind.TIMEOUT:
                raise _timeout_error("connect", "", not_applied=True) from error
            raise self._storage_error("connect", "", error) from error
        try:
            try:
                return lease.call(operation, self._config.operation_timeout, discard=discard)
            except SMBClientError as error:
                if not reconnect or error.kind is not SMBClientErrorKind.CONNECTION_LOST:
                    raise
                if not lease.call(self._reconnect_if_idle, self._config.connect_timeout):
                    raise
                return lease.call(operation, self._config.operation_timeout, discard=discard)
        except TimeoutError as error:
            raise _timeout_error(operation_name, path, unverified_effect=not reconnect) from error
        except StorageError as error:
            if not reconnect and error.code is StorageErrorCode.TIMEOUT:
                # A streaming write can have reached its destination before the source timed out.
                raise _timeout_error(operation_name, path, unverified_effect=True) from error
            raise
        except SMBClientError as error:
            raise self._storage_error(
                operation_name,
                path,
                error,
                unverified_effect=not reconnect and error.kind is SMBClientErrorKind.TIMEOUT,
            ) from error

    def _reconnect_if_idle(self) -> bool:
        with self._state:
            if self._active != 1 or self._close_requested:
                return False
            self._resetting = True
        try:
            try:
                self._disconnect()
            except SMBClientError:
                pass
            self._ensure_connected()
            return True
        finally:
            with self._state:
                self._resetting = False
                self._state.notify_all()

    def _paths(self, path: str, operation: str) -> tuple[str, str]:
        logical = self._normalize_path(path, operation)
        remote = str(PurePosixPath(self._root_path) / logical) if logical else self._root_path
        return logical, remote

    @staticmethod
    def _normalize_path(path: str, operation: str) -> str:
        if not isinstance(path, str) or "\x00" in path:
            raise StorageError(
                StorageErrorCode.INVALID_PATH, operation, str(path), "invalid SMB storage path"
            )
        portable = path.replace("\\", "/")
        if portable.startswith("//") or PurePosixPath(portable).is_absolute():
            raise StorageError(
                StorageErrorCode.INVALID_PATH,
                operation,
                path,
                "absolute and UNC paths are forbidden",
            )
        if len(portable) >= 2 and portable[1] == ":":
            raise StorageError(
                StorageErrorCode.INVALID_PATH, operation, path, "drive paths are forbidden"
            )
        parts: list[str] = []
        for part in PurePosixPath(portable).parts:
            if part in ("", "."):
                continue
            if part == "..":
                if not parts:
                    raise StorageError(
                        StorageErrorCode.PATH_TRAVERSAL,
                        operation,
                        path,
                        "SMB path escapes the configured root",
                    )
                parts.pop()
            else:
                parts.append(part)
        return "/".join(parts)

    @classmethod
    def _normalize_root(cls, root: str) -> str:
        return cls._normalize_path(root, "configure")

    @staticmethod
    def _domain_entry(
        parent: str, entry: SMBClientEntry, explicit_path: str | None = None
    ) -> StorageEntry:
        path = explicit_path
        if path is None:
            path = str(PurePosixPath(parent) / entry.name) if parent else entry.name
        return StorageEntry(entry.name, path, entry.entry_type, entry.size, entry.modified_at)

    def _ensure_writable(self, operation: str, path: str) -> None:
        if self.read_only:
            raise StorageError(
                StorageErrorCode.READ_ONLY,
                operation,
                path,
                f"storage {self.storage_id!r} is read-only",
            )

    @staticmethod
    def _unsupported(operation: str, path: str) -> None:
        raise StorageError(
            StorageErrorCode.UNSUPPORTED_OPERATION,
            operation,
            path,
            f"SMB operation {operation!r} is unsupported",
        )

    @staticmethod
    def _storage_error(
        operation: str, path: str, error: SMBClientError, *, unverified_effect: bool = False
    ) -> StorageError:
        mapping = {
            SMBClientErrorKind.NOT_FOUND: StorageErrorCode.NOT_FOUND,
            SMBClientErrorKind.PERMISSION_DENIED: StorageErrorCode.PERMISSION_DENIED,
            SMBClientErrorKind.ALREADY_EXISTS: StorageErrorCode.ALREADY_EXISTS,
            SMBClientErrorKind.CONNECTION_FAILED: StorageErrorCode.CONNECTION_FAILED,
            SMBClientErrorKind.CONNECTION_LOST: StorageErrorCode.CONNECTION_LOST,
            SMBClientErrorKind.AUTHENTICATION_FAILED: StorageErrorCode.AUTHENTICATION_FAILED,
            SMBClientErrorKind.TIMEOUT: StorageErrorCode.TIMEOUT,
            SMBClientErrorKind.IO_ERROR: StorageErrorCode.IO_ERROR,
            SMBClientErrorKind.UNKNOWN: StorageErrorCode.UNKNOWN,
        }
        message = f"SMB {operation} failed ({error.kind.value})"
        return StorageError(
            mapping[error.kind],
            operation,
            path,
            message,
            cause=error,
            unverified_effect=unverified_effect,
        )


def _timeout_error(
    operation: str, path: str, *, unverified_effect: bool = False, not_applied: bool = False
) -> StorageError:
    error_type = StorageMutationNotApplied if not_applied else StorageError
    return error_type(
        StorageErrorCode.TIMEOUT,
        operation,
        path,
        f"SMB {operation} failed (timeout)",
        unverified_effect=unverified_effect,
    )


class SmbProtocolClient:
    """Lazy adapter for smbprotocol's high-level smbclient API."""

    def __init__(self) -> None:
        self._module: object | None = None
        self._config: SMBStorageConfig | None = None

    @staticmethod
    def _username(config: SMBStorageConfig) -> str | None:
        return f"{config.domain}\\{config.username}" if config.domain else config.username or None

    def connect(self, config: SMBStorageConfig) -> None:
        try:
            import smbclient
        except ImportError as error:
            raise SMBClientError(
                SMBClientErrorKind.CONNECTION_FAILED,
                "SMB support is not installed; install the 'smb' project extra",
                cause=error,
            ) from error
        try:
            smbclient.register_session(
                config.host,
                username=self._username(config),
                password=config.password or None,
                port=config.port,
                connection_timeout=config.connect_timeout,
            )
        except Exception as error:
            raise self._convert_error(error, connecting=True) from error
        self._module = smbclient
        self._config = config

    def close(self) -> None:
        # smbclient owns a process-wide connection cache. Another adapter may
        # still be using the same host and port.
        self._module = None
        self._config = None

    def list(self, path: str) -> Sequence[SMBClientEntry]:
        module, unc = self._request(path)
        try:
            with module.scandir(unc, **self._kwargs()) as entries:
                return tuple(self._entry(path, entry) for entry in entries)
        except Exception as error:
            raise self._convert_error(error) from error

    def list_page(
        self, path: str, *, limit: int, cursor: str | None = None
    ) -> Sequence[SMBClientEntry]:
        module, unc = self._request(path)
        try:
            with module.scandir(unc, **self._kwargs()) as entries:
                selected = []
                for entry in entries:
                    if cursor is None or entry.name > cursor:
                        selected.append(entry)
                    if len(selected) >= limit + 1:
                        break
                selected.sort(key=lambda entry: entry.name)
                return tuple(self._entry(path, entry) for entry in selected)
        except Exception as error:
            raise self._convert_error(error) from error

    def stat(self, path: str) -> SMBClientEntry:
        module, unc = self._request(path)
        try:
            result = module.stat(unc, **self._kwargs())
            name = PurePosixPath(path).name
            entry_type = (
                StorageEntryType.DIRECTORY
                if module.path.isdir(unc, **self._kwargs())
                else StorageEntryType.FILE
            )
            return SMBClientEntry(
                name, path, entry_type, result.st_size, datetime.fromtimestamp(result.st_mtime, UTC)
            )
        except Exception as error:
            raise self._convert_error(error) from error

    def open_read(self, path: str) -> BinaryIO:
        module, unc = self._request(path)
        try:
            return module.open_file(unc, mode="rb", **self._kwargs())
        except Exception as error:
            raise self._convert_error(error) from error

    def open_write(self, path: str, *, overwrite: bool) -> BinaryIO:
        module, unc = self._request(path)
        try:
            return module.open_file(unc, mode="wb" if overwrite else "xb", **self._kwargs())
        except Exception as error:
            raise self._convert_error(error) from error

    def create_directory(self, path: str) -> None:
        module, unc = self._request(path)
        try:
            module.makedirs(unc, exist_ok=True, **self._kwargs())
        except Exception as error:
            raise self._convert_error(error) from error

    def move(self, source: str, target: str, *, overwrite: bool) -> None:
        module, source_unc = self._request(source)
        _, target_unc = self._request(target)
        try:
            function = module.replace if overwrite else module.rename
            function(source_unc, target_unc, **self._kwargs())
        except Exception as error:
            raise self._convert_error(error) from error

    def delete(self, path: str, *, directory: bool) -> None:
        module, unc = self._request(path)
        try:
            (module.rmdir if directory else module.remove)(unc, **self._kwargs())
        except Exception as error:
            raise self._convert_error(error) from error

    def _request(self, path: str) -> tuple[object, str]:
        if self._module is None or self._config is None:
            raise SMBClientError(SMBClientErrorKind.CONNECTION_LOST, "SMB session is not connected")
        unc_path = path.replace("/", "\\")
        return self._module, f"\\\\{self._config.host}\\{self._config.share_name}\\{unc_path}"

    def _kwargs(self) -> dict[str, object]:
        if self._config is None:
            return {}
        return {
            "username": self._username(self._config),
            "password": self._config.password or None,
            "port": self._config.port,
            "connection_timeout": self._config.operation_timeout,
        }

    @staticmethod
    def _entry(parent: str, entry: object) -> SMBClientEntry:
        if entry.is_symlink():  # type: ignore[attr-defined]
            entry_type = StorageEntryType.SYMLINK
        elif entry.is_dir():  # type: ignore[attr-defined]
            entry_type = StorageEntryType.DIRECTORY
        else:
            entry_type = StorageEntryType.FILE
        name = entry.name  # type: ignore[attr-defined]
        path = str(PurePosixPath(parent) / name) if parent else name
        smb_info = getattr(entry, "smb_info", None)
        if smb_info is not None:
            return SMBClientEntry(
                name,
                path,
                entry_type,
                smb_info.end_of_file,
                smb_info.last_write_time.astimezone(UTC),
            )
        stat = entry.stat()  # type: ignore[attr-defined]
        return SMBClientEntry(
            name, path, entry_type, stat.st_size, datetime.fromtimestamp(stat.st_mtime, UTC)
        )

    @staticmethod
    def _convert_error(error: BaseException, *, connecting: bool = False) -> SMBClientError:
        name = type(error).__name__.lower()
        if isinstance(error, FileNotFoundError):
            kind = SMBClientErrorKind.NOT_FOUND
        elif isinstance(error, PermissionError):
            kind = SMBClientErrorKind.PERMISSION_DENIED
        elif isinstance(error, FileExistsError):
            kind = SMBClientErrorKind.ALREADY_EXISTS
        elif isinstance(error, OSError) and error.errno == errno.ENOENT:
            kind = SMBClientErrorKind.NOT_FOUND
        elif isinstance(error, OSError) and error.errno == errno.EEXIST:
            kind = SMBClientErrorKind.ALREADY_EXISTS
        elif isinstance(error, OSError) and error.errno in (errno.EACCES, errno.EPERM):
            kind = SMBClientErrorKind.PERMISSION_DENIED
        elif isinstance(error, OSError) and error.errno == errno.ETIMEDOUT:
            kind = SMBClientErrorKind.TIMEOUT
        elif isinstance(error, OSError) and error.errno in (
            errno.ECONNABORTED,
            errno.ECONNRESET,
            errno.ENOTCONN,
            errno.EPIPE,
        ):
            kind = SMBClientErrorKind.CONNECTION_LOST
        elif isinstance(error, OSError) and error.errno in (
            errno.ECONNREFUSED,
            errno.EHOSTUNREACH,
            errno.ENETUNREACH,
        ):
            kind = SMBClientErrorKind.CONNECTION_FAILED
        elif isinstance(error, TimeoutError) or "timeout" in name:
            kind = SMBClientErrorKind.TIMEOUT
        elif "password" in name or "logon" in name or "authentication" in name:
            kind = SMBClientErrorKind.AUTHENTICATION_FAILED
        elif "connectionclosed" in name or "connectionreset" in name or "transport" in name:
            kind = SMBClientErrorKind.CONNECTION_LOST
        elif connecting or isinstance(error, ConnectionError):
            kind = SMBClientErrorKind.CONNECTION_FAILED
        elif isinstance(error, OSError):
            kind = SMBClientErrorKind.IO_ERROR
        else:
            kind = SMBClientErrorKind.UNKNOWN
        return SMBClientError(kind, f"SMB request failed: {type(error).__name__}", cause=error)
